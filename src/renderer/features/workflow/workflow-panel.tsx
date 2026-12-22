import { t } from "@/renderer/i18n.js";
import { useEffect, useState } from "react";
import { request } from "@/renderer/api/core/request.js";
import { Button, Dialog } from "@/renderer/ui/index.js";
import type { WorkflowOverview, RunState } from "@/shared/workflow/graph.js";
import "./workflow.css";

const states: Record<RunState, string> = {
  running: "运行中",
  failed: "失败",
  succeeded: "完成",
  cancelled: "已取消",
  interrupted: "中断",
  skipped: "跳过",
  reused: "已复用",
};
const flows: Record<string, string> = {
  "scene.build": "场景搭建",
  "scene.undo": "撤销搭建",
  "canvas.chain": "素材链",
  editor: "打开编辑器",
  wechat: "微信小游戏",
  check: "本地检查",
};
export function WorkflowPanel({
  id,
  close,
}: {
  id: string;
  close: () => void;
}) {
  const [data, setData] = useState<WorkflowOverview>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [revision, refresh] = useState(0);
  const url = "/projects/" + encodeURIComponent(id) + "/workflows";
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await request<WorkflowOverview>(url);
        if (!alive) return;
        setData(result);
        if (result.history.some((row) => row.status === "running"))
          timer = setTimeout(() => void load(), 2000);
      } catch (error) {
        if (alive) setMessage(String(error));
      }
    }
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [url, revision]);
  async function addTarget() {
    setBusy(true);
    setMessage("");
    try {
      await request(url + "/wechat", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      });
      setMessage(t("bench.added"));
      refresh((n) => n + 1);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
      setAdding(false);
    }
  }
  async function check() {
    setBusy(true);
    setMessage("");
    try {
      const response = await request<{ messages: string[] }>(url + "/check", {
        method: "POST",
      });
      setMessage(response.messages.join(" · "));
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
      refresh((n) => n + 1);
    }
  }
  const names = new Map(
    data?.adapters.flatMap((a) =>
      a.nodes.map((n) => [n.type, n.title] as const),
    ),
  );
  const runs = data?.history.filter((r) => r.id.split("/").length === 2) ?? [];
  return (
    <Dialog
      open
      title="工作流与运行记录"
      size="md"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={() => refresh((n) => n + 1)}>
            刷新
          </Button>
          <Button
            variant="primary"
            disabled={busy || !data?.platforms.length}
            onClick={() => void check()}
          >
            {busy ? "检查中…" : "本地检查"}
          </Button>
        </>
      }
    >
      <div className="workflow-report">
        <strong>项目环境</strong>
        {data && (
          <div>
            {[
              ...data.engines.map((e) =>
                e.type === "unreal"
                  ? "Unreal Engine " + e.version
                  : e.type === "javascript"
                    ? "JavaScript"
                    : e.type === "cocos"
                      ? "Cocos Creator"
                      : e.type,
              ),
              ...data.platforms.map((p) =>
                p.type === "windows"
                  ? "Windows PC"
                  : p.needsBuild
                    ? "微信小游戏（待构建）"
                    : "微信小游戏",
              ),
            ].join(" · ") || "通用素材工作区"}
          </div>
        )}
        {data && (
          <div>
            {data.adapters.map((a) => (
              <details key={a.id}>
                <summary>
                  {a.id === "canvas"
                    ? t("bench.media")
                    : a.id === "unreal"
                      ? "Unreal Engine"
                      : a.id === "wechat"
                        ? t("wechat.title")
                        : "Blender"}{" "}
                  · {a.nodes.length}
                </summary>
                <small>{a.nodes.map((n) => n.title).join(" · ")}</small>
              </details>
            ))}
          </div>
        )}
        {data?.canAddWechat &&
          (adding ? (
            <div>
              <p>{t("bench.separate")}</p>
              <Button disabled={busy} onClick={() => setAdding(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void addTarget()}
              >
                {t("bench.confirm")}
              </Button>
            </div>
          ) : (
            <Button disabled={busy} onClick={() => setAdding(true)}>
              {t("bench.add")}
            </Button>
          ))}
        <small>
          本地检查只读取工程配置、检测工具并校验微信包，不会打开编辑器或上传。
        </small>
        {message && <p role="status">{message}</p>}
        <strong>最近运行</strong>
        {!runs.length && <small>{data ? "暂无运行记录" : "读取中…"}</small>}
        {runs.map((run) => (
          <details key={run.id}>
            <summary>
              {flows[run.kind] ?? names.get(run.kind) ?? run.kind} ·{" "}
              {states[run.status]} · {new Date(run.created).toLocaleString()}
            </summary>
            {data?.history
              .filter((r) => r.id.startsWith(run.id + "/"))
              .reverse()
              .map((r) => (
                <div key={r.id}>
                  {names.get(r.kind) ?? r.kind}{" "}
                  <small>{states[r.status]}</small>
                </div>
              ))}
          </details>
        ))}
      </div>
    </Dialog>
  );
}
