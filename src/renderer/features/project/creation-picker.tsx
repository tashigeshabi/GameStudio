import { creationIds, type CreationId } from "@/shared/config/index.js";
import {
  choices,
  engines,
  platforms,
  recipes,
  isGame,
} from "@/shared/project/creation.js";
import type { BlueprintTemplate } from "@/shared/contracts/unreal.js";
import { Select, Field } from "@/renderer/ui/index.js";

import { t } from "@/renderer/i18n.js";
import { creationLabel } from "./project-types.js";
import "./creation-picker.css";

export const engineLabel = (id: CreationId) =>
  !isGame(id)
    ? creationLabel(id)
    : recipes[id].engine === "javascript"
      ? t("creation.native")
      : engines[recipes[id].engine].name;
export const targetLabel = (id: CreationId) =>
  !isGame(id)
    ? creationLabel(id)
    : recipes[id].target === "wechat"
      ? t("wechat.title")
      : platforms[recipes[id].target].name;
export const engineIds = creationIds.filter(
  (id) => !isGame(id) || choices(recipes[id].engine)[0] === id,
);
const engineKey = (id: CreationId) => (isGame(id) ? recipes[id].engine : id);
type Props = {
  value: CreationId;
  onChange: (id: CreationId) => void;
  disabled?: boolean;

  template?: BlueprintTemplate;
  setTemplate?: (v: BlueprintTemplate) => void;
};
export function CreationPicker({
  value,
  onChange,
  disabled,

  template,
  setTemplate,
}: Props) {
  const targets = isGame(value) ? choices(recipes[value].engine) : [];
  const engine = targets[0] ?? value;
  const fields = (
    <>
      {isGame(value) && (
        <Field label={t("creation.platform")}>
          {(props) => (
            <Select<CreationId>
              id={props.id}
              label={t("creation.platform")}
              value={value}
              disabled={disabled || targets.length < 2}
              options={targets.map((id) => ({
                value: id,
                label: targetLabel(id),
              }))}
              onChange={onChange}
            />
          )}
        </Field>
      )}
      {isGame(value) && template && setTemplate && (
        <Field label={t("creation.template")}>
          {(props) => (
            <Select<BlueprintTemplate>
              id={props.id}
              label={t("creation.template")}
              value={value === "wechat-game" ? "blank" : template}
              disabled={disabled || recipes[value].templates.length === 1}
              options={recipes[value].templates.map((v) => ({
                value: v,
                label: v === "blank" ? t("creation.blank") : t("unreal.third"),
              }))}
              onChange={setTemplate}
            />
          )}
        </Field>
      )}
    </>
  );
  return (
    <div className="gs-creation">
      <div className="gs-creation-fields">
        <Field label={t("creation.engine")}>
          {(props) => (
            <Select<string>
              id={props.id}
              label={t("creation.engine")}
              disabled={disabled || engineIds.length === 1}
              value={engineKey(engine)}
              options={engineIds.map((id) => ({
                value: engineKey(id),
                label: engineLabel(id),
              }))}
              onChange={(key) =>
                onChange(engineIds.find((id) => engineKey(id) === key)!)
              }
            />
          )}
        </Field>
        {fields}
      </div>
    </div>
  );
}
