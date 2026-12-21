import { createWriteStream, mkdtempSync, type WriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserWindow, ipcMain, session, webContents, type IpcMainEvent, type WebContents } from "electron";
import { GAME_RECORDING_MAX_BYTES, type GameRecorderSettings, type GameRecorderStarted, type GameRecordingSaved } from "../../shared/contracts/game-recording.js";

const PARTITION = "ohmygame-game-recorder";
const SETTINGS: GameRecorderSettings = { bitrate: 4_000_000, frameRate: 30, maxEdge: 1280 };
/** 开始记录或完成文件需要多长时间，才会算作失败。 */
const START_TIMEOUT_MS = 20_000;
const FINISH_TIMEOUT_MS = 20_000;

/** 一张完成的录音，在磁盘上，供所有者保存。 */
export interface GameRecordingFile extends GameRecorderStarted {
  path: string;
  title: string;
  duration: number;
  bytes: number;
}

export interface GameRecorderOptions {
  hostUrl: string;
  preloadPath: string;
  /** 将完成的文件保存在项目的媒体中。之后将删除，除非失败。 */
  save: (file: GameRecordingFile, projectId: string) => Promise<GameRecordingSaved>;
  /** 一段录音不再要求更多，正在保存中。 */
  onSaving?: (id: string) => void;
}

interface Recording {
  id: string;
  projectId: string;
  title: string;
  host: BrowserWindow;
  target: WebContents;
  directory: string;
  file: string;
  sink: WriteStream;
  bytes: number;
  started?: GameRecorderStarted;
  /** 先是录音时限，然后是完成文件的时限。 */
  timer?: ReturnType<typeof setTimeout>;
  stopRequested: boolean;
  /** 以这段录音中页的最后一个字解决 `finished`。 */
  hostFinished: { resolve: (duration: number) => void; reject: (cause: Error) => void };
  finished: Promise<number>;
}

/**
 * 从隐藏窗口记录游戏自己的页面，因此在Preview，Play中有效，同时窗口被隐藏或游戏在它们之间移动。
 */
export class GameRecorder {
  readonly #recordings = new Map<string, Recording>();
  readonly #hosts = new Map<number, Recording>();
  #installed = false;

  constructor(private readonly options: GameRecorderOptions) {}

  /** 从录音开始直到保存下来，因为一个ID记录一次。 */
  isRecording(id: string): boolean {
    return this.#recordings.has(id);
  }

  /**
   * 解析一帧被记录。 `outcome` 解析一帧被记录结束并保存，但最终结束。
   */
  async start(id: string, target: WebContents, { title, maxSeconds, projectId }: { title: string; maxSeconds: number; projectId: string }): Promise<{ outcome: Promise<GameRecordingSaved> }> {
    if (this.#recordings.has(id)) throw new Error("This game is already recording.");
    if (target.isDestroyed()) throw new Error("The game is no longer running.");
    this.#install();
    // 同步到地图条目，这样第二个开始无法通过上面的检查。
    const directory = mkdtempSync(path.join(tmpdir(), "ohmygame-recording-"));
    const host = new BrowserWindow({
      show: false,
      title: "Game recorder",
      webPreferences: { partition: PARTITION, preload: this.options.preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    let hostFinished!: Recording["hostFinished"];
    const finished = new Promise<number>((resolve, reject) => { hostFinished = { resolve, reject }; });
    finished.catch(() => undefined);
    const file = path.join(directory, "recording");
    const recording: Recording = { id, projectId, title, host, target, directory, file, sink: createWriteStream(file), bytes: 0, stopRequested: false, hostFinished, finished };
    recording.sink.on("error", (cause) => recording.hostFinished.reject(cause));
    this.#recordings.set(id, recording);
    this.#hosts.set(host.webContents.id, recording);
    host.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    host.webContents.on("will-navigate", (event) => event.preventDefault());
    host.webContents.on("render-process-gone", () => recording.hostFinished.reject(new Error("The recorder stopped unexpectedly.")));
    const stopWithGame = () => {
      if (recording.started) this.stop(id);
      else recording.hostFinished.reject(new Error("The game is no longer running."));
    };
    target.once("destroyed", stopWithGame);
    let startLimit: ReturnType<typeof setTimeout> | undefined;
    try {
      recording.started = await Promise.race([
        this.#startPage(recording),
        new Promise<never>((_resolve, reject) => { startLimit = setTimeout(() => reject(new Error("The recording could not be started.")), START_TIMEOUT_MS); }),
        // 录制器崩溃或应用关闭也结束了等待。
        recording.finished.then(() => new Promise<never>(() => {})),
      ]);
    } catch (cause) {
      clearTimeout(startLimit);
      if (!target.isDestroyed()) target.removeListener("destroyed", stopWithGame);
      await this.#discard(recording);
      throw cause;
    }
    clearTimeout(startLimit);
    if (recording.stopRequested) this.#askToFinish(recording);
    else recording.timer = setTimeout(() => this.stop(id), maxSeconds * 1000);
    return {
      outcome: this.#outcome(recording).finally(() => {
        if (!target.isDestroyed()) target.removeListener("destroyed", stopWithGame);
      }),
    };
  }

  /** 结束录制；其 `outcome` 报告结果。两次停止是无害的。 */
  stop(id: string): void {
    const recording = this.#recordings.get(id);
    if (!recording || recording.stopRequested) return;
    recording.stopRequested = true;
    clearTimeout(recording.timer);
    this.options.onSaving?.(id);
    // 仍然开始的页面还没有停止； `start` 问它一旦停止就停止。
    if (recording.started) this.#askToFinish(recording);
  }

  async #startPage({ host }: Recording): Promise<GameRecorderStarted> {
    await host.loadURL(this.options.hostUrl);
    // 显示抓取需要用户的手势，这个手势代表：页面是我们的，它只捕捉到这个类名的目标。
    return await host.webContents.executeJavaScript(`window.startRecording(${JSON.stringify(SETTINGS)})`, true) as GameRecorderStarted;
  }

  #askToFinish(recording: Recording): void {
    recording.timer = setTimeout(() => recording.hostFinished.reject(new Error("The recording could not be finished.")), FINISH_TIMEOUT_MS);
    if (recording.host.isDestroyed()) {
      recording.hostFinished.reject(new Error("The recorder stopped unexpectedly."));
      return;
    }
    recording.host.webContents.executeJavaScript("window.stopRecording()").catch((cause: unknown) => {
      recording.hostFinished.reject(cause instanceof Error ? cause : new Error(String(cause)));
    });
  }

  /** 放弃所有录音，只因关闭。 */
  close(): void {
    for (const recording of [...this.#recordings.values()]) {
      recording.hostFinished.reject(new Error("The app closed while recording."));
    }
  }

  async #outcome(recording: Recording): Promise<GameRecordingSaved> {
    let duration: number;
    try {
      duration = await recording.finished;
      clearTimeout(recording.timer);
      await this.#closeSink(recording);
    } catch (cause) {
      await this.#discard(recording);
      throw cause;
    }
    let saved: GameRecordingSaved;
    try {
      // 隐藏窗口会一直停留到完成。如果是最后一个窗口，关闭它就可以退出应用，并在上传时停止服务。
      saved = await this.options.save({ ...recording.started!, path: recording.file, title: recording.title, duration, bytes: recording.bytes }, recording.projectId);
    } catch (cause) {
      this.#forget(recording);
      // 5分钟的比赛值得保留当项目无法承受他们。
      throw new Error(`${cause instanceof Error ? cause.message : String(cause)} The recording is still at ${recording.file}.`, { cause });
    }
    await rm(recording.directory, { recursive: true, force: true }).catch(() => undefined);
    this.#forget(recording);
    return saved;
  }

  #closeSink(recording: Recording): Promise<void> {
    return new Promise((resolve, reject) => {
      // 最后一个失败的写法，如同在全磁盘上一样，不能通过整个文件。
      if (recording.sink.errored) { reject(recording.sink.errored); return; }
      recording.sink.end((cause?: Error | null) => { if (cause) reject(cause); else resolve(); });
    });
  }

  #forget(recording: Recording): void {
    clearTimeout(recording.timer);
    if (this.#recordings.get(recording.id) === recording) this.#recordings.delete(recording.id);
    if (!recording.host.isDestroyed()) {
      this.#hosts.delete(recording.host.webContents.id);
      recording.host.destroy();
    } else {
      for (const [id, entry] of this.#hosts) if (entry === recording) this.#hosts.delete(id);
    }
  }

  async #discard(recording: Recording): Promise<void> {
    recording.sink.destroy();
    await rm(recording.directory, { recursive: true, force: true }).catch(() => undefined);
    this.#forget(recording);
  }

  #install(): void {
    if (this.#installed) return;
    this.#installed = true;
    session.fromPartition(PARTITION).setDisplayMediaRequestHandler((request, callback) => {
      const contents = request.frame ? webContents.fromFrame(request.frame) : undefined;
      const recording = contents ? this.#hosts.get(contents.id) : undefined;
      const frame = recording && !recording.target.isDestroyed() ? recording.target.mainFrame : undefined;
      if (!recording || !frame || frame.isDestroyed?.()) {
        // Electron 取消了 null 上的请求； `{}` 当视频被请求时，会将请求扔到它的Aync包装器内。
        callback(null as never);
        if (recording && !recording.started) recording.hostFinished.reject(new Error("The game is no longer running."));
        return;
      }
      // 游戏在被捕获时会不断通过扬声器播放。
      try {
        callback({ video: frame, audio: frame, enableLocalEcho: true });
      } catch {
        // Electron 已经拒绝了 getDisplayMedia ()，如果帧在中途消失。
        if (!recording.started) recording.hostFinished.reject(new Error("The game is no longer running."));
      }
    });
    ipcMain.handle("ohmygame:game-recorder-chunk", async (event, bytes: unknown) => {
      const recording = this.#hosts.get(event.sender.id);
      if (!recording || !(bytes instanceof Uint8Array) || recording.sink.writableEnded) return;
      recording.bytes += bytes.length;
      // 编码器的 WritableStream 等待此回复后再发送下一个块。
      await new Promise<void>((resolve, reject) => {
        recording.sink.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length), (error) => error ? reject(error) : resolve());
      });
      if (recording.bytes >= GAME_RECORDING_MAX_BYTES) this.stop(recording.id);
    });
    ipcMain.on("ohmygame:game-recorder-finished", (event: IpcMainEvent, duration: unknown) => {
      const recording = this.#hosts.get(event.sender.id);
      if (!recording) return;
      // 游戏离开后，页面也自行完成。
      if (!recording.stopRequested) this.stop(recording.id);
      recording.hostFinished.resolve(typeof duration === "number" && Number.isFinite(duration) ? duration : 0);
    });
    ipcMain.on("ohmygame:game-recorder-failed", (event: IpcMainEvent, message: unknown) => {
      this.#hosts.get(event.sender.id)?.hostFinished.reject(new Error(typeof message === "string" ? message : "The recording failed."));
    });
  }
}
