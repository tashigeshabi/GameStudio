import { useState, useRef, useEffect } from "react";
import {
  appName,
  defaultCreation,
  creationKind,
  type CreationId,
} from "@/shared/config/index.js";
import { choices, recipes, isGame } from "@/shared/project/creation.js";
import type { BlueprintTemplate } from "@/shared/contracts/unreal.js";
import { BrandLogo } from "@/renderer/components/brand-logo.js";
import {
  Box,
  Monitor,
  Folder,
  FolderOpen,
  ChevronDown,
  Check,
  FilePlus,
  Lightbulb,
  Image,
  Gamepad2,
  Layers3,
  X,
} from "@/renderer/icons.js";
import { getProjectLocation } from "@/renderer/api/api.js";
import { settingsHash } from "@/renderer/app/routes.js";
import {
  engineIds,
  engineLabel,
  targetLabel,
} from "@/renderer/features/project/creation-picker.js";
import { openNewGame } from "@/renderer/features/project/new-game.js";
import { ProjectPromptCreator } from "@/renderer/features/project/project-prompt-creator.js";
import { Popover, Button } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./agent-start.css";

export function AgentStart() {

  const [type, setType] = useState<CreationId>(defaultCreation);
  const [template, setTemplate] = useState<BlueprintTemplate>("third-person");
  const [parent, setParent] = useState<string>();
  const [location, setLocation] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [menu, setMenu] = useState<"engine" | "target">();
  const engine = useRef<HTMLButtonElement>(null);
  const target = useRef<HTMLButtonElement>(null);
  const ue = type === "unreal-game";
  const selected = ue ? template : "blank";
  const targets = isGame(type) ? choices(recipes[type].engine) : [];
  const directory = parent ?? location;
  const picker = window.ohMyGameDesktop?.selectProjectDirectory;
  const config = {
    type,
    template: selected,
    parentDirectory: isGame(type) ? parent : undefined,
  };
  useEffect(() => {
    let live = true;
    void getProjectLocation()
      .then((v) => {
        if (live) setLocation(v.location ?? v.storage);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  async function choose() {
    if (!picker) return;
    setError("");
    try {
      const result = await picker();
      if (result) setParent(result);
    } catch (e) {
      setError(String(e));
    }
  }
  const quick = ue
    ? (["idea", "model", "scene", "logic"] as const)
    : (["idea", "art", "play", "layout"] as const);
  return (
    <div className="agent-start">
      <h1 id="home-new-heading">
        <BrandLogo size={44} />
        <span>Build With {appName}</span>
      </h1>
      <div className="agent-composer">
        <ProjectPromptCreator
          draftKey="home"
          type={creationKind(type)}
          disabled={busy}
          placeholder={t("agentHome.placeholder")}
          onConnectModel={() => {
            window.location.hash = settingsHash("providers");
          }}
          onSubmit={(firstMessage, clearDraft) => {
            if (pending.current) return;
            pending.current = true;
            setBusy(true);
            openNewGame({
              ...config,
              submission: {
                firstMessage,
                clearDraft,
                finish: () => {
                  pending.current = false;
                  setBusy(false);
                },
              },
            });
          }}
          below={(insert) => (
            <>
              <div className="agent-environment">
                <div>
                  <span>
                    <Monitor size="sm" />
                    {t("agentHome.local")}
                  </span>
                  {isGame(type) && (
                    <button
                      type="button"
                      disabled={busy || !picker}
                      onClick={() => void choose()}
                      title={directory ?? t("agentHome.directory")}
                      aria-label={t("agentHome.directory")}
                    >
                      <Folder size="sm" />
                      <bdi>
                        {directory?.split(/[\\/]/).filter(Boolean).at(-1) ??
                          t("agentHome.directory")}
                      </bdi>
                      {picker && <ChevronDown size="sm" />}
                    </button>
                  )}
                  {parent && isGame(type) && (
                    <button
                      type="button"
                      aria-label={t("common.clear")}
                      title={t("common.clear")}
                      disabled={busy}
                      onClick={() => setParent(undefined)}
                    >
                      <X size="sm" />
                    </button>
                  )}
                </div>
                <div>
                  <button
                    type="button"
                    ref={engine}
                    aria-label={t("creation.engine")}
                    aria-expanded={menu === "engine"}
                    disabled={busy}
                    onClick={() =>
                      setMenu(menu === "engine" ? undefined : "engine")
                    }
                  >
                    <Box size="sm" />
                    {engineLabel(type)}
                    <ChevronDown size="sm" />
                  </button>
                  {isGame(type) && (
                    <button
                      type="button"
                      ref={target}
                      aria-label={t("creation.platform")}
                      aria-expanded={menu === "target"}
                      disabled={busy}
                      onClick={() =>
                        setMenu(menu === "target" ? undefined : "target")
                      }
                    >
                      <Gamepad2 size="sm" />
                      {targetLabel(type)}
                      <ChevronDown size="sm" />
                    </button>
                  )}
                </div>
              </div>
              <div className="agent-shortcuts">
                {quick.map((id, i) => {
                  const Icon = [Lightbulb, Image, Layers3, Gamepad2][i]!;
                  return (
                    <Button
                      key={id}
                      icon={<Icon size="sm" />}
                      disabled={busy}
                      onClick={() => insert(t(`agentHome.${id}Text`))}
                    >
                      {t(`agentHome.${id}`)}
                    </Button>
                  );
                })}
              </div>
            </>
          )}
        />
      </div>
      <div className="agent-secondary">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          icon={<FilePlus size="sm" />}
          onClick={() => openNewGame({ ...config, start: "blank" })}
        >
          {t("home.startBlank")}
        </Button>
        {picker && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            icon={<FolderOpen size="sm" />}
            onClick={() => openNewGame({ start: "import" })}
          >
            {t("home.importFolder")}
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <Popover
        open={menu === "engine"}
        anchor={engine}
        placement="bottom-end"
        className="agent-options"
        onClose={() => setMenu(undefined)}
      >
        <small>{t("creation.engine")}</small>
        {engineIds.map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === type}
            onClick={() => {
              setType(id);
              if (id !== "unreal-game") setMenu(undefined);
            }}
          >
            {engineLabel(id)}
            {id === type && <Check size="sm" />}
          </button>
        ))}
        {isGame(type) && (
          <>
            <small>{t("creation.template")}</small>
            {recipes[type].templates.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={v === selected}
                onClick={() => {
                  if (ue) setTemplate(v);
                  setMenu(undefined);
                }}
              >
                {v === "blank" ? t("creation.blank") : t("unreal.third")}
                {selected === v && <Check size="sm" />}
              </button>
            ))}
          </>
        )}
      </Popover>
      <Popover
        open={menu === "target"}
        anchor={target}
        placement="bottom-end"
        className="agent-options"
        onClose={() => setMenu(undefined)}
      >
        <small>{t("creation.platform")}</small>
        {targets.map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === type}
            onClick={() => {
              setType(id);
              setMenu(undefined);
            }}
          >
            {targetLabel(id)}
            {id === type && <Check size="sm" />}
          </button>
        ))}
      </Popover>
    </div>
  );
}
