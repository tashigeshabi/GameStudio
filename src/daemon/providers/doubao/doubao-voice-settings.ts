import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AUDIO_VOICE_ID_MAX_LENGTH,
  AUDIO_VOICE_ID_PATTERN,
} from "../../../shared/media/audio.js";

export type DoubaoService = "volcengine-tts" | "volcengine-seed-audio";
interface Settings {
  version: 1;
  /** 除非服务有自己的门类，否则由两种服务共享。 */
  apiKey?: string;
  /**
   * compat：自β.5.6起，从β.7和2026-12-12中删除。语音合成和种子音频分开设置时的每个服务键：字符串会覆盖共享键， null 断开该服务。它们会一直工作到保存新键，替换它们。
   */
  services: Partial<Record<DoubaoService, string | null>>;
  defaultVoiceId?: string;
}
export interface DoubaoVoiceConnection {
  configured: boolean;
  /** 服务仍然使用不同的键，当它们被分开时保存。 */
  distinctKeys: boolean;
  defaultVoiceId?: string;
}

// compat：自β。5.0 起，从β.7 和 2026-11-28。中删除。合并两个较早的设置文件。文件由单独的存储器所编写。
const LEGACY_FILES: Record<DoubaoService, string> = {
  "volcengine-tts": "volcengine-tts.json",
  "volcengine-seed-audio": "volcengine-seed-audio.json",
};

/** 一个杜宝语音连接：一个语音合成和种子音频的键，共用一个控制台和键。 */
export class DoubaoVoiceSettingsStore {
  #settings: Settings = { version: 1, services: {} };
  #mutations = Promise.resolve();
  #unreadable = false;
  readonly #directory: string;
  readonly #file: string;
  constructor(directory: string) {
    this.#directory = directory;
    this.#file = path.join(directory, "doubao-voice.json");
  }

  async load(): Promise<void> {
    this.#unreadable = true;
    const current = await readSettings(this.#file);
    if (current) {
      if (
        current.version !== 1 ||
        !current.services ||
        typeof current.services !== "object" || Array.isArray(current.services) ||
        Object.entries(current.services).some(([service, key]) =>
          !Object.hasOwn(LEGACY_FILES, service) || (key !== null && typeof key !== "string")) ||
        (current.apiKey !== undefined && typeof current.apiKey !== "string") ||
        (current.defaultVoiceId !== undefined && typeof current.defaultVoiceId !== "string")
      )
        throw new Error("Invalid Doubao Voice settings");
      this.#settings = current as unknown as Settings;
    }
    const tts = await readLegacySettings(this.#legacy("volcengine-tts"), true);
    const seed = await readLegacySettings(this.#legacy("volcengine-seed-audio"), false);
    this.#unreadable = false;
    if (!tts && !seed) return;
    const ttsKey = stringValue(tts?.apiKey),
      seedKey = stringValue(seed?.apiKey);
    const defaultVoiceId =
      this.#settings.defaultVoiceId ?? stringValue(tts?.defaultVoiceId);
    // 等对键成为共享的键；否则每个键都保留在它的服务上。
    const migrated: Settings = current
      ? this.#settings
      : ttsKey && ttsKey === seedKey
        ? { version: 1, apiKey: ttsKey, services: {} }
        : {
            version: 1,
            services: {
              ...(ttsKey ? { "volcengine-tts": ttsKey } : {}),
              ...(seedKey ? { "volcengine-seed-audio": seedKey } : {}),
            },
          };
    await this.#mutate(() =>
      defaultVoiceId ? { ...migrated, defaultVoiceId } : migrated,
    );
    await Promise.all(
      (Object.keys(LEGACY_FILES) as DoubaoService[]).map((service) =>
        rm(this.#legacy(service), { force: true }),
      ),
    );
  }

  key(service: DoubaoService): string | undefined {
    const value = this.#settings.services[service];
    return value === null ? undefined : (value ?? this.#settings.apiKey);
  }
  defaultVoiceId(): string | undefined {
    return this.#settings.defaultVoiceId;
  }
  get(): DoubaoVoiceConnection {
    const tts = this.key("volcengine-tts"),
      seed = this.key("volcengine-seed-audio");
    return {
      configured: Boolean(tts || seed),
      distinctKeys: Boolean(tts && seed && tts !== seed),
      ...(this.#settings.defaultVoiceId
        ? { defaultVoiceId: this.#settings.defaultVoiceId }
        : {}),
    };
  }

  /** 用一个键连接两个服务，取代每个服务键。 */
  async update(key: string): Promise<void> {
    const apiKey = validateKey(key);
    await this.#mutate(() => ({ ...this.#settings, apiKey, services: {} }));
  }
  /** 断开两个服务；当键再次保存时，默认语音会保留。 */
  async clear(): Promise<void> {
    await this.#mutate(() => {
      const { apiKey: _, ...settings } = this.#settings;
      return { ...settings, services: {} };
    });
  }
  async setDefaultVoice(voiceId: string | null): Promise<void> {
    const value = voiceId?.trim() || undefined;
    if (
      voiceId !== null &&
      (!value ||
        value.length > AUDIO_VOICE_ID_MAX_LENGTH ||
        !new RegExp(AUDIO_VOICE_ID_PATTERN).test(value))
    )
      throw new Error("Doubao Speaker ID is invalid");
    if (value && !this.key("volcengine-tts"))
      throw new Error(
        "Connect Doubao speech synthesis before choosing a voice",
      );
    await this.#mutate(() => {
      const { defaultVoiceId: _, ...settings } = this.#settings;
      return value ? { ...settings, defaultVoiceId: value } : settings;
    });
  }

  #legacy(service: DoubaoService): string {
    return path.join(this.#directory, LEGACY_FILES[service]);
  }
  async #mutate(next: () => Settings): Promise<void> {
    const pending = this.#mutations.then(async () => {
      if (this.#unreadable) throw new Error("Doubao Voice settings cannot be overwritten after an unreadable load");
      const settings = next();
      await mkdir(path.dirname(this.#file), { recursive: true });
      const temporary = `${this.#file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, `${JSON.stringify(settings)}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
        await rename(temporary, this.#file);
      } finally {
        await rm(temporary, { force: true });
      }
      this.#settings = settings;
    });
    this.#mutations = pending.catch(() => {});
    await pending;
  }
}

function validateKey(key: string): string {
  const value = key.trim();
  if (!value || !/^[\x21-\x7E]+$/.test(value))
    throw new Error(
      "Doubao API key must contain printable ASCII characters only",
    );
  return value;
}

async function readSettings(
  file: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await readFile(file, "utf8");
    let value: unknown;
    try { value = JSON.parse(text); }
    catch { throw new Error("Invalid Doubao Voice settings"); }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`Invalid Doubao Voice settings: ${file}`);
    return value as Record<string, unknown>;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
    throw cause;
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}


/** 在加载器能够使用 merge/delete 两种旧文件之前验证。未知的数据不会被更改。 */
async function readLegacySettings(file: string, voice: boolean): Promise<Record<string, unknown> | undefined> {
  const value = await readSettings(file);
  if (!value) return;
  const allowed = voice ? ["version", "apiKey", "defaultVoiceId"] : ["version", "apiKey"];
  if (value.version !== 1 || Object.keys(value).some(key => !allowed.includes(key)) ||
    (value.apiKey !== undefined && typeof value.apiKey !== "string") ||
    (value.defaultVoiceId !== undefined && typeof value.defaultVoiceId !== "string"))
    throw new Error("Unsupported legacy Doubao Voice settings");
  return value;
}
