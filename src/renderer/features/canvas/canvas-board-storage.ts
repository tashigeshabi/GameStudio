import { assertWorkspaceVersion, workspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import type { AssetCanvasDocument, ToolJob } from "@/shared/contracts/contracts.js";
import { isAssetCanvasDocument, withoutContentNodeSizes } from "@/shared/canvas/asset-canvas.js";
import { normalizeLegacyCharacterModes } from "@/shared/canvas/canvas-character-tools.js";
import { migrateSavedNodes } from "@/shared/canvas/canvas-preset-fields.js";
import { mergeCanvasDocument, type CanvasBoardDetail } from "@/shared/canvas/canvas-workspace.js";
import { sameJson } from "@/shared/utils/same-json.js";
import { cancelCanvasJob, generateCanvasMedia, regenerateCanvasFrom, getCanvasBoard, listCanvasJobs, saveCanvasBoard } from "./canvas-api.js";
import { t } from "@/renderer/i18n.js";

export interface CanvasBoardStorage {
  key: string;
  boardId: string;
  load(): Promise<AssetCanvasDocument>;
  save(canvas: AssetCanvasDocument): Promise<AssetCanvasDocument>;
  refresh(canvas: AssetCanvasDocument): Promise<AssetCanvasDocument | undefined>;
  reconcile(submitted: AssetCanvasDocument, current: AssetCanvasDocument, saved: AssetCanvasDocument): AssetCanvasDocument;
  resolveConflict(version: "local" | "remote", canvas: AssetCanvasDocument): Promise<AssetCanvasDocument>;
  jobs(): Promise<ToolJob[]>;
  generate(nodeId: string): Promise<ToolJob>;
  /** 运行一个节点和它的后端；没有它不能存储。 */
  regenerate?(nodeId: string): Promise<{ nodes: string[]; job: ToolJob }>;
  cancel(jobId: string): Promise<ToolJob>;
}
export interface CanvasBoardConflict { local: AssetCanvasDocument; remote: CanvasBoardDetail }

const canvasOnly = ({ id: _id, ...canvas }: CanvasBoardDetail["board"]): AssetCanvasDocument => normalizeLegacyCharacterModes(canvas);
/** 保存在这个浏览器中的草稿可能比当前节点类型早。 */
// compat：自β.5.13起，从β.7和2027-01-05中删除。草稿保存为版本1的版本持有相同的棋盘。
const storedDraft = (canvas: AssetCanvasDocument): AssetCanvasDocument => withoutContentNodeSizes(normalizeLegacyCharacterModes(migrateSavedNodes({ ...canvas, version: 2 as const })));
const conflictMessage = t("canvas.boardEditedElsewhere");

export function createCanvasBoardStorage({ projectId, boardId, onConflict, flushDocuments }: {
  projectId: string;
  boardId: string;
  onConflict(conflict: CanvasBoardConflict): void;
  flushDocuments(): Promise<void>;
}): CanvasBoardStorage {
  let base: CanvasBoardDetail | undefined;
  let loading: Promise<AssetCanvasDocument> | undefined;
  let operations = Promise.resolve<unknown>(undefined);
  let conflicting: (CanvasBoardConflict & { base: AssetCanvasDocument }) | undefined;
  const version = workspaceVersion(projectId);
  const recoveryKey = `canvas-board:${projectId}:${boardId}${version === "0" ? "" : `:${version}`}`;
  const assertWritable = (local?: AssetCanvasDocument) => {
    assertWorkspaceVersion(projectId, version);
    if (!conflicting) return;
    if (local && !sameJson(local, canvasOnly(conflicting.remote.board)) && !sameJson(local, conflicting.local)) {
      remember(local, conflicting.base);
      conflicting = { ...conflicting, local };
      onConflict({ local, remote: conflicting.remote });
    }
    throw new Error(conflictMessage);
  };
  const remember = (local: AssetCanvasDocument, recoveryBase = canvasOnly(base!.board)) => {
    try { localStorage.setItem(recoveryKey, JSON.stringify({ base: recoveryBase, local })); } catch { /* 磁盘自动保存仍然可用。 */ }
  };
  const conflict = (local: AssetCanvasDocument, remote: CanvasBoardDetail, recoveryBase?: AssetCanvasDocument) => {
    conflicting = { local, remote, base: recoveryBase ?? canvasOnly(base!.board) };
    remember(local, conflicting.base);
    onConflict({ local, remote });
  };
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    // 修订更新即使被调用者要求不同的操作在一起时仍会保持序列化。
    const result = operations.catch(() => {}).then(operation);
    operations = result;
    return result;
  };
  const ready = async () => {
    if (loading) await loading;
    if (!base) throw new Error(t("canvas.reloadBeforeSaving"));
  };
  return {
    key: `${projectId}:${boardId}`,
    boardId,
    load: () => {
      // 严格模式和重复的 make 必须共享一个初始化的存储会话。
      loading ??= (async () => {
        base = await getCanvasBoard(projectId, boardId);
        let canvas = canvasOnly(base.board);
        try {
          const stored = JSON.parse(localStorage.getItem(recoveryKey) ?? "null") as { base: AssetCanvasDocument; local: AssetCanvasDocument } | null;
          const draft = stored && { base: storedDraft(stored.base), local: storedDraft(stored.local) };
          if (draft && isAssetCanvasDocument(draft.base) && isAssetCanvasDocument(draft.local)) {
            const merged = mergeCanvasDocument(draft.base, draft.local, canvas);
            if (merged) canvas = merged;
            else { conflict(draft.local, base, draft.base); canvas = draft.local; }
          }
        } catch { /* 错误的恢复数据不会替换保存的棋盘。 */ }
        return canvas;
      })();
      const request = loading;
      void request.catch(() => { if (loading === request) loading = undefined; });
      return request;
    },
    save: (local) => enqueue(async () => {
      await ready();
      assertWritable(local);
      // 装满的棋盘，其键按其他顺序排列，不是编辑。
      if (sameJson(local, canvasOnly(base!.board))) {
        try { localStorage.removeItem(recoveryKey); } catch { /* 磁盘版本已经保存。 */ }
        return local;
      }
      let outgoing = local;
      for (let attempt = 0; attempt < 3; attempt++) {
        remember(outgoing);
        try {
          const saved = await saveCanvasBoard(projectId, { board: { ...outgoing, id: boardId }, revision: base!.revision }, version);
          base = saved;
          loading = Promise.resolve(canvasOnly(saved.board));
          try { localStorage.removeItem(recoveryKey); } catch { /* 保存的棋盘仍然可用而不存贮。 */ }
          return canvasOnly(base.board);
        } catch (cause) {
          if ((cause as { status?: number }).status !== 409 || (cause as { code?: string }).code === "workspace_stale") throw cause;
          const remote = await getCanvasBoard(projectId, boardId);
          const merged = mergeCanvasDocument(canvasOnly(base!.board), outgoing, canvasOnly(remote.board));
          if (!merged) { conflict(outgoing, remote); throw new Error(conflictMessage); }
          base = remote; outgoing = merged;
        }
      }
      throw new Error("The board keeps changing. Try saving again.");
    }),
    refresh: (local) => enqueue(async () => {
      await ready();
      assertWritable(local);
      const remote = await getCanvasBoard(projectId, boardId, base!.revision);
      if (!remote || remote.revision === base!.revision) return;
      const merged = mergeCanvasDocument(canvasOnly(base!.board), local, canvasOnly(remote.board));
      if (!merged) { conflict(local, remote); throw new Error(conflictMessage); }
      base = remote;
      if (!sameJson(merged, canvasOnly(remote.board))) remember(merged);
      loading = Promise.resolve(merged);
      return merged;
    }),
    reconcile: (submitted, current, saved) => {
      const merged = mergeCanvasDocument(submitted, current, saved);
      if (merged) return merged;
      conflict(current, base!, submitted);
      throw new Error(conflictMessage);
    },
    resolveConflict: (choice, local) => enqueue(async () => {
      await ready();
      assertWorkspaceVersion(projectId, version);
      const remote = await getCanvasBoard(projectId, boardId);
      if (choice === "local") {
        const outgoing = conflicting ? mergeCanvasDocument(canvasOnly(conflicting.remote.board), local, canvasOnly(remote.board)) : local;
        if (!outgoing) {
          conflict(local, remote);
          throw new Error("The board changed again. Review the latest version before choosing.");
        }
        remember(outgoing);
        const saved = await saveCanvasBoard(projectId, { board: { ...outgoing, id: boardId }, revision: remote.revision }, version);
        base = saved;
      } else base = remote;
      conflicting = undefined;
      loading = Promise.resolve(canvasOnly(base!.board));
      try { localStorage.removeItem(recoveryKey); } catch { /* 所选版本保存在磁盘上。 */ }
      return canvasOnly(base!.board);
    }),
    jobs: async () => (await listCanvasJobs(projectId)).filter((job) => job.context?.boardId === boardId),
    generate: async (nodeId) => {
      assertWritable();
      await flushDocuments();
      assertWritable();
      return generateCanvasMedia(projectId, boardId, nodeId, version);
    },
    regenerate: async (nodeId) => {
      assertWritable();
      await flushDocuments();
      assertWritable();
      return regenerateCanvasFrom(projectId, boardId, nodeId, version);
    },
    cancel: (jobId) => cancelCanvasJob(projectId, jobId),
  };
}
