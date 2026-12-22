import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { PromptImage } from "@/shared/contracts/contracts.js";
import { getConversationImage } from "@/renderer/api/api.js";
import { Copy, Download } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";
import { ConversationImage } from "./image-attachments.js";
import { ContextMenu, useModal, useToast, type MenuEntry } from "@/renderer/ui/overlay.js";

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
type GalleryImage = PromptImage | { blob: Blob; url: string; name?: string };

/** 图像在消息或工具中的结果。选择一个显示它更大；单击右键复制或保存它。 */
export function ImageGallery({ images, alt, className }: { images: GalleryImage[]; alt: (index: number) => string; className: string }) {
  const [open, setOpen] = useState<number>();
  const menu = useImageMenu();
  return <>
    <div className={className}>
      {images.map((image, index) => (
        <ContextMenu key={`${"blob" in image ? image.blob.type : image.mediaType}:${index}`} items={menu(image, index)}>
          <button type="button" className="image-gallery-item" aria-label={t("imageViewer.open", { name: alt(index) })} onClick={() => setOpen(index)}>
            {"blob" in image ? <img src={image.url} alt={alt(index)} /> : <ConversationImage image={image} alt={alt(index)} />}
          </button>
        </ContextMenu>
      ))}
    </div>
    {open === undefined ? null
      : <ImagePreview image={images[open]!} alt={alt(open)} menu={menu(images[open]!, open)} onClose={() => setOpen(undefined)} />}
  </>;
}

/** 整个图像，从一个加载的工作区文件，对话缓存或它自己的数据中。 */
function imageBlob(image: GalleryImage, signal?: AbortSignal): Promise<Blob> {
  if ("blob" in image) return Promise.resolve(image.blob);
  if (image.url) return getConversationImage(image.url, signal);
  // app的内容政策不允许它获取 `data:` URLs，因此数据在此解码。
  const bytes = Uint8Array.from(atob(image.data), (character) => character.charCodeAt(0));
  return Promise.resolve(new Blob([bytes], { type: image.mediaType }));
}

/** 大多数剪贴板只取 PNG，所以其他图像先被绘制成一个。 */
export async function pngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((png) => png ? resolve(png) : reject(new Error("Could not encode the image")), "image/png"));
}

function useImageMenu(): (image: GalleryImage, index: number) => MenuEntry[] {
  const toast = useToast();
  return (image, index) => [
    {
      label: t("imageViewer.copy"),
      icon: <Copy size="sm" />,
      onSelect: () => {
        // 写字开始于点击内，因为剪贴板只允许在那时写，并等待图像。
        navigator.clipboard.write([new ClipboardItem({ "image/png": imageBlob(image).then(pngBlob) })])
          .then(() => toast({ title: t("imageViewer.copied"), tone: "success" }))
          .catch(() => toast({ title: t("imageViewer.copyFailed"), tone: "danger" }));
      },
    },
    {
      label: t("imageViewer.save"),
      icon: <Download size="sm" />,
      onSelect: () => {
        void imageBlob(image).then((blob) => {
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = image.name ?? `image-${index + 1}.${EXTENSIONS[blob.type] ?? "png"}`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1_000);
        }).catch(() => toast({ title: t("imageViewer.saveFailed"), tone: "danger" }));
      },
    },
  ];
}

/** 图像安装在窗口上。Esc 或点击任何一击即可关闭它。 */
function ImagePreview({ image, alt, menu, onClose }: { image: GalleryImage; alt: string; menu: MenuEntry[]; onClose: () => void }) {
  const panel = useModal(true, onClose);
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void imageBlob(image, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image]);
  // 里面没有东西能集中，所以预览会这样，而Esc就达到了。
  useEffect(() => { panel.current?.focus(); }, [panel]);
  return createPortal(
    <div className="image-preview-backdrop" role="dialog" aria-modal="true" aria-label={alt} onClick={(event) => {
      // 在图像菜单中的选择，这使得其它地方，预览会打开。
      if (event.currentTarget.contains(event.target as Node)) onClose();
    }}>
      <div ref={panel} className="image-preview" tabIndex={-1}>
        {url ? <ContextMenu items={menu} menuClassName="image-preview-menu"><img src={url} alt={alt} /></ContextMenu> : null}
      </div>
    </div>,
    document.body,
  );
}
