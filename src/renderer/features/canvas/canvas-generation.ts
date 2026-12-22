import { createContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AgentModelRef, AssetCanvasNode, AssetCanvasNodeType, AssetCanvasReference, BackgroundRemovalModel, ImageModel, ImageModelRef, LibraryUploadMediaType, MediaProviderStatus, Model3DModel, ModelRef, ProjectState, TextEffort, ToolJob, VideoModel } from "@/shared/contracts/contracts.js";
import type { CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import type { CanvasNodeVersion } from "@/shared/canvas/canvas-workspace.js";
import type { ProjectCanvasNode } from "@/shared/plugins/plugins.js";
import { canvasDiffOps, type CanvasOp } from "@/shared/canvas-core/ops.js";
import { MODEL_3D_MAX_REFERENCE_IMAGES } from "@/shared/media/generation-config.js";
import { videoReferenceLimit } from "@/shared/media/video-references.js";
import { AUDIO_KINDS, type AudioKind, type AudioModel, type AudioProviderCatalogStatus } from "@/shared/media/audio.js";
import { sameJson } from "@/shared/utils/same-json.js";
import { addCanvasMedia, addCanvasMediaFromProject, getProjectPluginCanvas, listAudioModelCatalog, listImageModelCatalog, listModel3DCatalog, listModel3DOperations, listVideoModelCatalog, MODELS_CHANGED_EVENT } from "@/renderer/api/api.js";
import { useTextModels, type AgentModelCatalogState } from "@/renderer/features/agent/agent-model-catalog.js";
import { errorMessage, nodeModel3D, type AssetCanvasFlowData } from "./asset-canvas-flow.js";
import type { CanvasBoardStore } from "./canvas-board-store.js";
import type { CanvasContent } from "./canvas-content.js";
import { cancelCanvasJob, generateCanvasMedia, generateCanvasText, getCanvasBoardVersions, listCanvasJobs } from "./canvas-api.js";
import { checkReferenceImage, imageReferenceLimit, nodeGenerationSettings, selectedVideoModel, toAssetCanvasNode, toFlowNode, type RememberedSettings } from "./canvas-node-flow.js";
import { followCanvasChanges } from "./canvas-sync.js";
import { textEffortData } from "./canvas-text-composer.js";
import { canvasMedia, type CanvasMedia } from "@/renderer/features/asset/media-assets.js";
import type { ProjectMedia } from "@/renderer/features/asset/media-picker.js";
import { prepareVideoReferenceFile } from "@/renderer/features/asset/video-reference-files.js";
import { workspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { useProjectPluginsRevision } from "@/renderer/features/project/project-plugin-contributions.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { t } from "@/renderer/i18n.js";

/** 模型中每种生成节点都提供，项目默认为新节点。 */
export interface CanvasModelCatalogs {
  image: { models: ImageModel[]; backgroundRemovalModels: BackgroundRemovalModel[]; providers: MediaProviderStatus[]; defaultModel?: ImageModelRef };
  video: { models: VideoModel[]; providers: MediaProviderStatus[]; defaultModel?: ModelRef };
  audio: { models: AudioModel[]; providers: AudioProviderCatalogStatus[]; defaultModels: Partial<Record<AudioKind, ModelRef>> };
  model3D: { models: Model3DModel[]; operationModels: Model3DModel[]; providers: MediaProviderStatus[]; defaultModel?: ModelRef };
}

type Loaded = {
  image: CanvasModelCatalogs["image"];
  video: CanvasModelCatalogs["video"];
  audio: CanvasModelCatalogs["audio"];
  model3D: Omit<CanvasModelCatalogs["model3D"], "operationModels">;
  operationModels: Model3DModel[];
};
const EMPTY: Loaded = {
  image: { models: [], backgroundRemovalModels: [], providers: [] },
  video: { models: [], providers: [] },
  audio: { models: [], providers: [], defaultModels: {} },
  model3D: { models: [], providers: [] },
  operationModels: [],
};

/**
 * 模型目录，在设置改变模型时再读一次，每30秒，而云3D提供者的可用性可以改变。旧编辑器用它的板读它们；这在 PR 9中也随之出现。
 */
export function useCanvasModelCatalogs(project: Pick<ProjectState, "mediaModelDefaults">): CanvasModelCatalogs {
  const [loaded, setLoaded] = useState(EMPTY);
  const cloud = useRef(false);
  cloud.current = loaded.model3D.providers.some((provider) => provider.cloud && provider.cloud.availability !== "sign_in_required");
  useEffect(() => {
    let active = true;
    const set = <K extends keyof Loaded>(key: K, value: Loaded[K]) => { if (active) setLoaded((current) => sameJson(current[key], value) ? current : { ...current, [key]: value }); };
    const model3D = () => listModel3DCatalog().then((catalog) => set("model3D", { models: catalog.models, providers: catalog.providers, ...(catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}) }), () => undefined);
    const refresh = () => {
      void listImageModelCatalog().then((catalog) => set("image", { models: catalog.models, backgroundRemovalModels: catalog.backgroundRemovalModels ?? [], providers: catalog.providers, ...(catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}) }), () => undefined);
      void listVideoModelCatalog().then((catalog) => set("video", { models: catalog.models, providers: catalog.providers, ...(catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}) }), () => undefined);
      void listAudioModelCatalog().then((catalog) => set("audio", { models: catalog.models, providers: catalog.providers, defaultModels: catalog.defaultModels ?? {} }), () => undefined);
      void listModel3DOperations().then((models) => set("operationModels", models), () => undefined);
      void model3D();
    };
    refresh();
    const timer = setInterval(() => { if (cloud.current && document.visibilityState !== "hidden") void model3D(); }, 30_000);
    window.addEventListener(MODELS_CHANGED_EVENT, refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener(MODELS_CHANGED_EVENT, refresh); };
  }, []);
  // 项目对象随其任何字段而变化；其默认值很少发生。
  const defaultsKey = JSON.stringify(project.mediaModelDefaults ?? {});
  return useMemo(() => withDefaults(loaded, JSON.parse(defaultsKey) as NonNullable<ProjectState["mediaModelDefaults"]>), [loaded, defaultsKey]);
}

function withDefaults(loaded: Loaded, defaults: NonNullable<ProjectState["mediaModelDefaults"]>): CanvasModelCatalogs {
  const audioDefaults = Object.fromEntries(AUDIO_KINDS.flatMap((kind) => {
    const model = defaults[kind] ?? loaded.audio.defaultModels[kind];
    return model ? [[kind, model]] : [];
  }));
  const image = defaults.image ?? loaded.image.defaultModel, video = defaults.video ?? loaded.video.defaultModel, model3D = defaults["3d"] ?? loaded.model3D.defaultModel;
  return {
    image: { ...loaded.image, ...(image ? { defaultModel: image } : {}) },
    video: { ...loaded.video, ...(video ? { defaultModel: video } : {}) },
    audio: { ...loaded.audio, defaultModels: audioDefaults },
    model3D: { ...loaded.model3D, operationModels: loaded.operationModels, ...(model3D ? { defaultModel: model3D } : {}) },
  };
}

/** 节点在做些什么：它的最新工作，这个窗口在守护进程有工作之前正在为它做什么。 */
export interface CanvasNodeRun {
  job?: ToolJob;
  /** 成功成功的结果，最古老的。 */
  versions?: readonly CanvasNodeVersion[];
  /** 运行它的请求正在路上，或者一个文本节点正在写入。 */
  starting?: boolean;
  uploading?: boolean;
  /** 为什么这个窗口最后的尝试失败了。 */
  error?: string;
}
const IDLE: CanvasNodeRun = {};

/**
 * 棋盘的工作，是最新第一款，因为守护进程列出它们，所以被节点保留，因此一个节点的身体只有在自己的运行变化时才会再次绘制。 `upstream` 是每个节点最后完成的运行读取的内容，以显示什么是过时的。
 */
export class CanvasJobs {
  readonly #listeners = new Set<() => void>();
  #runs = new Map<string, CanvasNodeRun>();
  #upstream: Record<string, Record<string, string> | undefined> = {};

  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => this.#listeners.delete(listener); };
  readonly run = (nodeId: string): CanvasNodeRun => this.#runs.get(nodeId) ?? IDLE;
  readonly upstream = (): Record<string, Record<string, string> | undefined> => this.#upstream;

  /** 守护进程列表中包含此板的工作，以及它的节点版本。 */
  set(jobs: readonly ToolJob[], versions: Readonly<Record<string, readonly CanvasNodeVersion[]>>): void {
    const latest = new Map<string, ToolJob>(), upstream: Record<string, Record<string, string> | undefined> = {};
    for (const job of jobs) {
      const nodeId = job.context?.nodeId;
      if (!nodeId) continue;
      if (!latest.has(nodeId)) latest.set(nodeId, job);
      if (job.status === "succeeded" && !Object.hasOwn(upstream, nodeId)) upstream[nodeId] = job.upstream;
    }
    let changed = !sameJson(upstream, this.#upstream);
    if (changed) this.#upstream = upstream;
    const runs = new Map(this.#runs);
    for (const nodeId of new Set([...runs.keys(), ...latest.keys(), ...Object.keys(versions)])) {
      const run = runs.get(nodeId) ?? IDLE, job = latest.get(nodeId), made = versions[nodeId];
      if (sameJson(run.job, job) && sameJson(run.versions, made)) continue;
      const { job: _job, versions: _versions, ...rest } = run;
      runs.set(nodeId, { ...rest, ...(job ? { job } : {}), ...(made?.length ? { versions: made } : {}) });
      changed = true;
    }
    if (changed) { this.#runs = runs; this.#emit(); }
  }

  /** 守护魔刚刚回答的工作，在它的名单之前。 */
  put(job: ToolJob): void {
    if (job.context?.nodeId) this.update(job.context.nodeId, { job });
  }

  /** 改变这个窗口对一个节点运行的了解。 */
  update(nodeId: string, change: Partial<CanvasNodeRun>): void {
    const next: CanvasNodeRun = { ...this.run(nodeId) };
    for (const [key, value] of Object.entries(change) as Array<[keyof CanvasNodeRun, unknown]>) {
      if (value === undefined || value === false) delete next[key];
      else (next as Record<string, unknown>)[key] = value;
    }
    if (sameJson(next, this.run(nodeId))) return;
    this.#runs = new Map(this.#runs).set(nodeId, next);
    this.#emit();
  }

  #emit(): void { for (const listener of [...this.#listeners]) listener(); }
}

export function useCanvasNodeRun(jobs: CanvasJobs, nodeId: string): CanvasNodeRun {
  return useSyncExternalStore(jobs.subscribe, () => jobs.run(nodeId));
}

/** 生成节点需要编辑器的哪些：模型，运行，以及启动或喂食它们的行动。 */
export interface CanvasGeneration {
  projectId: string;
  store: CanvasBoardStore;
  catalogs: CanvasModelCatalogs;
  text: AgentModelCatalogState;
  jobs: CanvasJobs;
  media: CanvasMedia[];
  content: CanvasContent;
  /** 项目活动插件的画布节点。 */
  plugins: readonly ProjectCanvasNode[];
  generate(nodeId: string): void;
  cancel(nodeId: string): void;
  write(nodeId: string, model: AgentModelRef, effort: TextEffort): void;
  upload(nodeId: string, files: File[]): void;
  pick(nodeId: string, file: ProjectMedia): void;
  /** 保留所选择的表格，用于其类型的下一个新节点。 */
  remember(type: AssetCanvasNodeType, data: AssetCanvasFlowData): void;
  /** 什么样的新节点开始这种类型的。 */
  remembered(): RememberedSettings;
}
export const CanvasGenerationContext = createContext<CanvasGeneration | undefined>(undefined);

/** 字段一次输入一个字符，其一行中的更改将取消为一个。 */
const TYPED = new Set(["prompt", "instruction", "text", "lyrics", "negativePrompt", "style"]);

/**
 * 合并补丁，使 `data` 旧编辑器的表单所描述的 `node`，以及它是否只更改打过的文本。表格将一些设置与 `params` 区分开来； `toAssetCanvasNode` 把它们放回。
 */
export function canvasFormPatch(node: AssetCanvasNode, data: AssetCanvasFlowData, catalogs: CanvasModelCatalogs): { patch: Record<string, unknown>; typed: boolean } | undefined {
  const flow = toFlowNode(node, catalogs.image.models, catalogs.video.models);
  const [op] = canvasDiffOps({ nodes: [node], edges: [] }, { nodes: [toAssetCanvasNode({ ...flow, data }, catalogs.model3D.models)], edges: [] });
  if (op?.op !== "update-node") return undefined;
  const keys = Object.keys(op.patch), changed = Object.keys((op.patch.data ?? {}) as object);
  return { patch: op.patch, typed: keys.length === 1 && keys[0] === "data" && changed.length > 0 && changed.every((key) => TYPED.has(key)) };
}

/** 一个节点的最大文件作为参考。 */
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/**
 * 通过守护进程运行棋盘的生成节点：开始并取消其工作，写文字节点，并添加引用文件。棋盘上的变化会通过 `apply`，所以它会立即显示并撤销。
 */
export function useCanvasGeneration({ project, store, content, assets, apply, onAssetsAdded }: {
  project: Pick<ProjectState, "id" | "mediaModelDefaults">;
  store: CanvasBoardStore;
  content: CanvasContent;
  assets: readonly CanvasAssetCatalogEntry[];
  apply: (ops: CanvasOp[]) => void;
  onAssetsAdded?: (entries: CanvasAssetCatalogEntry[]) => void;
}): CanvasGeneration {
  const catalogs = useCanvasModelCatalogs(project), text = useTextModels(), plugins = useCanvasPluginNodes(project.id);
  const [jobs] = useState(() => new CanvasJobs());
  const remembered = useRef<RememberedSettings>({});
  const projectId = project.id, boardId = store.boardId;
  useEffect(() => {
    let active = true;
    const refresh = () => Promise.all([listCanvasJobs(projectId), getCanvasBoardVersions(projectId, boardId)]).then(([list, versions]) => {
      if (active) jobs.set(list.filter((job) => job.context?.boardId === boardId), versions);
    }, () => { /* 节点保持其最后运行。 */ });
    void refresh();
    const stop = followCanvasChanges(projectId, "jobs", refresh);
    return () => { active = false; stop(); };
  }, [projectId, boardId, jobs]);
  const media = useMemo(() => assets.map(canvasMedia), [assets]);
  const added = useRef(onAssetsAdded); added.current = onAssetsAdded;
  return useMemo(() => {
    const version = workspaceVersion(projectId);
    const find = (id: string) => store.state().board.nodes.find((node) => node.id === id);
    const flowOf = (node: AssetCanvasNode) => toFlowNode(node, catalogs.image.models, catalogs.video.models);
    /** 改变一个节点，就像它的形式一样，从现在的板上。 */
    const edit = (id: string, update: (data: AssetCanvasFlowData) => AssetCanvasFlowData) => {
      const node = find(id), change = node && canvasFormPatch(node, update(flowOf(node).data), catalogs);
      if (change) apply([{ op: "update-node", id, patch: change.patch }]);
    };
    const fail = (id: string, cause: unknown) => jobs.update(id, { error: errorMessage(cause) });
    const addReferences = (id: string, entries: CanvasAssetCatalogEntry[]) => {
      added.current?.(entries);
      const field = find(id)?.type === "video" ? "references" : "images";
      edit(id, (data) => ({ ...data, [field]: [...(data[field] ?? []), ...entries.map((entry): AssetCanvasReference => ({ type: "library", assetId: entry.id }))] }));
    };
    return {
      projectId, store, catalogs, text, jobs, media, content, plugins,
      generate: async (id) => {
        const run = jobs.run(id);
        if (run.starting || run.job?.status === "running") return;
        jobs.update(id, { starting: true, error: undefined });
        try {
          await store.flush();
          jobs.put(await generateCanvasMedia(projectId, boardId, id, version));
        } catch (cause) { fail(id, cause); } finally { jobs.update(id, { starting: false }); }
      },
      cancel: async (id) => {
        const job = jobs.run(id).job;
        if (job?.status !== "running") return;
        try { jobs.put(await cancelCanvasJob(projectId, job.id)); } catch (cause) { fail(id, cause); }
      },
      write: async (id, model, effort) => {
        const node = find(id);
        if (node?.type !== "text" || jobs.run(id).starting) return;
        const instruction = node.data.instruction.trim();
        if (!instruction) { jobs.update(id, { error: t("assetCanvas.instructionRequired") }); return; }
        jobs.update(id, { starting: true, error: undefined });
        try {
          await store.flush();
          const result = await generateCanvasText(projectId, instruction, model, effort, { boardId, nodeId: id }, version);
          edit(id, (data) => ({ ...data, text: result.text, textModel: result.model, ...textEffortData(effort) }));
        } catch (cause) { fail(id, cause); } finally { jobs.update(id, { starting: false }); }
      },
      upload: async (id, files) => {
        const node = find(id);
        if (!node || !files.length || jobs.run(id).uploading) return;
        const flow = flowOf(node), video = node.type === "video";
        const limit = node.type === "image" ? imageReferenceLimit(flow, catalogs.image.models)
          : node.type === "model-3d" ? nodeModel3D(flow, catalogs.model3D.models)?.maxReferenceImages ?? MODEL_3D_MAX_REFERENCE_IMAGES
            : video ? videoReferenceLimit(selectedVideoModel(flow, catalogs.video.models), flow.data.referenceMode) : 0;
        const room = limit - ((video ? flow.data.references : flow.data.images)?.length ?? 0);
        if (files.length > room) {
          jobs.update(id, { error: video ? t("assetCanvas.modeAccepts", { count: Math.max(0, room) }) : room <= 0 ? t("assetCanvas.noMoreReferences") : t("assetCanvas.addUpTo", { count: room }) });
          return;
        }
        jobs.update(id, { uploading: true, error: undefined });
        try {
          const entries: CanvasAssetCatalogEntry[] = [];
          for (const file of files) {
            const upload = video ? prepareVideoReferenceFile(file) : { file: checkReferenceImage(file), mediaType: file.type as LibraryUploadMediaType };
            if (upload.file.size > MAX_UPLOAD_BYTES) throw new Error(t("assetCanvas.uploadSize"));
            entries.push(await addCanvasMedia(projectId, upload.file, upload.mediaType));
          }
          addReferences(id, entries);
        } catch (cause) { fail(id, cause); } finally { jobs.update(id, { uploading: false }); }
      },
      pick: async (id, file) => {
        try { addReferences(id, [await addCanvasMediaFromProject(projectId, { projectId: file.projectId, path: file.path })]); }
        catch (cause) { fail(id, cause); }
      },
      remember: (type, data) => {
        const settings = nodeGenerationSettings({ type, data });
        if (settings) remembered.current = { ...remembered.current, [type]: settings };
      },
      remembered: () => remembered.current,
    } satisfies CanvasGeneration;
  }, [projectId, boardId, store, catalogs, text, jobs, media, content, plugins, apply]);
}

/** 项目活动插件的画布节点，当它的插件或运行时间更改时再次读取。失败的读取不提供任何内容。 */
function useCanvasPluginNodes(projectId: string): readonly ProjectCanvasNode[] {
  const [nodes, setNodes] = useState<readonly ProjectCanvasNode[]>([]);
  const runtime = useReadyRuntimeGeneration(), revision = useProjectPluginsRevision();
  useEffect(() => {
    let active = true;
    void getProjectPluginCanvas(projectId).then((canvas) => canvas.nodes, () => []).then((loaded) => { if (active) setNodes(loaded); });
    return () => { active = false; };
  }, [projectId, runtime, revision]);
  return nodes;
}
