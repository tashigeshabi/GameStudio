import { useState, useRef, type ReactNode } from "react";
import type { CreationId } from "@/shared/config/index.js";
import type { BlueprintTemplate } from "@/shared/contracts/unreal.js";
import type { EnvironmentConfig } from "@/shared/config/environments.js";
import { recipes, choices, isGame } from "@/shared/project/creation.js";
import {
  engineIds,
  engineLabel,
  targetLabel,
} from "@/renderer/features/project/creation-picker.js";
import {
  Box,
  Code,
  Cloud,
  Monitor,
  MessageCircle,
  Gamepad2,
  Folder,
  FolderOpen,
  FilePlus,
  User,
  Server,
  Search,
  ChevronUp,
  ChevronDown,
} from "@/renderer/icons.js";
import { OptionRow } from "@/renderer/ui/option-row.js";
import { Popover } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

export interface RecentProps {
  environment: string | undefined;
  setEnvironment: (id: string) => void;
  projects: { id: string; name: string; workspacePath: string }[];
  onOpen: (id: string) => void;
}
type Menu = "environment" | "directory" | "engine" | "target";
interface Props extends RecentProps {
  openImport: () => void;
  busy: boolean;
  type: CreationId;
  setType: (id: CreationId) => void;
  selected: string;
  setTemplate: (v: BlueprintTemplate) => void;
  environments: EnvironmentConfig[];
  currentEnvironment?: EnvironmentConfig;
  setEnvironment: (id: string) => void;
}
const icons = new Map<string, typeof Box>([
  ["monitor", Monitor],
  ["cloud", Cloud],
  ["javascript", Code],
  ["unreal", Box],
  ["wechat", MessageCircle],
  ["windows", Monitor],
  ["third-person", User],
  ["blank", FilePlus],
]);
function glyph(key: string | undefined, fallback: typeof Box) {
  const Icon = icons.get(key ?? "") ?? fallback;
  return <Icon size="sm" />;
}
const label = (env: EnvironmentConfig) =>
  t(env.labelKey, { defaultValue: env.id });
const engineIcon = (id: CreationId) =>
  glyph(isGame(id) ? recipes[id].engine : id, Box);
const platformIcon = (id: CreationId) =>
  glyph(isGame(id) ? recipes[id].target : id, Gamepad2);

function Picker({
  id,
  menu,
  setMenu,
  title,
  icon,
  value,
  disabled,
  children,
}: {
  id: Menu;
  menu?: Menu;
  setMenu: (menu?: Menu) => void;
  title: string;
  icon: ReactNode;
  value: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const open = menu === id;
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-haspopup="dialog"
        aria-label={title}
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setMenu(open ? undefined : id)}
      >
        {icon}
        <bdi>{value}</bdi>
        {open ? <ChevronUp size="sm" /> : <ChevronDown size="sm" />}
      </button>
      <Popover
        fitSide
        label={title}
        open={open}
        anchor={anchor}
        placement={
          id === "target" || id === "engine" ? "bottom-end" : "bottom-start"
        }
        className={"agent-options agent-options-" + id}
        onClose={() => {
          if (open) setMenu();
        }}
      >
        {children}
      </Popover>
    </>
  );
}

function ProjectList({
  projects,
  onOpen,
  openDirectory,
}: Pick<RecentProps, "projects" | "onOpen"> & {
  openDirectory: () => void;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = projects.filter(
    (project) =>
      project.name.toLowerCase().includes(term) ||
      project.workspacePath.toLowerCase().includes(term),
  );
  return (
    <>
      <div className="project-search">
        <Search size="sm" />
        <input
          autoFocus
          type="search"
          aria-label={t("agentHome.searchProjects")}
          placeholder={t("agentHome.searchProjects")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              if (matches.length === 1) onOpen(matches[0]!.id);
            }
          }}
        />
      </div>
      <div className="project-results" key={term}>
        {matches.length ? (
          matches.map((project) => (
            <button
              type="button"
              key={project.id}
              className="project-result"
              title={project.workspacePath}
              onClick={() => onOpen(project.id)}
            >
              <Folder size="sm" />
              <bdi>{project.name}</bdi>
            </button>
          ))
        ) : (
          <p role="status">
            {t(term ? "agentHome.noMatches" : "agentHome.noProjects")}
          </p>
        )}
      </div>
      <div className="project-footer">
        <OptionRow
          icon={<FolderOpen size="sm" />}
          label={t("agentHome.openDirectory")}
          disabled={!window.ohMyGameDesktop?.selectProjectDirectory}
          onSelect={openDirectory}
        />
      </div>
    </>
  );
}

export function HomePickers(p: Props) {
  const [menu, setMenu] = useState<Menu>();
  const { busy, type, currentEnvironment: env } = p;
  const common = { menu, setMenu, disabled: busy };
  const close = () => setMenu(undefined);
  const local = env?.id === "local";
  return (
    <>
      <div className="agent-environment">
        <div>
          <Picker
            {...common}
            id="environment"
            title={t("agentHome.environment")}
            disabled={busy || !env}
            icon={glyph(env?.icon, Server)}
            value={env ? label(env) : t("agentHome.noEnvironment")}
          >
            {p.environments.map((e) => (
              <OptionRow
                key={e.id}
                icon={glyph(e.icon, Server)}
                label={label(e)}

                selected={env?.id === e.id}
                onSelect={() => {
                  p.setEnvironment(e.id);
                  close();
                }}
              />
            ))}
          </Picker>
          {local && (
            <Picker
              {...common}
              id="directory"
              title={t("agentHome.workspace")}
              icon={<Folder size="sm" />}
              value={t("agentHome.selectProject")}
            >
              <ProjectList
                projects={p.projects}
                onOpen={(id) => {
                  close();
                  p.onOpen(id);
                }}
                openDirectory={() => {
                  close();
                  p.openImport();
                }}
              />
            </Picker>
          )}
          {!local && env && (
            <bdi title={t("agentHome.remoteDisconnected")}>
              {t("agentHome.remoteDisconnected")}
            </bdi>
          )}
        </div>
        <div>
          <Picker
            {...common}
            id="engine"
            title={t("creation.engine")}
            icon={engineIcon(type)}
            value={engineLabel(type)}
          >
            {engineIds.map((id) => (
              <OptionRow
                key={id}
                icon={engineIcon(id)}
                label={engineLabel(id)}
                selected={id === type}

                onSelect={() => {
                  p.setType(id);
                  if (id !== "unreal-game") close();
                }}
              />
            ))}
            {isGame(type) && (
              <>
                <small>{t("creation.template")}</small>
                {recipes[type].templates.map((v) => (
                  <OptionRow
                    key={v}
                    icon={glyph(v, FilePlus)}
                    selected={v === p.selected}
                    label={
                      v === "blank" ? t("creation.blank") : t("unreal.third")
                    }
                    onSelect={() => {
                      if (type === "unreal-game") p.setTemplate(v);
                      close();
                    }}
                  />
                ))}
              </>
            )}
          </Picker>
          {isGame(type) && (
            <Picker
              {...common}
              id="target"
              title={t("creation.platform")}
              icon={platformIcon(type)}
              value={targetLabel(type)}
            >
              {choices(recipes[type].engine).map((id) => (
                <OptionRow
                  key={id}
                  icon={platformIcon(id)}
                  label={targetLabel(id)}
                  selected={id === type}

                  onSelect={() => {
                    p.setType(id);
                    close();
                  }}
                />
              ))}
            </Picker>
          )}
        </div>
      </div>
    </>
  );
}
