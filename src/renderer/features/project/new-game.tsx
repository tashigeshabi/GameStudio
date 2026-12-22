import {CreationPicker,engineLabel} from "./creation-picker.js";
import type {BlueprintTemplate} from "@/shared/contracts/unreal.js";
import { creationIds, creationInput, creationKind, defaultCreation, type CreationId } from "@/shared/config/index.js";
import { creationDescription } from "./project-types.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  PluginMention,
  ProjectState,
  PromptAttachment,
  PromptImage,
  PromptMode,
} from "@/shared/contracts/contracts.js";
import { FilePlus, FolderOpen } from "@/renderer/icons.js";
import {
  pickProjectFolder,
  ProjectCreateDialog,
  type FirstMessage,
} from "./project-create-dialog.js";
import { ProjectPromptCreator } from "./project-prompt-creator.js";
import { createProject } from "@/renderer/api/api.js";
import { createdProjectView, settingsHash } from "@/renderer/app/routes.js";
import { Button, Dialog } from "@/renderer/ui/index.js";
import { leave, saveBeforeLeaving } from "@/renderer/app/app-navigation.js";
import { t } from "@/renderer/i18n.js";
import "./new-game.css";

// 首页类型卡片、直接描述、⌘N、命令菜单和项目栏的加号都会打开同一个对话框。
// 对话框与首页共用一份草稿，切换类型或关闭对话框时，
// 已输入的内容会保留。

const OPEN_EVENT = "ohmygame:new-game";

interface HomeSubmission {
  firstMessage:FirstMessage;
  clearDraft:()=>void;
  finish:()=>void;
}
export interface NewGameRequest {
  submission?: HomeSubmission;
  parentDirectory?:string;
  /** 初始类型，可以是内置类型或插件提供的 `publisher/name:type`。 */
  type?: string;
  template?: BlueprintTemplate;
  /** 触发对话框的卡片，用于确定展开动画的起点。 */
  from?: Element | null;
  /** 跳过需求输入，直接创建空白项目、打开目录或导入目录。 */
  start?: "blank" | "import";
}

/** 在应用的任意页面打开新建游戏对话框。 */
export function openNewGame(request: NewGameRequest = {}): void {
  const from = request.from?.getBoundingClientRect();
  window.dispatchEvent(
    new CustomEvent<OpenDetail>(OPEN_EVENT, {
      detail: { ...request,from },
    }),
  );
}

interface OpenDetail extends Omit<NewGameRequest,"from"> {
  type?: string;
  template?: BlueprintTemplate;
  from?: DOMRect;
  start?: "blank" | "import";
}

/** 用户描述游戏需求后，传给项目对话框的初始内容。 */
interface CreateRequest {
  parentDirectory?:string;
  finish?:()=>void;
  firstMessage?: FirstMessage;
  clearDraft?: () => void;
  workspacePath?: string;
  type?: string;
  template?: BlueprintTemplate;
}

export function NewGameHost({
  onCreate,
  onOpen,
}: {
  onCreate: (
    project: ProjectState,
    conversationId: string,
    prompt: string,
    mentions: PluginMention[],
    images: PromptImage[],
    mode: PromptMode,
    attachments?: PromptAttachment[],
  ) => void;
  onOpen: (projectId: string, view?: "design") => void;
}) {
  const [open, setOpen] = useState<{ type: CreationId; template?:BlueprintTemplate; from?: DOMRect }>();
  const [creating, setCreating] = useState<CreateRequest>();
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [error, setError] = useState<string>();
  const blankInFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const onOpenRequest = (event: Event) => {
      const detail = (event as CustomEvent<OpenDetail>).detail ?? {};
      setError(undefined);
      const type = creationIds.find(id => id === detail.type) ?? defaultCreation;
      if (detail.submission || detail.start === "blank") setCreating({ type,template:detail.template,parentDirectory:detail.parentDirectory,...detail.submission });
      else if (detail.start === "import") void importFolder();
      else
        setOpen({ type,template:detail.template, from: detail.from });
    };
    // 跳转到其他页面（例如从模型选择器进入设置）时关闭对话框并保留草稿。
    const onNavigate = () => setOpen(undefined);
    window.addEventListener(OPEN_EVENT, onOpenRequest);
    window.addEventListener("hashchange", onNavigate);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpenRequest);
      window.removeEventListener("hashchange", onNavigate);
    };
  }, []);

  function openExisting(projectId: string): void {
    setCreating(undefined);
    setOpen(undefined);
    leave(() => onOpen(projectId));
  }

  // 若所选目录已有项目则打开该项目，否则将其作为新项目的工作区。
  async function importFolder(): Promise<void> {
    setError(undefined);
    try {
      const picked = await pickProjectFolder();
      if (!picked) return;
      if ("owner" in picked) openExisting(picked.owner.id);
      else {
        setOpen(undefined);
        setCreating({ workspacePath: picked.path });
      }
    } catch (cause) {
      setOpen((current) => current ?? { type: defaultCreation });
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  // NewGameDialog 已验证所选类型，直接按默认配置创建，出错时在当前对话框中显示错误。
  async function createBlank(id: CreationId): Promise<void> {
    if (blankInFlight.current || creating?.firstMessage) return;
    blankInFlight.current = true;
    setError(undefined);
    setCreatingBlank(true);
    try {
      await saveBeforeLeaving();
      if (!mounted.current) return;
      const project = await createProject(creationInput(id));
      if (!mounted.current) return;
      setOpen(undefined);
      onOpen(project.id, createdProjectView(project.type));
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      blankInFlight.current = false;
      if (mounted.current) setCreatingBlank(false);
    }
  }

  const busy = !!creating?.firstMessage || creatingBlank;

  return (
    <>
      {open && creating?.type !== "unreal-game" ? (
        <NewGameDialog
          type={open.type}
          template={open.template??"third-person"}
          setTemplate={template=>setOpen({...open,template})}
          onType={type => setOpen({ ...open, type,template:"third-person" })}
          from={open.from}
          sending={busy}
          error={error}
          onClose={() => { if (!busy) setOpen(undefined); }}
          onSubmit={(firstMessage, clearDraft) =>
            setCreating({ type: open.type,template:open.template, firstMessage, clearDraft })
          }
          onBlank={() => open.type === "unreal-game" ? setCreating({ type: open.type,template:open.template }) : void createBlank(open.type)}
          onImport={() => void importFolder()}
        />
      ) : null}
      {/* 项目对话框仅显示启动所需的选项。 */}
      {creating ? (
        <ProjectCreateDialog
          firstMessage={creating.firstMessage}
          direct={!!creating.firstMessage && creating.type !== "unreal-game"}
          initialType={creating.type}
          initialTemplate={creating.template}
          parentDirectory={creating.parentDirectory}
          initialWorkspacePath={creating.workspacePath}
          onClose={() => {creating.finish?.(); setCreating(undefined)}}
          onOpenProject={openExisting}
          onCreated={(project, start) => {
            creating.finish?.();
            setCreating(undefined);
            setOpen(undefined);
            if (start) {
              creating.clearDraft?.();
              onCreate(
                project,
                start.conversationId,
                start.prompt,
                start.mentions,
                [],
                start.mode,
                start.attachments,
              );
            } else onOpen(project.id, createdProjectView(project.type));
          }}
        />
      ) : null}
    </>
  );
}

function NewGameDialog({
  template,setTemplate,
  type,
  onType,
  from,
  sending,
  error,
  onClose,
  onSubmit,
  onBlank,
  onImport,
}: {
  template:BlueprintTemplate;setTemplate:(v:BlueprintTemplate)=>void;
  type: CreationId;
  onType: (id: CreationId) => void;
  from?: DOMRect;
  sending: boolean;
  error?: string;
  onClose: () => void;
  onSubmit: (message: FirstMessage, clearDraft: () => void) => void;
  onBlank: (type: string) => void;
  onImport: () => void;
}) {
  const canImport = !!window.ohMyGameDesktop?.selectProjectDirectory;

  useGrowFrom(from);
  return (
    <Dialog
      open
      size="lg"
      className="new-game-dialog"
      onClose={onClose}
      title={engineLabel(type)}
      description={creationDescription(type)}
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            icon={<FilePlus size="sm" />}
            disabled={sending}
            onClick={() => onBlank(type)}
          >
            {type === "wechat-game" ? t("wechat.start") : type === "unreal-game" ? t("unreal.setup") : t("home.startBlank")}
          </Button>
          {canImport ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<FolderOpen size="sm" />}
              disabled={sending}
              onClick={onImport}
            >
              {t("home.importFolder")}
            </Button>
          ) : null}
        </>
      }
    >
      <CreationPicker value={type} onChange={onType} disabled={sending} template={template} setTemplate={setTemplate}/>
      <ProjectPromptCreator
        draftKey="home"
        typePending={false}
        type={creationKind(type)}
        autoFocus
        placeholder={type === "wechat-game" ? t("wechat.placeholder") : t("home.placeholder")}
        disabled={sending}
        onConnectModel={() => {
          onClose();
          window.location.hash = settingsHash("providers");
        }}
        onSubmit={onSubmit}
      />
      {error ? (
        <p className="home-notice" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

/** 对话框从所选卡片处展开。启用减少动态效果时只淡入。 */
function useGrowFrom(from?: DOMRect): void {
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>(".new-game-dialog");
    if (!panel || !from || typeof panel.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const to = panel.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    panel.animate(
      [
        {
          transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`,
          opacity: 0.4,
        },
        { transform: "none", opacity: 1 },
      ],
      { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, []);
}
