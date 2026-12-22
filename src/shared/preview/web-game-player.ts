import type { GameRecordingBridge } from "@/shared/contracts/game-recording.js";
import type { PreviewColorFilter } from "./preview-filter.js";

export interface WebGamePlayerRequest {
  path: string;
  viewport: { width: number; height: number };
}

export interface WebGamePlayerState {
  projectId: string;
  open: boolean;
  /** 桌面游戏在窗口之间移动时保持客户端身份。 */
  client?: string;
  error?: string;
}

export interface WebGamePreviewLayout {
  bounds: { x: number; y: number; width: number; height: number };
  visible: boolean;
}

export interface DesktopWebGamePreviewBridge {
  attach(projectId: string, attachment: string, url: string, layout: WebGamePreviewLayout): Promise<void>;
  layout(projectId: string, attachment: string, layout: WebGamePreviewLayout): Promise<void>;
  detach(projectId: string, attachment: string): Promise<void>;
  /** 游戏目前帧为 JPEG，其编码速度比 PNG 快数倍。 */
  capture(projectId: string): Promise<Uint8Array>;
}

export interface WebGamePlayerBridge {
  preview?: DesktopWebGamePreviewBridge;
  /** 缺席桌面应用外，这是游戏唯一可以录制的地方。 */
  recording?: GameRecordingBridge;
  open(projectId: string, request: WebGamePlayerRequest): Promise<void>;
  state(projectId: string): Promise<WebGamePlayerState>;
  close(projectId: string): Promise<void>;
  /** 跟踪重新启动的开发服务器，而不重设运行中的游戏。 */
  refresh(projectId: string, reload?: boolean): Promise<void>;
  /** 人物游戏上的颜色过滤器，在 Preview and Play； null 中清除它。缺席桌面应用外的功能。 */
  setFilter?(projectId: string, filter: PreviewColorFilter | null): Promise<void>;
  onState(listener: (state: WebGamePlayerState) => void): () => void;
}

/** 用户游戏在项目服务器上运行，但没有启用 AI 测试桥。 */
export function webGamePlayerUrl(baseValue: string, path = "/"): string {
  const base = new URL(baseValue);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (base.protocol !== "http:" || !loopback || base.username || base.password) {
    throw new Error("Play requires a local game server.");
  }
  const url = new URL(path, base);
  if (url.origin !== base.origin || url.username || url.password) {
    throw new Error("Play must stay on the project's game server.");
  }
  url.searchParams.delete("ohmygamePlaytest");
  return url.href;
}
