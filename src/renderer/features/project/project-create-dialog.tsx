import type {BlueprintTemplate} from "@/shared/contracts/unreal.js";
import { useUnrealOptions } from "@/renderer/features/engines/unreal/unreal.js";
import {CreationPicker} from "./creation-picker.js";
import { creationIds, defaultCreation, creationKind } from "@/shared/config/index.js";
import { useEffect, useRef, useState } from "react";
import { createConversation, createProject, getHomeComposerCapabilities, getProjectFolderType, getProjectLocation, listProjects, setProjectPlugin } from "@/renderer/api/api.js";
import { saveBeforeLeaving } from "@/renderer/app/app-navigation.js";
import { uploadAttachments, type ComposerAttachment } from "@/renderer/features/chat/composer-attachments.js";
import { activePluginMentions } from "@/renderer/features/chat/composer-mentions.js";
import { Folder, Spinner } from "@/renderer/icons.js";
import { saveHomePrompt } from "@/renderer/features/chat/prompt-history.js";
import { defaultProjectName, isAppProjectType } from "./project-types.js";
import { CORE_CREATION_TYPES, newProjectKind, projectCreationType, projectTypeOptions, usePluginProjectTypes } from "./project-type-choices.js";
import { Button, Dialog, Field, Input, Select, Textarea } from "@/renderer/ui/index.js";
import type {
  ConversationCapabilities,
  PluginMention,
  ProjectState,
  PromptAttachment,
  PromptMode,
} from "@/shared/contracts/contracts.js";
import { appWidePluginSuits, projectTypeForCreation } from "@/shared/project/project-runtime.js";
import { t } from "@/renderer/i18n.js";
import "./project-create-dialog.css";

/** 何家快箱手递：成为项目首条信息。 */
export interface FirstMessage {
  prompt: string;
  mentions: PluginMention[];
  attachments: ComposerAttachment[];
  mode: PromptMode;
  /** Home上选择的类型：应用之一，或插件的 `publisher/name:type`。 */
  type?: string;
  /** 插上紧急提示，即时提示被取消，此人对家庭的同意。 */
  turnOn?: ConversationCapabilities["plugins"];
}

/** 首条消息，在新项目的第一次对话中发出。 */
export interface ProjectStart {
  conversationId: string;
  prompt: string;
  mentions: PluginMention[];
  mode: PromptMode;
  attachments: PromptAttachment[];
}

type Plugin = ConversationCapabilities["plugins"][number];

/**
 * 询问已有目录（只使用桌面应用）。它会作为已经使用它的项目，或者作为新项目的路径返回； undefined 如果取消。
 */
export async function pickProjectFolder(): Promise<{ owner: ProjectState } | { path: string } | undefined> {
  const selectDirectory = window.ohMyGameDesktop?.selectProjectDirectory;
  if (!selectDirectory) throw new Error(t("createDialog.restartForFolders"));
  const selected = await selectDirectory();
  return selected ? projectFolder(selected) : undefined;
}

/** 目录作为已经使用它的项目，或作为新项目的路径。 */
export async function projectFolder(folder: string): Promise<{ owner: ProjectState } | { path: string }> {
  const owner = (await listProjects()).find((project) => project.workspacePath === folder);
  return owner ? { owner } : { path: folder };
}

/**
 * 每个新项目都有一个对话框：从 Home 的提示（以提示为第一个消息） 开始空白，导入目录和 Project 页面。它只询问目录需要什么；智能体询问项目中的其余部分。
 */
export function ProjectCreateDialog({
  configuredTypes = true,
  initialType, initialTemplate, parentDirectory,
  initialWorkspacePath,
  firstMessage,
  direct = false,
  onClose,
  onCreated,
  onOpenProject,
}: {
  configuredTypes?: boolean;
  initialType?: string;
  initialTemplate?:BlueprintTemplate;
  parentDirectory?:string;
  initialWorkspacePath?: string;
  firstMessage?: FirstMessage;
  /**
   * 尽快创建项目，无需填入。对话框只显示需要什么：类型插件请求访问，插件无法加载，或创建时失败或取消。
   */
  direct?: boolean;
  onClose: () => void;
  onCreated: (project: ProjectState, start?: ProjectStart) => void;
  onOpenProject?: (projectId: string) => void;
}) {
  const [prompt, setPrompt] = useState(firstMessage?.prompt ?? "");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  // 类型来自插件，所以创建等待它们。
  const [pluginsPhase, setPluginsPhase] = useState<"loading" | "ready" | "error">("loading");
  const [pluginsRetry, setPluginsRetry] = useState(0);
  const mentions = activePluginMentions(prompt, firstMessage?.mentions ?? []);
  const referenced = plugins.filter((plugin) =>
    mentions.some((mention) => mention.name === plugin.name && mention.marketplaceId === plugin.marketplaceId),
  );
  // 类型每个被提及的插件都工作在，按每个项目制作的种类；一个没有 `appliesTo` 的匹配全部。
  const fits = (value: string) => referenced.every((plugin) => appWidePluginSuits(plugin.appliesTo, newProjectKind(value)));
  const types = CORE_CREATION_TYPES.filter(fits);
  const [workspacePath, setWorkspacePath] = useState(initialWorkspacePath);
  const installedPluginTypes = usePluginProjectTypes(!configuredTypes || !!workspacePath);
  // 如果类型加载失败，当上面提到的插件使用插件类型时，将显示它。
  const offersPluginTypes = referenced.every((plugin) => !plugin.appliesTo || plugin.appliesTo.some((name) => name === "general" || projectTypeForCreation(name).includes(":")));
  const pluginTypes = (installedPluginTypes.types ?? []).filter((option) => fits(option.id));
  const offered = (value: string | undefined): value is string =>
    Boolean(value) && (types.some((option) => option === value) || pluginTypes.some((option) => option.id === value));
  const [picked, setPicked] = useState<{ type: string; folder?: string | undefined }>();
  const [inspected, setInspected] = useState<{ folder: string; type?: string | undefined; error?: string }>();
  const [folderRetry, setFolderRetry] = useState(0);
  const folder = inspected?.folder === workspacePath ? inspected : undefined;
  const pickedHere = picked?.folder === workspacePath ? picked?.type : undefined;
  const folderError = !pickedHere && folder?.error;
  const chosenType = pickedHere ?? folder?.type ?? picked?.type;
  const selection = creationIds.find(id => id === (pickedHere ?? initialType)) ?? defaultCreation;
  const unreal = configuredTypes && !workspacePath && selection === "unreal-game";
  const ue = useUnrealOptions(unreal, name, creating,initialTemplate);
  const wechat = configuredTypes && !workspacePath && selection === "wechat-game";
  const preferred = configuredTypes ? creationKind(selection) : projectTypeForCreation(firstMessage?.type ?? initialType ?? "web-game");
  const wanted = configuredTypes ? folder?.type ?? preferred : chosenType ?? preferred;
  const unavailable = !isAppProjectType(wanted) && installedPluginTypes.types !== undefined
    && !installedPluginTypes.types.some((option) => option.id === wanted);
  // 替换一个插件添加的类型，然后是第一个符合的。
  const addedType = pluginTypes.find((option) => referenced.some((plugin) => option.plugin?.id === plugin.id))?.id;
  const type: string = configuredTypes ? folder?.type ?? (workspacePath ? "general" : preferred) : unavailable ? wanted : offered(chosenType) ? chosenType
    : offered(preferred) ? preferred
    : addedType ?? types[0] ?? pluginTypes[0]?.id ?? preferred;
  const projectKind = newProjectKind(type);
  // 已取消且在类型中工作的插件：创建项目会打开它们。现在的提示和类型决定了什么，而不是 Home 发送什么。
  const owner = pluginTypes.find((option) => option.id === type)?.plugin?.id;
  const turnOn = referenced.filter((plugin) => plugin.id !== owner && plugin.off && appWidePluginSuits(plugin.appliesTo, projectKind));
  // 主机的插件类型负载除了插件之外。
  const ready = (!unreal || !!ue.options) && pluginsPhase === "ready" && (!workspacePath || !!pickedHere || (!!folder && !folder.error))
    && (isAppProjectType(wanted) || installedPluginTypes.types !== undefined);
  // 项目没有选定目录的去处：设置 → General → 项目位置，否则 OhMyGame 属于自己的存储。
  const [defaultLocation, setDefaultLocation] = useState<{ location?: string; storage?: string }>({});
  useEffect(() => {
    let active = true;
    void getProjectLocation().then((value) => { if (active) setDefaultLocation(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  // 命名其类型目录从它开始；拒绝将其作为另一个类型创建。
  useEffect(() => {
    if (!workspacePath) return;
    let active = true;
    void getProjectFolderType(workspacePath).then(({ type: named }) => {
      if (active) setInspected({ folder: workspacePath, type: named && projectTypeForCreation(named) });
    }).catch((cause) => { if (active) setInspected({ folder: workspacePath, error: errorMessage(cause) }); });
    return () => { active = false; };
  }, [workspacePath, folderRetry]);
  const [selectingWorkspace, setSelectingWorkspace] = useState(false);
  const [existingProject, setExistingProject] = useState<ProjectState>();
  const [error, setError] = useState<string>();
  const created = useRef<{ key: string; project: ProjectState; conversationId?: string } | undefined>(undefined);
  // 类型在提供时或家庭要求插件类型时等待。
  const typesFailed = installedPluginTypes.failed && ((!configuredTypes && offersPluginTypes) || !isAppProjectType(wanted));
  const loadFailed = pluginsPhase === "error" || typesFailed || !!folderError;
  const [shown, setShown] = useState(!direct);

  useEffect(() => {
    let active = true;
    setPluginsPhase("loading");
    void getHomeComposerCapabilities().then((value) => {
      if (!active) return;
      setPlugins(value.plugins);
      setPluginsPhase("ready");
    }).catch(() => { if (active) setPluginsPhase("error"); });
    return () => { active = false; };
  }, [pluginsRetry]);

  function close(): void {
    if (!creating) onClose();
  }

  const started = useRef(false);
  // 创建时以其他方式离开页面不会将人拉回。
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (shown) return;
    // 要求的"家"类型可能已经消失；这个人选择了另一种而不是第一个。
    if (loadFailed || unavailable || (ready && type !== preferred)) setShown(true);
    else if (ready && !started.current) {
      started.current = true;
      void submit();
    }
  }, [shown, ready, loadFailed, type, unavailable]);

  // 状态更新为时已晚，无法在同一勾选中停止第二次点击。
  const submitting = useRef(false);
  async function submit(): Promise<void> {
    if (submitting.current || creating || !ready || unavailable) return;
    submitting.current = true;
    try { await create(); }
    finally { submitting.current = false; }
  }

  async function create(): Promise<void> {
    setCreating(true);
    setError(undefined);
    try {
      if (!offered(type)) throw new Error(t("createDialog.incompatiblePlugins"));
      const input = {
        ...(name.trim() ? { name: name.trim() } : {}),
        ...projectCreationType(type),
        ...(parentDirectory && (wechat || unreal) ? {parentDirectory} : {}),
        ...(workspacePath ? { workspacePath } : unreal ? { unreal: ue.options } : wechat ? { wechatGame: true } : {}),
      };
      await saveBeforeLeaving();
      if (!mounted.current) return;
      // 失败后重用项目，除非选择有改变。Name。
      const key = JSON.stringify(input);
      if (created.current?.key !== key) created.current = { key, project: await createProject(input) };
      const project = created.current.project;
      // 打开它们，和类型插件与项目，允许它们要求的。
      for (const plugin of turnOn) await setProjectPlugin(project.id, plugin.id, true);
      const text = prompt.trim();
      if (!firstMessage || (!text && !firstMessage.attachments.length)) {
        onCreated(project);
        return;
      }
      created.current.conversationId ??= (await createConversation(project.id)).id;
      const attachments = await uploadAttachments(project.id, crypto.randomUUID(), firstMessage.attachments);
      saveHomePrompt({ prompt: text, mentions });
      if (!mounted.current) return;
      onCreated(project, { conversationId: created.current.conversationId, prompt: unreal ? text + "\n\nUse Unreal Engine " + project.unreal?.version + " Blueprints. Read AGENTS.md and .gamestudio/project.json. Verify the active editor project before modifying it." : !wechat ? text : text + "\n\nRead .gamestudio/project.json. Build this as a native WeChat Mini Game in wechat-game/ using wx APIs. Keep game.js, game.json and project.config.json. Do not upload or publish.", mentions, mode: firstMessage.mode, attachments });
    } catch (cause) {
      setError(errorMessage(cause));
      setCreating(false);
      setShown(true);
    }
  }

  async function chooseWorkspace(): Promise<void> {
    setSelectingWorkspace(true);
    setError(undefined);
    setExistingProject(undefined);
    try {
      const picked = await pickProjectFolder();
      if (!picked) return;
      if ("owner" in picked) setExistingProject(picked.owner);
      else setWorkspacePath(picked.path);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSelectingWorkspace(false);
    }
  }

  if (!shown) return null;

  // 选择或设置的目录将显示为路径； OhMyGame 的自存名称，其路径在悬浮中。
  const locationPath = workspacePath ?? ((wechat || unreal) ? parentDirectory : undefined) ?? defaultLocation.location;
  const locationTitle = locationPath ?? defaultLocation.storage;
  return (
    <Dialog open onClose={close} title={unreal ? t("unreal.title") : !wechat ? t("createDialog.newProject") : t("wechat.title")} size="md"
      footer={<>
        <Button disabled={creating} onClick={close}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={creating || !ready || unavailable} icon={creating || (!unreal && !ready && !loadFailed) ? <Spinner size="sm" /> : undefined} onClick={() => void submit()}>
          {firstMessage ? t("createDialog.createAndStart") : t("common.create")}
        </Button>
      </>}>
      <form className="new-project-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {firstMessage ? (
          <Field label={t("createDialog.firstMessage")}>
            {(props) => <Textarea {...props} rows={3} value={prompt} disabled={creating}
              onChange={(event) => setPrompt(event.target.value)} />}
          </Field>
        ) : null}
        <Field label={t("common.name")}>
          {(props) => <Input {...props} value={name} maxLength={120} disabled={creating}
            placeholder={firstMessage ? t("createDialog.namedFromPrompt") : wechat ? t("wechat.title") : defaultProjectName(projectKind.type)}
            onChange={(event) => setName(event.target.value)} />}
        </Field>
        {configuredTypes && !workspacePath && <CreationPicker value={selection} disabled={creating} onChange={type=>setPicked({type})}/>}
        {ue.fields}
        {!configuredTypes && <Field label={t("createDialog.type")}>
          {(props) => <Select<string> id={props.id} label={t("createDialog.type")} value={type}
            onChange={(type) => setPicked({ type, folder: workspacePath })}
            options={projectTypeOptions(types, pluginTypes)} />}
        </Field>}
        {unavailable ? <p className="home-notice" role="alert">{t("newGame.unavailableType")}</p> : null}
        {/* 只需显示路径的目录需要说明其使用方式。 */}
        <Field label={t("creator.workspace")} hint={workspacePath ? t("createDialog.usesFolder") : locationPath ? t("createDialog.newFolder") : undefined}>
          {(props) => (
            // 一个框，带有目录及其按钮，与上面的字段一样高；只选择带有按钮的目录。
            <div className="new-project-location">
              <Folder size="sm" className="new-project-location-icon" aria-hidden="true" />
              <output {...props} className={`new-project-location-path${locationPath ? " is-path" : ""}`} title={locationTitle}>
                <bdi>{locationPath ?? t("settings.general.projectLocationDefault")}</bdi>
              </output>
              {!wechat && !unreal && <Button size="sm" disabled={creating || selectingWorkspace} onClick={() => void chooseWorkspace()}>
                {selectingWorkspace ? t("createDialog.opening") : workspacePath ? t("createDialog.chooseAnother") : t("creator.chooseFolder")}
              </Button>}
              {workspacePath ? <Button size="sm" variant="ghost" disabled={creating} onClick={() => setWorkspacePath(undefined)}>{t("common.clear")}</Button> : null}
            </div>
          )}
        </Field>
        {folderError ? (
          <p className="new-project-error" role="alert">
            {folderError}
            <Button size="sm" onClick={() => { setInspected(undefined); setFolderRetry((value) => value + 1); }}>{t("common.retry")}</Button>
          </p>
        ) : null}
        {existingProject ? (
          <p className="new-project-error" role="alert">
            {t("creator.folderInUse", { name: existingProject.name })}
            {onOpenProject ? <Button size="sm" onClick={() => onOpenProject(existingProject.id)}>{t("creator.openProject")}</Button> : null}
          </p>
        ) : null}
        {typesFailed ? (
          <p className="new-project-error" role="alert">
            {t("createDialog.pluginsFailed")}
            <Button size="sm" onClick={installedPluginTypes.retry}>{t("common.retry")}</Button>
          </p>
        ) : null}
        {pluginsPhase === "error" ? (
          <p className="new-project-error" role="alert">
            {t("createDialog.pluginsFailed")}
            <Button size="sm" onClick={() => setPluginsRetry((value) => value + 1)}>{t("common.retry")}</Button>
          </p>
        ) : null}
        {error ? <p className="new-project-error" role="alert">{error}</p> : null}
        {/* 在提交字段中输入；可见的按钮在页脚中。 */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
