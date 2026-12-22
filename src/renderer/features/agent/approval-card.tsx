import { useEffect, useRef, useState } from "react";
import type { ThreadItem } from "@/shared/contracts/contracts.js";
import type { ApprovalDecision } from "@/shared/agent/agent-runtimes.js";
import { Terminal } from "@/renderer/icons.js";
import { Button } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

interface ApprovalCardProps {
  request: Pick<Extract<ThreadItem, { type: "approvalRequest" }>, "requestId" | "request">;
  /** 编码智能体名，如 Claude 代码。 */
  agentName?: string;
  /** 有多少请求等待这一次。 */
  waiting: number;
  onDecide: (decision: ApprovalDecision) => Promise<boolean>;
}

/** 一个编码智能体在做一些自己许可规则要求的事情之前就问了。 */
export function ApprovalCard({
  request,
  agentName,
  waiting,
  onDecide,
}: ApprovalCardProps) {
  const [submitting, setSubmitting] = useState(false);
  // 第二次点击可以在禁用按钮渲染前到达；每个请求都会发出一个答案。
  const answering = useRef(false);
  useEffect(() => {
    answering.current = false;
    setSubmitting(false);
  }, [request.requestId]);
  const details = request.request;
  const agent = agentName ?? t("approval.theAgent");
  const library = details.libraryAdd;
  const title = details.pluginAccess
    ? t("pluginAccess.approveTitle", { label: details.pluginAccess.label })
    : library
      ? t("approval.libraryAddTitle", { name: library.name, source: library.source })
      : details.kind === "command"
      ? t("approval.commandTitle", { agent })
      : details.kind === "file"
        ? t("approval.fileTitle", { agent })
        : details.kind === "tool"
          ? t("approval.toolTitle", {
              agent,
              tool: details.title ?? details.tool,
            })
          : t("approval.otherTitle", { agent });
  async function decide(decision: ApprovalDecision) {
    if (answering.current) return;
    answering.current = true;
    setSubmitting(true);
    let answered = false;
    try {
      answered = await onDecide(decision);
    } catch {
      /* 父显示请求错误。 */
    }
    if (!answered) {
      answering.current = false;
      setSubmitting(false);
    }
  }
  return (
    <section
      className="questionnaire-card approval-card"
      aria-label={t("approval.label")}
    >
      <header>
        <Terminal size="sm" aria-hidden="true" />
        <strong>{title}</strong>
        {waiting > 0 ? (
          <small>{t("approval.waiting", { count: waiting })}</small>
        ) : null}
      </header>
      {details.command !== undefined ? (
        <pre className="approval-card-detail">
          <code>{details.command}</code>
        </pre>
      ) : null}
      {library ? <>
        <p className="approval-card-reason">{t("approval.libraryAddDetail", { source: library.source })}</p>
        {library.author || library.license ? (
          <p className="approval-card-reason">{[
            library.author ? t("approval.libraryAddAuthor", { author: library.author }) : undefined,
            library.license ? t("approval.libraryAddLicense", { license: library.license }) : undefined,
          ].filter(Boolean).join(" · ")}</p>
        ) : null}
        {library.url ? <p className="approval-card-path"><code>{library.url}</code></p> : null}
      </> : null}
      {/* 窗口的词本身，它显示的不是英文请求。 */}
      {details.input !== undefined && !library ? (
        <pre className="approval-card-detail"><code>{details.input}</code></pre>
      ) : null}
      {details.path ? (
        <p className="approval-card-path">
          <code>{details.path}</code>
        </p>
      ) : null}
      {details.reason && !library ? (
        <p className="approval-card-reason">{details.reason}</p>
      ) : null}
      {details.paths?.length ? (
        <ul className="approval-card-paths">
          {details.paths.map((entry, index) => (
            <li key={`${entry.path}:${index}`}>
              <span>
                {t(
                  entry.access === "read"
                    ? "approval.readAccess"
                    : "approval.writeAccess",
                )}
              </span>{" "}
              <code>{entry.path}</code>
            </li>
          ))}
        </ul>
      ) : null}
      {details.network ? <p>{t("approval.networkAccess")}</p> : null}
      {details.pluginAccess ? <p className="approval-card-reason">{t("pluginAccess.approveDetail", { plugin: details.pluginAccess.plugin })}</p> : null}
      {!details.pluginAccess && details.always?.rules.length ? (
        <p className="approval-card-reason">
          {t("approval.alwaysCovers", {
            rules: details.always.rules.join(", "),
          })}
        </p>
      ) : null}
      <footer>
        <Button
          size="sm"
          variant="primary"
          disabled={submitting}
          onClick={() => void decide(details.pluginAccess ? "allow-always" : "allow")}
        >
          {t(details.pluginAccess ? "pluginAccess.allowRemember" : "approval.allow")}
        </Button>
        {details.pluginAccess ? <Button size="sm" disabled={submitting} onClick={() => void decide("allow")}>{t("pluginAccess.allowOnce")}</Button> : details.always ? (
          <Button
            size="sm"
            disabled={submitting}
            onClick={() => void decide("allow-always")}
          >
            {t(
              details.always.scope === "saved"
                ? "approval.alwaysAllow"
                : "approval.allowSession",
            )}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="approval-card-deny"
          disabled={submitting}
          onClick={() => void decide("deny")}
        >
          {t("approval.deny")}
        </Button>
      </footer>
    </section>
  );
}

/** 谈话中有一行要求得到答复或放手。 */
export function approvalOutcomeLabel(
  item: Extract<ThreadItem, { type: "approvalRequest" }>,
): string {
  const subject =
    item.request.pluginAccess?.label ??
    item.request.libraryAdd?.name ??
    item.request.command ??
    item.request.path ??
    (item.request.paths?.length
      ? item.request.paths.map((entry) => entry.path).join(", ")
      : undefined) ??
    (item.request.network ? t("approval.networkAccess") : undefined) ??
    item.request.title ??
    item.request.tool;
  if (item.status === "completed" && item.decision === "allow")
    return t("approval.allowed", { subject });
  if (item.status === "completed" && item.decision === "allow-always")
    return t(
      item.request.always?.scope === "saved"
        ? "approval.allowedAlways"
        : "approval.allowedSession",
      { subject },
    );
  // OhMyGame 在智能体自己取代他们之前，一直保留着对话的赠款。
  if (item.status === "completed" && item.decision === "allow-session")
    return t("approval.allowedSession", { subject });
  if (item.status === "completed") return t("approval.denied", { subject });
  return t("approval.notAnswered", { subject });
}
