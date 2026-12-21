import { contextBridge, ipcRenderer } from "electron";
import type { GameRecorderHostBridge } from "../shared/contracts/game-recording.js";

// 隐藏的录制器页面只交出它记录的内容。
contextBridge.exposeInMainWorld("ohMyGameRecorder", Object.freeze({
  chunk: (bytes) => ipcRenderer.invoke("ohmygame:game-recorder-chunk", bytes),
  finished: (duration) => ipcRenderer.send("ohmygame:game-recorder-finished", duration),
  failed: (message) => ipcRenderer.send("ohmygame:game-recorder-failed", message),
} satisfies GameRecorderHostBridge));
