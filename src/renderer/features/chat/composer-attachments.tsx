import { FileText, X } from "@/renderer/icons.js";
import { Fragment, useEffect, useMemo } from "react";
import { formatBytes } from "@/renderer/utils/format-bytes.js";
import type { PromptAttachment, PromptImage } from "@/shared/contracts/contracts.js";
import { uploadProjectAttachment } from "@/renderer/api/api.js";
import { MAX_ATTACHMENT_BATCH_BYTES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_FILES } from "@/shared/utils/file-transfer.js";
import { t } from "@/renderer/i18n.js";

export interface ComposerAttachment {
  id: string;
  file: File;
  relativePath: string;
}

export type AttachmentInput = File | { file: File; relativePath?: string };

export function appendAttachments(current: ComposerAttachment[], next: ComposerAttachment[]): ComposerAttachment[] {
  if (next.some((attachment) => attachment.file.size > MAX_ATTACHMENT_BYTES)) throw new Error(t("attachments.tooLarge"));
  // 每个附件都会在批次中上传到自己的路径。粘贴的截图都是 " image.png "，所以重复的名称会得到一个编号的复制，而不是被拒绝。
  const paths = new Set(current.map((attachment) => attachment.relativePath.toLowerCase()));
  const combined = [...current, ...next.map((attachment) => {
    const relativePath = availablePath(attachment.relativePath, paths);
    paths.add(relativePath.toLowerCase());
    return relativePath === attachment.relativePath ? attachment : { ...attachment, relativePath };
  })];
  if (combined.length > MAX_ATTACHMENT_FILES) throw new Error(t("attachments.tooMany"));
  if (combined.reduce((total, attachment) => total + attachment.file.size, 0) > MAX_ATTACHMENT_BATCH_BYTES) throw new Error(t("attachments.batchTooLarge"));
  return combined;
}

export async function uploadAttachments(projectId: string, batchId: string, attachments: ComposerAttachment[]): Promise<PromptAttachment[]> {
  const uploaded = new Array<PromptAttachment>(attachments.length);
  let next = 0;
  const results = await Promise.allSettled(Array.from({ length: Math.min(4, attachments.length) }, async () => {
    while (next < attachments.length) {
      const index = next++;
      const attachment = attachments[index]!;
      uploaded[index] = await uploadProjectAttachment(projectId, batchId, attachment.file, attachment.relativePath);
    }
  }));
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return uploaded;
}

/** 所带消息的图像，作为要再次附加的文件。 */
export function imageAttachment(image: PromptImage): ComposerAttachment {
  const bytes = Uint8Array.from(atob(image.data), (character) => character.charCodeAt(0));
  const name = image.name || `image.${image.mediaType.split("/")[1] ?? "png"}`;
  return { id: crypto.randomUUID(), file: new File([bytes], name, { type: image.mediaType }), relativePath: name };
}

export function attachmentFiles(files: AttachmentInput[]): ComposerAttachment[] {
  return files.flatMap((value) => {
    const file = value instanceof File ? value : value.file;
    const relativePath = (value instanceof File ? file.webkitRelativePath : value.relativePath) || file.webkitRelativePath || file.name;
    return file.name ? [{ id: crypto.randomUUID(), file, relativePath }] : [];
  });
}

function availablePath(relativePath: string, taken: ReadonlySet<string>): string {
  if (!taken.has(relativePath.toLowerCase())) return relativePath;
  const slash = relativePath.lastIndexOf("/") + 1, name = relativePath.slice(slash);
  const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : "";
  for (let copy = 2; ; copy++) {
    const candidate = `${relativePath.slice(0, slash)}${stem} (${copy})${extension}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** 要发送的文件，仍然要上传的文件，以及项目中已经发送到的未发送消息。 */
export function AttachmentStrip({ items, uploaded = [], onRemove }: { items: ComposerAttachment[]; uploaded?: PromptAttachment[]; onRemove: (id: string) => void }) {
  if (!items.length && !uploaded.length) return null;
  const images = items.filter(isPreviewableImage);
  const files = [
    ...items.filter((attachment) => !isPreviewableImage(attachment)).map(({ id, relativePath, file }) => ({ id, relativePath, size: file.size })),
    ...uploaded.map(({ id, relativePath, size }) => ({ id, relativePath, size })),
  ];
  return (
    <Fragment>
      {images.length ? <div className="composer-images" aria-label={t("attachments.images")}>
        {images.map((attachment) => <ImageAttachment key={attachment.id} attachment={attachment} onRemove={onRemove} />)}
      </div> : null}
      {files.length ? <div className="composer-attachments" aria-label={t("attachments.files")}>
        {files.map((attachment) => (
          <div className="composer-attachment" key={attachment.id} title={`${attachment.relativePath} · ${formatBytes(attachment.size)}`}>
            <FileText size="sm" />
            <span>{attachment.relativePath}</span>
            <button type="button" onClick={() => onRemove(attachment.id)} title={t("attachments.remove", { name: attachment.relativePath })} aria-label={t("attachments.remove", { name: attachment.relativePath })}>
              <X size="xs" />
            </button>
          </div>
        ))}
      </div> : null}
    </Fragment>
  );
}

function ImageAttachment({ attachment, onRemove }: { attachment: ComposerAttachment; onRemove: (id: string) => void }) {
  const source = useMemo(() => URL.createObjectURL(attachment.file), [attachment.file]);
  useEffect(() => () => URL.revokeObjectURL(source), [source]);
  return <div className="composer-image" title={`${attachment.relativePath} · ${formatBytes(attachment.file.size)}`}>
    <img src={source} alt={attachment.relativePath} />
    <button type="button" onClick={() => onRemove(attachment.id)} title={t("attachments.remove", { name: attachment.relativePath })} aria-label={t("attachments.remove", { name: attachment.relativePath })}>
      <X size="xs" />
    </button>
  </div>;
}

function isPreviewableImage(attachment: ComposerAttachment): boolean {
  return ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(attachment.file.type)
    || /\.(?:png|jpe?g|webp|gif)$/i.test(attachment.file.name);
}
