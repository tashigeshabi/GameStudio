import { decodeAudioBase64, MAX_AUDIO_BYTES } from "@/daemon/modules/media/audio-media.js";

type Field = string | string[];

interface EncodingBase {
  format: "json" | "jsonl";
  encoding?: "base64" | "hex";
  audioField: Field;
  messageField?: Field;
}
/** 每个对象带有必须属于 `successCodes` 的整数状态。 */
interface StatusEncoding extends EncodingBase {
  statusField: Field;
  successCodes: number[];
  /** 一些单对象 APIs 只包含当它们返回错误时的状态。 */
  statusOnlyOnError?: boolean;
}
/** API 2.39： JSON 行以事件名称而不是状态代码键入。 */
interface EventEncoding extends EncodingBase {
  format: "jsonl";
  eventField: Field;
  /** 该类型的行带有音频；其他类型为元数据。 */
  audioEvent: string;
  /** 此类型的行会以消息失败响应。 */
  errorEvent: string;
  /** 给定时，溪流必须包括该类型，否则会缩短。 */
  finalEvent?: string;
}
/** 音频在一个 JSON 对象或 JSON 线的流中；现有的适配器默认为Base64。 */
export type AudioResponseEncoding = StatusEncoding | EventEncoding;

const METADATA_BYTES = 8 * 1024;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const parts = (field: Field): string[] =>
  typeof field === "string" ? [field] : field;
const validField = (value: unknown): value is Field => {
  if (typeof value === "string")
    return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value);
  const fields = value;
  return (
    Array.isArray(fields) &&
    fields.length > 0 &&
    fields.length <= 4 &&
    fields.every(
      (field) =>
        typeof field === "string" &&
        /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field) &&
        !["constructor", "prototype", "__proto__"].includes(field),
    )
  );
};
const overlaps = (a: Field, b: Field): boolean => {
  const left = parts(a),
    right = parts(b);
  return left
    .slice(0, Math.min(left.length, right.length))
    .every((field, index) => field === right[index]);
};
function fieldValue(value: unknown, field: Field): unknown {
  for (const key of parts(field)) {
    if (!object(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}
function withoutField(
  value: Record<string, unknown>,
  field: Field,
): Record<string, unknown> {
  const result = { ...value };
  let current = result;
  const path = parts(field);
  for (const key of path.slice(0, -1)) {
    const child = Object.hasOwn(current, key) ? current[key] : undefined;
    if (!object(child)) return result;
    current[key] = { ...child };
    current = current[key] as Record<string, unknown>;
  }
  delete current[path.at(-1)!];
  return result;
}

const validEvent = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value);

/** 适配器输入是不可信的；路径是自有字段名称的绑定列表，从不表达式。 */
export function audioResponseEncoding(value: unknown): AudioResponseEncoding {
  const common = (keys: string[]) =>
    object(value) &&
    Object.keys(value).every((key) =>
      ["format", "encoding", "audioField", "messageField", ...keys].includes(key),
    ) &&
    (value.format === "json" || value.format === "jsonl") &&
    (value.encoding === undefined ||
      value.encoding === "base64" ||
      value.encoding === "hex") &&
    validField(value.audioField) &&
    (value.messageField === undefined || validField(value.messageField));
  if (object(value) && Object.hasOwn(value, "eventField")) {
    const events = [value.audioEvent, value.errorEvent, value.finalEvent].filter(
      (event) => event !== undefined,
    );
    if (
      !common(["eventField", "audioEvent", "errorEvent", "finalEvent"]) ||
      value.format !== "jsonl" ||
      !validField(value.eventField) ||
      overlaps(value.audioField as Field, value.eventField) ||
      !validEvent(value.audioEvent) ||
      !validEvent(value.errorEvent) ||
      (value.finalEvent !== undefined && !validEvent(value.finalEvent)) ||
      new Set(events).size !== events.length
    )
      throw new Error("Invalid audio response encoding");
    return value as unknown as EventEncoding;
  }
  if (
    !common(["statusField", "successCodes", "statusOnlyOnError"]) ||
    !object(value) ||
    !validField(value.statusField) ||
    (value.statusOnlyOnError !== undefined && (value.statusOnlyOnError !== true || value.format !== "json" || typeof value.statusField !== "string")) ||
    overlaps(value.audioField as Field, value.statusField) ||
    !Array.isArray(value.successCodes) ||
    !value.successCodes.length ||
    value.successCodes.length > 8 ||
    value.successCodes.some((code) => !Number.isSafeInteger(code))
  )
    throw new Error("Invalid audio response encoding");
  return value as unknown as StatusEncoding;
}

/** VM 外的解码，在收件时只保留有边框的非自动元数据。 */
export async function readEncodedAudio(
  response: Response,
  encoding: AudioResponseEncoding,
  maxBytes = MAX_AUDIO_BYTES,
): Promise<{ bytes: Buffer; metadata: Record<string, unknown> }> {
  const encodedLimit =
    (encoding.encoding === "hex" ? maxBytes * 2 : Math.ceil(maxBytes / 3) * 4) +
    8 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > encodedLimit) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Encoded audio response is too large");
  }
  if (!response.body) throw new Error("Empty encoded audio response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: Uint8Array[] = [];
  let size = 0,
    received = 0,
    pending = "";
  let metadata: Record<string, unknown> = {};
  let finished = false;
  const failure = (event: unknown) => {
    const detail = fieldValue(event, encoding.messageField ?? "message");
    return typeof detail === "string" ? `: ${detail.slice(0, 1000)}` : "";
  };
  // 此行是否可携带音频；丢换错误行。
  const accept = (event: unknown): boolean => {
    if ("eventField" in encoding) {
      const type = fieldValue(event, encoding.eventField);
      if (!object(event) || typeof type !== "string")
        throw new Error("Encoded audio response has no valid event");
      if (type === encoding.errorEvent)
        throw new Error(`Audio response failed${failure(event)}`);
      if (type === encoding.finalEvent) finished = true;
      return type === encoding.audioEvent;
    }
    const status = fieldValue(event, encoding.statusField);
    const omitted = encoding.statusOnlyOnError === true && status === undefined;
    if (!object(event) || (!omitted && !Number.isSafeInteger(status)))
      throw new Error("Encoded audio response has no valid status");
    if (!omitted && !encoding.successCodes.includes(status as number))
      throw new Error(`Audio response failed with code ${status}${failure(event)}`);
    return true;
  };
  const consume = (text: string) => {
    if (!text.trim()) return;
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      throw new Error("Invalid encoded audio JSON");
    }
    const audio = accept(event) ? fieldValue(event, encoding.audioField) : undefined;
    if (!object(event)) return;
    const rest = withoutField(event, encoding.audioField);
    // 成功的 JSONL 元数据和完成事件可以携带一个 null 音频字段。
    if (audio !== undefined && audio !== "" && !(encoding.format === "jsonl" && audio === null)) {
      if (typeof audio !== "string")
        throw new Error("Invalid encoded audio field");
      if (
        encoding.encoding === "hex" &&
        (audio.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(audio))
      )
        throw new Error("Invalid hexadecimal audio field");
      const bytes =
        encoding.encoding === "hex"
          ? Buffer.from(audio, "hex")
          : decodeAudioBase64(audio);
      size += bytes.byteLength;
      if (size > maxBytes)
        throw new Error("Decoded audio response is too large");
      chunks.push(bytes);
    }
    metadata = { ...metadata, ...rest };
    if (Buffer.byteLength(JSON.stringify(metadata)) > METADATA_BYTES)
      throw new Error("Encoded audio metadata is too large");
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > encodedLimit)
        throw new Error("Encoded audio response is too large");
      pending += decoder.decode(value, { stream: true });
      if (encoding.format === "jsonl") {
        let end: number;
        while ((end = pending.indexOf("\n")) !== -1) {
          consume(pending.slice(0, end));
          pending = pending.slice(end + 1);
        }
      }
    }
    pending += decoder.decode();
    consume(pending);
    if ("eventField" in encoding && encoding.finalEvent && !finished)
      throw new Error("Audio response ended before it finished");
    if (!size) throw new Error("Encoded audio response contains no audio");
    return { bytes: Buffer.concat(chunks, size), metadata };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
