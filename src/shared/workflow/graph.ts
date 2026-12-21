export type AdapterKind = "engine" | "tool" | "platform" | "canvas";
export type PortType =
  | "workspace"
  | "scene"
  | "model3d"
  | "level"
  | "verified-level"
  | "artifact"
  | "result"
  | "media"
  | "image"
  | "audio"
  | "video"
  | "text"
  | "json";
export interface Port {
  type: PortType;
  format?: string;
  optional?: boolean;
  multiple?: boolean;
}
export interface Definition {
  type: string;
  version: number;
  title: string;
  inputs: Record<string, Port>;
  output: Port;
  effect?: "editor" | "publish" | "write";
}
export interface Adapter {
  id: string;
  kind: AdapterKind;
  nodes: Definition[];
}
export interface Step {
  id: string;
  type: string;
  inputs?: Record<string, string[]>;
}
export interface Graph {
  version: 1;
  steps: Step[];
}
export type RunState =
  | "running"
  | "failed"
  | "succeeded"
  | "interrupted"
  | "cancelled"
  | "skipped"
  | "reused";
export interface RecordRow {
  id: string;
  kind: string;
  status: RunState;
  created: string;
}
export interface WorkflowOverview {
  canAddWechat?:boolean;
  engines: { id: string; type: string; version?: string }[];
  platforms: { id: string; type: string; needsBuild: boolean }[];
  adapters: Adapter[];
  history: RecordRow[];
}

// 稳定的地形顺序。一个节点可以通过一个端口读取多个输出。
export function compileGraph(
  graph: Graph,
  registry: ReadonlyMap<string, Definition>,
) {
  if (graph.version !== 1 || !graph.steps.length)
    throw Error("Empty or unsupported workflow");
  const byId = new Map<string, Step>();
  for (const step of graph.steps) {
    if (!step.id || byId.has(step.id))
      throw Error("Duplicate or empty node ID");
    if (!registry.has(step.type)) throw Error("Unknown node: " + step.type);
    byId.set(step.id, step);
  }
  const pending = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const step of graph.steps) {
    const spec = registry.get(step.type)!;
    const deps = new Set<string>();
    for (const key of Object.keys(step.inputs ?? {}))
      if (!Object.hasOwn(spec.inputs, key)) throw Error("Unknown port: " + key);
    for (const [key, port] of Object.entries(spec.inputs)) {
      const sources = step.inputs?.[key] ?? [];
      if (
        (!port.optional && !sources.length) ||
        (!port.multiple && sources.length > 1) ||
        new Set(sources).size !== sources.length
      )
        throw Error("Invalid connections: " + step.id + "." + key);
      for (const source of sources) {
        const parent = byId.get(source);
        if (!parent) throw Error("Missing source: " + source);
        const out = registry.get(parent.type)!.output;
        if (
          out.type !== port.type ||
          (port.format && port.format !== out.format)
        )
          throw Error(
            "Incompatible port: " + source + " → " + step.id + "." + key,
          );
        deps.add(source);
      }
    }
    pending.set(step.id, deps.size);
    for (const id of deps) {
      const list = children.get(id) ?? [];
      list.push(step.id);
      children.set(id, list);
    }
  }
  const order = graph.steps.filter((step) => pending.get(step.id) === 0);
  for (const parent of order)
    for (const child of children.get(parent.id) ?? []) {
      pending.set(child, pending.get(child)! - 1);
      if (!pending.get(child)) order.push(byId.get(child)!);
    }
  if (order.length !== graph.steps.length)
    throw Error("Workflow contains a cycle");
  return order;
}
