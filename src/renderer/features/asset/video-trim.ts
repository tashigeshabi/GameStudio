import type { LibraryUploadMediaType } from "@/shared/contracts/contracts.js";

/** 视频中要保存的部分，从文件开始的几秒钟。 */
export interface VideoTrim {
  start: number;
  end: number;
}

/** 剪辑的录像中最短的部分以秒计。 */
export const MIN_TRIM_SECONDS = 0.1;

/** 以每秒比特数表示的边界，对于比特率来说，一个修剪的视频被编码在了编码上。 */
const MIN_BITRATE = 1_000_000;
const MAX_BITRATE = 20_000_000;
/** 读取包来估计源位速率。 */
const BITRATE_SAMPLE_PACKETS = 300;

/**
 * 文件一个修剪的视频保存为。 WebM stays WebM；其他任何，如 MP4 或 QuickTime，都变成 MP4，在游戏运行的任何地方玩。
 */
export function trimmedVideoType(contentType: string): {
  mediaType: Extract<LibraryUploadMediaType, "video/mp4" | "video/webm">;
  extension: "mp4" | "webm";
} {
  return contentType === "video/webm"
    ? { mediaType: "video/webm", extension: "webm" }
    : { mediaType: "video/mp4", extension: "mp4" };
}

/** 将剪辑在视频内部，至少 `MIN_TRIM_SECONDS` 长。 */
export function clampVideoTrim(trim: VideoTrim, duration: number): VideoTrim {
  const end = Math.min(Math.max(trim.end, MIN_TRIM_SECONDS), duration);
  const start = Math.min(
    Math.max(trim.start, 0),
    Math.max(0, end - MIN_TRIM_SECONDS),
  );
  return { start, end };
}

/** 修剪是否保存了整个视频，所以没有东西可以保存。 */
export function isWholeVideo(trim: VideoTrim, duration: number): boolean {
  return trim.start < 0.005 && trim.end > duration - 0.005;
}

/**
 * 将视频的修剪部分编码为新文件，剪切到剪裁中准确位置：视频和音频被重新编码而不是从最近的键框复制。 `signal` 中止时，以 AbortError 拒绝。
 */
export async function trimVideo(
  source: Blob,
  trim: VideoTrim,
  options: {
    onProgress?: (progress: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<Blob> {
  const {
    ALL_FORMATS,
    BlobSource,
    BufferTarget,
    Conversion,
    ConversionCanceledError,
    Input,
    Mp4OutputFormat,
    Output,
    WebMOutputFormat,
  } = await import("mediabunny");
  const type = trimmedVideoType(source.type);
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(source),
  });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("The file has no video track.");
    const stats = await video.computePacketStats(BITRATE_SAMPLE_PACKETS);
    const bitrate = Math.round(
      Math.min(
        Math.max(stats.averageBitrate || MAX_BITRATE / 2, MIN_BITRATE),
        MAX_BITRATE,
      ),
    );
    const output = new Output({
      format:
        type.extension === "webm"
          ? new WebMOutputFormat()
          : new Mp4OutputFormat(),
      target: new BufferTarget(),
    });
    const conversion = await Conversion.init({
      input,
      output,
      trim,
      video: { forceTranscode: true, bitrate },
      audio: { forceTranscode: true },
    });
    if (!conversion.isValid) {
      throw new Error(
        `The video cannot be encoded here: ${conversion.discardedTracks.map((track) => track.reason).join(", ")}.`,
      );
    }
    const abort = () => void conversion.cancel();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.onProgress) conversion.onProgress = options.onProgress;
    try {
      if (options.signal?.aborted) await conversion.cancel();
      await conversion.execute();
    } catch (cause) {
      if (cause instanceof ConversionCanceledError)
        throw new DOMException("The trim was cancelled.", "AbortError");
      throw cause;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
    const buffer = output.target.buffer;
    if (!buffer) throw new Error("The trimmed video is empty.");
    return new Blob([buffer], { type: type.mediaType });
  } finally {
    input.dispose();
  }
}

/**
 * 细小的帧分布在视频中，按顺序排列为 JPEG 数据 URLs。无法读取的帧会被跳过。
 */
export async function videoFilmstrip(
  source: Blob,
  count: number,
  height: number,
): Promise<string[]> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } =
    await import("mediabunny");
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(source),
  });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || !(await video.canDecode())) return [];
    const start = await video.getFirstTimestamp();
    const duration = (await video.computeDuration()) - start;
    const sink = new CanvasSink(video, {
      height,
      fit: "cover",
      width: Math.round((height * 16) / 9),
      poolSize: 1,
    });
    const timestamps = Array.from(
      { length: count },
      (_, index) => start + (duration * (index + 0.5)) / count,
    );
    const frames: string[] = [];
    for await (const frame of sink.canvasesAtTimestamps(timestamps)) {
      if (!frame) continue;
      const canvas = frame.canvas;
      frames.push(
        "toDataURL" in canvas
          ? canvas.toDataURL("image/jpeg", 0.7)
          : await blobDataUrl(
              await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 }),
            ),
      );
    }
    return frames;
  } finally {
    input.dispose();
  }
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
