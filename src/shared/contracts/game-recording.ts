/** 一个人的录音在这么久后就停止了。 */
export const GAME_RECORDING_MAX_SECONDS = 5 * 60;
/** 这么长时间后智能体的录音就停止了。 */
export const AGENT_RECORDING_MAX_SECONDS = 60;
/** 停止时间足够早，可以满足200 MB 上传限制。 */
export const GAME_RECORDING_MAX_BYTES = 190 * 1024 * 1024;

/** 完成录制，保存到项目媒体。 */
export interface GameRecordingSaved {
  /** 项目里有它的地方里面有它。 */
  path: string;
  name: string;
  /** 几秒钟。 */
  duration: number;
  bytes: number;
}

export interface GameRecordingState {
  projectId: string;
  status: "idle" | "recording" | "saving";
  /** 录音时：开始时，自纪元以来以毫秒计。 */
  startedAt?: number;
  /** 在录制时：当它会自行停留，从开始的几秒钟内。 */
  maxSeconds?: number;
  /** 刚刚结束的录音是如何出来的；宣布一次。 */
  saved?: GameRecordingSaved;
  error?: string;
}

export interface GameRecordingBridge {
  start(projectId: string): Promise<void>;
  stop(projectId: string): Promise<void>;
  state(projectId: string): Promise<GameRecordingState>;
  onState(listener: (state: GameRecordingState) => void): () => void;
}

/** 桌面要求隐藏的记录器页面来记录什么。 */
export interface GameRecorderSettings {
  /** 每秒的视频比特。 */
  bitrate: number;
  frameRate: number;
  /** 视频最长的一面；游戏本身的形状设定了另一面。 */
  maxEdge: number;
}

export interface GameRecorderStarted {
  mediaType: "video/mp4" | "video/webm";
  extension: "mp4" | "webm";
}

/** 隐藏的录制器页面可能告诉桌面的内容。 */
export interface GameRecorderHostBridge {
  chunk(bytes: Uint8Array): Promise<void>;
  /** 每一块都已经发送了。 */
  finished(duration: number): void;
  failed(message: string): void;
}

/** 录音的档案名，在每个平台上都安全。 */
export function gameRecordingFileName(title: string, at: Date, extension: GameRecorderStarted["extension"]): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
  // eslint-disable-next-line no-control-regex -- control characters are what this removes.
  const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[.\s]+/, "").trim().slice(0, 120).trim();
  return `${name || "Game"} ${stamp}.${extension}`;
}
