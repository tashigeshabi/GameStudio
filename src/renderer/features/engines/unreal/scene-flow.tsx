import { useState, type ReactNode } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useNodesState,
  useEdgesState,
  addEdge,
  type Node,
  type Edge,
  type NodeProps,
} from "@xyflow/react";
import { sceneIds } from "@/shared/contracts/scene-flow.js";
import type { ForestRun } from "@/shared/contracts/forest.js";
import { Button, Dialog } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./scene-flow.css";

const names = [
  "sourcesNode",
  "convertNode",
  "placeNode",
  "verifyNode",
  "playNode",
] as const;
const ports = ["GLB", "FBX", "UMAP", "✓ UMAP"];
export const label = (i: number) => t(`forest.${names[i]!}`);
export function completed(last?: ForestRun) {
  return !last || last.stage === "undone"
    ? 0
    : (last.completed ?? (last.stage === "succeeded" ? 5 : 0));
}
function state(i: number, last?: ForestRun) {
  const n = completed(last);
  if (i < n) return "succeeded";
  if (i !== n || !last || last.stage === "undone" || last.stage === "succeeded")
    return "pending";
  return last.stage === "failed" || last.stage === "interrupted"
    ? last.stage
    : "running";
}
export function StageList({ last }: { last?: ForestRun }) {
  return (
    <div className="gs-progress">
      {sceneIds.map((id, i) => (
        <div key={id} data-stage={state(i, last)}>
          <span>
            0{i + 1}　{label(i)}
          </span>
          <small>{t(`forest.${state(i, last)}`)}</small>
        </div>
      ))}
    </div>
  );
}
type StageNode = Node<{ status: ReturnType<typeof state> }, "stage">;
function Stage({ id, data }: NodeProps<StageNode>) {
  const i = sceneIds.indexOf(id);
  return (
    <div className="gs-stage" data-stage={data.status}>
      {i > 0 && <Handle type="target" position={Position.Left} />}
      <small>
        0{i + 1}　{t(`forest.${data.status}`)}
      </small>
      <strong>{label(i)}</strong>
      <span>
        {ports[i - 1] ?? t("forest.inputGraph")}　→　
        {ports[i] ?? t("forest.outputGraph")}
      </span>
      {i < 4 && <Handle type="source" position={Position.Right} />}
    </div>
  );
}
const nodeTypes = { stage: Stage };
const make = (
  id: string,
  position = { x: sceneIds.indexOf(id) * 252, y: 0 },
): StageNode => ({ id, type: "stage", position, data: { status: "pending" } });
const links = sceneIds
  .slice(1)
  .map((target, i) => ({ id: "link-" + i, source: sceneIds[i]!, target }));
const key = "gamestudio:ue-template:v1";
type Props = {
  last?: ForestRun;
  busy: boolean;
  close: () => void;
  run: (end: number, resume?: string) => void;
  review: ReactNode;
};
export function SceneFlow(props: Props) {
  return (
    <Dialog
      open
      size="lg"
      className="gs-stage-dialog"
      title={t("forest.pipeline")}
      onClose={props.close}
    >
      <ReactFlowProvider>
        <Editor {...props} />
      </ReactFlowProvider>
    </Dialog>
  );
}
function Editor({ last, busy, run, review }: Props) {
  const [nodes, setNodes, onNodesChange] = useNodesState<StageNode>(
    sceneIds.map((id) => make(id)),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(links);
  const [note, setNote] = useState("");
  const flow = useReactFlow();
  const done = completed(last);
  const end = nodes.length - 1;
  const valid = (end: number) =>
    end >= 0 &&
    sceneIds.slice(0, end + 1).every((id) => nodes.some((n) => n.id === id)) &&
    links
      .slice(0, end)
      .every((l) =>
        edges.some((e) => e.source === l.source && e.target === l.target),
      );
  function insert(id: string, point?: { x: number; y: number }) {
    if (!sceneIds.includes(id) || nodes.some((n) => n.id === id)) return;
    setNodes((ns) => [...ns, make(id, point)]);
    setNote("");
  }
  function restore(saved: boolean) {
    try {
      const data: unknown = saved
        ? JSON.parse(localStorage.getItem(key) ?? "null")
        : sceneIds.map((id) => make(id).position);
      if (
        !Array.isArray(data) ||
        !data.length ||
        data.length > 5 ||
        data.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))
      )
        throw Error();
      setNodes(
        sceneIds
          .slice(0, data.length)
          .map((id, i) => make(id, { x: data[i].x, y: data[i].y })),
      );
      setEdges(links.slice(0, data.length - 1));
      setNote("");
      requestAnimationFrame(() => void flow.fitView());
    } catch {
      setNote(t("forest.noGraph"));
    }
  }
  function save() {
    try {
      localStorage.setItem(
        key,
        JSON.stringify(
          sceneIds
            .slice(0, nodes.length)
            .map((id) => nodes.find((n) => n.id === id)?.position),
        ),
      );
      setNote(t("forest.savedGraph"));
    } catch {
      setNote(t("forest.noGraph"));
    }
  }
  const canContinue = done <= end && !last?.blocked;
  const resume = done > 0 ? last?.id : undefined;
  return (
    <div
      className="nodrag nopan nowheel gs-editor"
      onKeyDown={(e) => {
        if (e.key === "Escape") return;
        e.stopPropagation();
        if (!busy && ["Delete", "Backspace"].includes(e.key)) {
          e.preventDefault();
          void flow.deleteElements({
            nodes: nodes.filter((n) => n.selected),
            edges: edges.filter((e) => e.selected),
          });
        }
      }}
    >
      <div className="gs-actions">
        <Button size="sm" disabled={busy} onClick={() => restore(false)}>
          {t("forest.resetGraph")}
        </Button>
        <Button size="sm" disabled={busy || !valid(end)} onClick={save}>
          {t("forest.saveGraph")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => restore(true)}>
          {t("forest.loadGraph")}
        </Button>
        <small role="status">{note}</small>
      </div>
      <div className="gs-workbench">
        <aside>
          <strong>{t("forest.library")}</strong>
          {sceneIds.map((id, i) => (
            <div key={id}>
              {i < 3 && (
                <small>
                  {
                    [t("forest.assets"), t("forest.tools"), t("forest.engine")][
                      i
                    ]
                  }
                </small>
              )}
              <Button
                size="sm"
                draggable={!busy}
                disabled={busy}
                onDragStart={(e) =>
                  e.dataTransfer.setData("application/gs-stage", id)
                }
                onClick={() => {
                  if (nodes.some((n) => n.id === id))
                    void flow.fitView({
                      nodes: [{ id }],
                      maxZoom: 1,
                      duration: 200,
                    });
                  else insert(id);
                }}
              >
                {label(i)}
              </Button>
            </div>
          ))}
        </aside>
        <ReactFlow<StageNode>
          nodes={nodes.map((n) => ({
            ...n,
            data: { status: state(sceneIds.indexOf(n.id), last) },
          }))}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (!busy)
              insert(
                e.dataTransfer.getData("application/gs-stage"),
                flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
              );
          }}
          isValidConnection={(c) =>
            links.some((l) => l.source === c.source && l.target === c.target) &&
            !edges.some((e) => e.target === c.target)
          }
          onConnect={(c) => setEdges((es) => addEdge(c, es))}
          deleteKeyCode={null}
          nodesDraggable={!busy}
          nodesConnectable={!busy}
          fitView
          fitViewOptions={{ padding: 0.08 }}
          minZoom={0.15}
          maxZoom={1.6}
        >
          <Background />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <small>{valid(end) ? t("forest.hintGraph") : t("forest.badGraph")}</small>
      <div className="gs-actions">
        {valid(end) && (
          <small>
            {t("forest.through")} · {label(end)}
          </small>
        )}
        {canContinue && (
          <>
            <strong>
              {t("forest.nextStep")} · {label(done)}
            </strong>
            <Button
              disabled={busy || !valid(done)}
              onClick={() => run(done, resume)}
            >
              {t("forest.only")}
            </Button>
            <Button
              variant="primary"
              disabled={busy || !valid(end)}
              onClick={() => run(end, resume)}
            >
              {last?.stage === "failed"
                ? t("forest.retryGraph")
                : t("forest.fromHere")}
            </Button>
          </>
        )}
        <Button disabled={busy || !valid(end)} onClick={() => run(end)}>
          {t("forest.full")}
        </Button>
      </div>
      <small>
        {last?.blocked ? t("forest.blockedGraph") : t("forest.restartWarning")}
      </small>
      {review}
    </div>
  );
}
