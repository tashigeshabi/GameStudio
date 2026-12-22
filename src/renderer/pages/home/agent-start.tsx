import { useState, useRef } from "react";
import {
  appName,
  defaultCreation,
  creationKind,
  type CreationId,
} from "@/shared/config/index.js";
import type { BlueprintTemplate } from "@/shared/contracts/unreal.js";
import { BrandLogo } from "@/renderer/components/brand-logo.js";
import {
  Lightbulb,
  Image,
  Gamepad2,
  Layers3,
} from "@/renderer/icons.js";
import { settingsHash } from "@/renderer/app/routes.js";
import { HomePickers, type RecentProps } from "./home-pickers.js";
import { openNewGame } from "@/renderer/features/project/new-game.js";
import { ProjectPromptCreator } from "@/renderer/features/project/project-prompt-creator.js";
import { Button } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./agent-start.css";
import { getEnvironments } from "@/shared/config/environments.js";

export function AgentStart({
  projects,
  onOpen,
  environment,
  setEnvironment,
}: RecentProps) {
  const [type, setType] = useState<CreationId>(defaultCreation);
  const [template, setTemplate] = useState<BlueprintTemplate>("third-person");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const environments = getEnvironments();
  const currentEnvironment = environments.find(
    (item) => item.id === environment,
  );

  const ue = type === "unreal-game";
  const selected = ue ? template : "blank";
  const local = currentEnvironment?.id === "local";
  const config = {
    type,
    template: selected,
  };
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
          typePending={!local}
          placeholder={t("agentHome.placeholder")}
          onConnectModel={() => {
            window.location.hash = settingsHash("providers");
          }}
          onSubmit={(firstMessage, clearDraft) => {
            if (!local || pending.current) return;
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
              <HomePickers
                environment={environment}
                openImport={() => openNewGame({ start: "import" })}
                {...{
                  projects,
                  onOpen,
                  busy,
                  type,
                  setType,
                  selected,
                  setTemplate,
                  environments,
                  currentEnvironment,
                  setEnvironment,
                }}
              />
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
    </div>
  );
}
