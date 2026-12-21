export type DesktopUpdatePhase = "check" | "download" | "prepare" | "install";
export type DesktopUpdateRetry = "check" | "download" | "install";
export type DesktopUpdateErrorCode =
  | "network"
  | "storage"
  | "verification"
  | "permission"
  | "save"
  | "shutdown"
  | "installer"
  /** macOS 从只读副本（App Translation）运行该应用，因此无法自行替换。 */
  | "location"
  | "unknown";

export type DesktopUpdateStatus =
  | { type: "idle" }
  | { type: "checking" }
  | { type: "up-to-date" }
  | { type: "available"; version: string }
  | { type: "downloading"; version: string; percent: number }
  | { type: "ready"; version: string }
  | { type: "installing"; version: string }
  | {
      type: "error";
      phase: DesktopUpdatePhase;
      code: DesktopUpdateErrorCode;
      title: string;
      message: string;
      detail: string;
      retry: DesktopUpdateRetry;
      version?: string;
      dataSafe: true;
    };

export interface DesktopUpdateState {
  currentVersion: string;
  availableRelease?: { version: string; notes: string };
  status: DesktopUpdateStatus;
}
