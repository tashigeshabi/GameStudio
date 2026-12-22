import { useId, useRef, useState } from "react";
import { t } from "@/renderer/i18n.js";
import { Button, Dialog, Input } from "@/renderer/ui/index.js";

export function ProjectRenameDialog({ name, title = t("projects.rename"), onClose, onConfirm }: {
  name: string;
  title?: string;
  onClose: () => void;
  onConfirm: (name: string) => void;
}) {
  const formId = useId();
  // 输入结束输入法的成分会选择一个单词；它不会保存。
  const composing = useRef(false);
  const submitted = useRef(false);
  const [draft, setDraft] = useState(name);
  return (
    <Dialog open size="sm" title={title} onClose={onClose} footer={<>
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" type="submit" form={formId}>{t("common.save")}</Button>
    </>}>
      <form id={formId} onSubmit={(event) => {
        event.preventDefault();
        if (composing.current || submitted.current) return;
        submitted.current = true;
        onConfirm(draft);
      }}>
        <Input aria-label={t("common.name")} autoFocus value={draft} onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
          }} />
      </form>
    </Dialog>
  );
}
