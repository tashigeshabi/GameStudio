import type { ReactNode } from "react";
import { Check } from "@/renderer/icons.js";

type OptionRowProps = {
  icon: ReactNode;
  label: string;
  description?: string;
  selected?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export function OptionRow({
  icon,
  label,
  description,
  selected,
  disabled,
  onSelect,
}: OptionRowProps) {
  return (
    <button
      type="button"
      className="option-row"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
    >
      <span aria-hidden="true">{icon}</span>
      <span className="option-copy">
        <span className="option-label">{label}</span>
        {description && (
          <span className="option-description" title={description}>
            <bdi>{description}</bdi>
          </span>
        )}
      </span>
      <span aria-hidden="true">{selected && <Check size="sm" />}</span>
    </button>
  );
}
