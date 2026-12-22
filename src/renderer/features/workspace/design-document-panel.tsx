import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import type { CanvasDocumentsState } from "@/renderer/hooks/use-canvas-documents.js";
import { CanvasMarkdown } from "@/renderer/features/canvas/canvas-document-node.js";
import { CanvasNotice } from "@/renderer/features/canvas/canvas-notice.js";
import { useDesktopSave } from "@/renderer/features/desktop/desktop-close-guard.js";
import { Download, FileText, MessageCircle, MoreHorizontal, Plus, Star } from "@/renderer/icons.js";
import { Button, DropdownMenu, Empty, IconButton, Loading, SegmentedControl, scrollMotion } from "@/renderer/ui/index.js";
import { GameIcon } from "@/renderer/components/game-icon.js";
import { PanelTool, PanelTools, PanelToolsMenu } from "./panel-tools.js";
import { t } from "@/renderer/i18n.js";
import "./design-document-panel.css";

type View = "read" | "edit" | "split";
type Document = NonNullable<CanvasDocumentsState["workspace"]>["documents"][number];
interface Heading { level: 2 | 3; text: string; element: HTMLElement }
/** 聊天按钮的加法在选择旁的高度。 */
const PICK_ROOM = 40;

/**
 * 设计：项目的游戏设计文件，智能体读取的 Markdown 读取为游戏的设计。它读取的像一个文件，旁边有它的大纲，编辑为 Markdown，或者两边并排。它会进入下一个消息全集（参考聊天） 或者从中选择的文本（添加聊天）。
 */
export function DesignDocumentPanel({ project, documents, toolbarTarget, referenced, onReference, onQuote, onAskAgent }: {
  project: Pick<ProjectState, "id">;
  /** 与画布共享，显示与节点相同的文档。 */
  documents: CanvasDocumentsState;
  /** 面板工具栏，文档拾取器和查看控件的所在。 */
  toolbarTarget: HTMLElement | null;
  /** 文档的路径，如果有下一条消息引用的话。 */
  referenced?: string;
  onReference: (document: Document | undefined) => void;
  onQuote: (text: string) => void;
  onAskAgent?: (text: string) => void;
}) {
  const { workspace } = documents;
  const storageKey = `design-document:${project.id}`;
  const [activeId, setActiveId] = useState<string | undefined>(() => { try { return localStorage.getItem(storageKey) ?? undefined; } catch { return undefined; } });
  const [view, setView] = useState<View>("read");
  const [pick, setPick] = useState<{ text: string; x: number; y: number; below: boolean }>();
  const [outline, setOutline] = useState<Heading[]>([]);
  const [current, setCurrent] = useState<HTMLElement>();
  const [actionError, setActionError] = useState<string>();
  const page = useRef<HTMLDivElement>(null);
  useDesktopSave(documents.flush);
  const docs = workspace?.documents ?? [];
  const doc = docs.find((item) => item.id === activeId) ?? docs.find((item) => item.main) ?? docs[0];
  const choose = (id: string) => {
    setActiveId(id);
    setPick(undefined);
    try { localStorage.setItem(storageKey, id); } catch { /* 采者仍行无储。 */ }
  };
  // 大纲是已提供文档的章节；其标题是拾取者部分。
  useLayoutEffect(() => {
    const headings = [...page.current?.querySelectorAll<HTMLElement>(".markdown-content h2, .markdown-content h3") ?? []];
    setOutline(headings.map((element) => ({ level: element.tagName === "H2" ? 2 : 3, text: element.textContent ?? "", element })));
  }, [doc?.id, doc?.markdown, view]);
  // 所读部分：页顶上方的最后一个标题。
  const follow = () => {
    const top = page.current?.getBoundingClientRect().top ?? 0;
    setCurrent(outline.filter((item) => item.element.getBoundingClientRect().top - top <= 24).at(-1)?.element);
  };
  useEffect(follow, [outline]);
  // 文档中选择的文本会让自己进行聊天。
  const onPick = (event: MouseEvent) => {
    const selection = getSelection();
    const text = selection?.toString().trim();
    if (!text || !selection?.rangeCount || !page.current) { setPick(undefined); return; }
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    const frame = page.current.getBoundingClientRect();
    // 优于选择，或低于选择，当它离开页面时；总是在视野中。
    const below = rect.top - frame.top < PICK_ROOM;
    const y = Math.min(Math.max(below ? rect.bottom - frame.top : rect.top - frame.top, below ? 0 : PICK_ROOM), frame.height - (below ? PICK_ROOM : 0));
    const x = Math.min(Math.max(rect.left - frame.left + rect.width / 2, PICK_ROOM * 2), frame.width - PICK_ROOM * 2);
    setPick({ text, x, y: y + page.current.scrollTop, below });
    event.stopPropagation();
  };
  const download = (item: Document) => {
    const url = URL.createObjectURL(new Blob([item.markdown], { type: "text/markdown" })), link = window.document.createElement("a");
    link.href = url; link.download = `${item.title || "document"}.md`; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const run = (operation: () => Promise<unknown>) => {
    setActionError(undefined);
    void operation().catch((cause) => setActionError(cause instanceof Error ? cause.message : String(cause)));
  };
  const create = () => run(async () => { choose(await documents.create()); });
  const askAgent = () => onAskAgent?.("Write a game design document for this project and make it the main design document.");
  const path = doc ? `canvas/documents/${doc.id}.md` : undefined;

  const views: { value: View; label: string }[] = [{ value: "read", label: t("designDoc.read") }, { value: "edit", label: t("designDoc.edit") }, { value: "split", label: t("designDoc.split") }];
  const toolbar = doc ? <>
    <DropdownMenu placement="bottom-start" trigger={(props) => (
      <IconButton {...props} size="sm" className="design-doc-picker" label={t("designDoc.switchDocument", { title: doc.title || t("canvasDocs.untitled") })}>
        <FileText size="sm" />
      </IconButton>
    )} items={[
      { heading: t("designDoc.documents") },
      ...docs.map((item) => ({
        label: item.title || t("canvasDocs.untitled"),
        description: item.main ? t("canvasDoc.main") : undefined,
        checked: item.id === doc.id,
        onSelect: () => choose(item.id),
      })),
      "separator" as const,
      { label: t("designDoc.newDocument"), icon: <Plus size="sm" />, onSelect: create },
    ]} />
    <PanelTool id="view" menu={[{ heading: t("canvasDoc.view") }, ...views.map((option) => ({
      label: option.label, radio: true, checked: option.value === view, onSelect: () => setView(option.value),
    }))]}>
      <SegmentedControl<View> size="sm" label={t("canvasDoc.view")} value={view} onChange={setView} options={views} />
    </PanelTool>
    <PanelToolsMenu placement="bottom-end" trigger={(props) => <IconButton {...props} size="sm" label={t("canvasDoc.options")}><MoreHorizontal size="sm" /></IconButton>} items={[
      { label: t("designDoc.reference"), icon: <MessageCircle size="sm" />, checked: referenced === path,
        onSelect: () => onReference(referenced === path ? undefined : doc) },
      { label: doc.main ? t("canvasDoc.main") : t("canvasDoc.setMain"), icon: <Star size="sm" />, disabled: doc.main, onSelect: () => run(() => documents.setMain(doc.id)) },
      { label: t("canvasDoc.download"), icon: <Download size="sm" />, onSelect: () => download(doc) },
    ]} />
  </> : null;

  const notices = <>
    {actionError ? <CanvasNotice className="design-notice" message={t("canvas.actionFailed")} detail={actionError} onDismiss={() => setActionError(undefined)} /> : null}
    {workspace?.documentIssues?.map((issue) => (
      <CanvasNotice key={issue.id} className="design-notice" tone="warning" dismissible={false} detail={issue.message}
        message={`${issue.title}: ${t(docs.some((item) => item.id === issue.id) ? "canvasDoc.unavailableDraftKept" : "canvasDoc.unavailableRestore", { source: issue.source })}`}
        actionLabel={t("canvas.reloadWorkspace")} onAction={() => documents.refresh()} />
    ))}
    {documents.error && !documents.conflict ? <CanvasNotice className="design-notice" tone="error" dismissible={false} message={t("canvas.documentsSaveFailed")} detail={documents.error} actionLabel={t("canvas.retrySave")} onAction={() => documents.flush()} /> : null}
    {documents.conflict ? <CanvasNotice className="design-notice" tone="warning" dismissible={false} message={t("canvas.documentConflict", { title: documents.conflict.local.title })}>
      <button type="button" onClick={() => documents.resolve("remote")}>{t("canvas.useDisk")}</button>
      <button type="button" onClick={() => documents.resolve("local")}>{t("canvas.keepMine")}</button>
    </CanvasNotice> : null}
  </>;

  let body;
  if (!workspace) {
    body = documents.loadError
      ? <CanvasNotice className="design-notice" tone="error" message={t("canvas.loadFailed")} detail={documents.loadError} actionLabel={t("canvas.reloadWorkspace")} onAction={() => documents.refresh()} />
      : <Loading label={t("designDoc.loading")} />;
  } else if (!doc && workspace.documentIssues?.length) {
    body = null;
  } else if (!doc) {
    body = <Empty fill art={<GameIcon name="book" tone="neutral" size={40} />} title={t("designDoc.empty")} description={t("designDoc.emptyDetail")} action={<>
      {onAskAgent ? <Button variant="primary" onClick={askAgent}>{t("designDoc.askAgent")}</Button> : null}
      <Button onClick={create}>{t("designDoc.newDocument")}</Button>
    </>} />;
  } else {
    const reading = (
      <div ref={page} className="design-doc-page" hidden={view === "edit"} onMouseUp={onPick} onScroll={follow}>
        <div className="design-doc-text"><CanvasMarkdown projectId={project.id} document={doc} /></div>
        {pick ? (
          <button type="button" className={`design-doc-pick${pick.below ? " is-below" : ""}`} style={{ left: pick.x, top: pick.y }}
            onMouseUp={(event) => event.stopPropagation()}
            onClick={() => { onQuote(pick.text); setPick(undefined); getSelection()?.removeAllRanges(); }}>
            <MessageCircle size="sm" />{t("designDoc.addToChat")}
          </button>
        ) : null}
      </div>
    );
    const source = (
      <textarea className="design-doc-source" aria-label={t("canvasDoc.markdown")} spellCheck={false} value={doc.markdown}
        onChange={(event) => documents.update(doc.id, { markdown: event.target.value })} />
    );
    body = <div className={`design-doc is-${view}`}>
      {view === "read" && outline.length ? (
        <nav className="design-doc-outline" aria-label={t("designDoc.outline")}>
          {outline.map((item, index) => (
            <button key={index} type="button" title={item.text} aria-current={item.element === current ? "location" : undefined}
              className={`design-doc-outline-item is-h${item.level}${item.element === current ? " is-current" : ""}`}
              onClick={() => item.element.scrollIntoView({ block: "start", behavior: scrollMotion() })}>
              {item.text}
            </button>
          ))}
        </nav>
      ) : null}
      {view !== "read" ? source : null}
      {reading}
    </div>;
  }

  return <section className="design-doc-panel" aria-label={t("designDoc.label")}>
    {toolbarTarget && toolbar ? createPortal(<PanelTools from={toolbarTarget}>{toolbar}</PanelTools>, toolbarTarget) : null}
    {notices}
    {body}
  </section>;
}
