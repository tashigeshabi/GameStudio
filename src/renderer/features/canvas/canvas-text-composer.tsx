import { useEffect, useRef, useState, type InputHTMLAttributes, type TextareaHTMLAttributes, type ReactNode, type KeyboardEvent } from "react";
import type { AgentModel, AgentModelRef, AgentReasoningLevel, TextEffort } from "@/shared/contracts/contracts.js";
import { isAgentRuntimeId, nativeEffort } from "@/shared/agent/agent-runtimes.js";
import { clampReasoningLevel } from "@/shared/agent/reasoning.js";
import { ModelSelector, type AgentModelCatalogStatus } from "@/renderer/features/model/model-selector.js";
import { ArrowUp, Spinner } from "@/renderer/icons.js";
import { CanvasComposer } from "./canvas-node-interactions.js";
import { t } from "@/renderer/i18n.js";

export interface CanvasTextModels {
  models: AgentModel[];
  modelStatus: AgentModelCatalogStatus;
  defaultModel?: AgentModelRef;
  defaultReasoningLevel?: AgentReasoningLevel;
  /** 聊天默认的尝试，当默认是编码智能体的模型时。 */
  defaultNativeReasoningLevel?: string;
}

/**
 * 一个模型的运行努力是： Pi 的级别用于 Pi 模型，或者智能体的自身用于编码智能体，从选择的，否则默认。
 */
export function textEffort(model: AgentModel | undefined, chosen: TextEffort, defaults: Pick<CanvasTextModels, "defaultModel" | "defaultReasoningLevel" | "defaultNativeReasoningLevel">): TextEffort {
  if (!model) return {};
  if (isAgentRuntimeId(model.provider)) {
    const isDefault = defaults.defaultModel?.provider === model.provider && defaults.defaultModel.id === model.id;
    const level = nativeEffort(model, chosen.nativeReasoningLevel, isDefault ? defaults.defaultNativeReasoningLevel : undefined);
    return level ? { nativeReasoningLevel: level } : {};
  }
  return { reasoningLevel: clampReasoningLevel(chosen.reasoningLevel ?? defaults.defaultReasoningLevel ?? "medium", model.reasoningLevels) };
}

export function CanvasTextComposer({ models, modelStatus, defaultModel, defaultReasoningLevel = "medium", defaultNativeReasoningLevel, model, effort = {}, instruction, generating, busy, error, references, label = t("textComposer.label"), placeholder = t("textComposer.placeholder"), generateLabel = t("textComposer.generate"), onInstruction, onModel, onEffort, onGenerate }: CanvasTextModels & {
  model?: AgentModelRef;
  /** 模型选择了什么；默认值填充其余部分。 */
  effort?: TextEffort;
  instruction: string;
  generating?: boolean;
  busy?: boolean;
  error?: string;
  references?: ReactNode;
  label?: string;
  placeholder?: string;
  generateLabel?: string;
  onInstruction(value: string): void;
  onModel(model: AgentModelRef, effort: TextEffort): void;
  onEffort(effort: TextEffort): void;
  onGenerate(model: AgentModelRef, effort: TextEffort): void;
}) {
  const defaults = { defaultModel, defaultReasoningLevel, defaultNativeReasoningLevel };
  const effectiveModel = model ?? defaultModel;
  const selectedModel = models.find((candidate) => candidate.provider === effectiveModel?.provider && candidate.id === effectiveModel.id);
  const effective = textEffort(selectedModel, effort, defaults);
  const canGenerate = !busy && !generating && Boolean(instruction.trim() && selectedModel);
  const generate = () => { if (canGenerate && selectedModel) onGenerate({ provider: selectedModel.provider, id: selectedModel.id }, effective); };
  return <CanvasComposer className="canvas-text-composer nodrag nowheel">
    {references}
    <CanvasTextarea aria-label={label} rows={3} value={instruction} disabled={busy} placeholder={placeholder} onChange={onInstruction} onSubmit={generate} />
    {error ? <p role="alert">{error}</p> : null}
    <div className="canvas-text-composer-actions">
      <ModelSelector variant="canvas" models={models} status={modelStatus} value={effectiveModel} reasoningLevel={effort.reasoningLevel ?? defaultReasoningLevel} nativeReasoningLevel={effective.nativeReasoningLevel} disabled={busy}
        onChange={(selected) => onModel({ provider: selected.provider, id: selected.id }, textEffort(selected, effort, defaults))}
        onReasoningChange={(reasoningLevel) => onEffort({ reasoningLevel })}
        onNativeReasoningChange={(nativeReasoningLevel) => onEffort({ nativeReasoningLevel })} />
      <button type="button" title={generateLabel} aria-label={generateLabel} disabled={!canGenerate} onClick={generate}>
        {generating ? <Spinner size="md" /> : <ArrowUp size="md" />}
      </button>
    </div>
  </CanvasComposer>;
}

function useCanvasTextDraft(value: string, onChange: (value: string) => void, disabled?: boolean) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const composing = useRef(false);
  const latest = useRef(value);
  useEffect(() => {
    if (disabled) editing.current = false;
    if (!editing.current && !composing.current) { latest.current = value; setDraft(value); }
  }, [value, disabled]);
  const change = (text: string, isComposing = false) => {
    latest.current = text; setDraft(text);
    if (!composing.current && !isComposing) onChange(text);
  };
  return {
    composing,
    value: draft,
    onFocus: () => { editing.current = true; },
    onBlur: () => {
      editing.current = false;
      if (composing.current) { composing.current = false; onChange(latest.current); }
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(event.currentTarget.value, (event.nativeEvent as InputEvent).isComposing),
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      composing.current = false;
      change(event.currentTarget.value);
    },
  };
}

type CanvasTextProps<T> = Omit<T, "value" | "onChange" | "onFocus" | "onBlur" | "onCompositionStart" | "onCompositionEnd"> & {
  value: string;
  onChange: (value: string) => void;
};
// React 流传播节点数据。只有在成分结束后才公布 IME 草稿。
export function CanvasTextarea({ value, onChange, onSubmit, ...props }: Omit<CanvasTextProps<TextareaHTMLAttributes<HTMLTextAreaElement>>, "onSubmit"> & { onSubmit?: () => void }) {
  const { composing, ...draft } = useCanvasTextDraft(value, onChange, props.disabled);
  return <textarea {...props} {...draft} onKeyDown={(event) => {
    props.onKeyDown?.(event);
    if (!composing.current) submitCanvasPrompt(event, onSubmit);
  }} />;
}
export function CanvasTextInput({ value, onChange, ...props }: CanvasTextProps<InputHTMLAttributes<HTMLInputElement>>) {
  const { composing, ...draft } = useCanvasTextDraft(value, onChange, props.disabled);
  return <input {...props} {...draft} />;
}

export function submitCanvasPrompt(event: KeyboardEvent<HTMLTextAreaElement>, onSubmit?: () => void): void {
  if (!onSubmit || event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229 || event.currentTarget.disabled || event.currentTarget.readOnly) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) onSubmit();
}

/** 作为节点或数据草稿的努力：确定一种可以澄清另一种。 */
export function textEffortData(effort: TextEffort): TextEffort {
  return { reasoningLevel: effort.reasoningLevel, nativeReasoningLevel: effort.nativeReasoningLevel };
}
