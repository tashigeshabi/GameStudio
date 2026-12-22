import { useCallback, useState } from "react";
import { SettingsNote } from "@/renderer/pages/settings/settings-parts.js";
import { CommandText } from "./command-text.js";
import { t } from "@/renderer/i18n.js";

/** 在个人浏览器中打开链接；当系统没有应用打开时拒绝。 */
async function openExternalUrl(url: string): Promise<void> {
  if (window.ohMyGameDesktop?.openExternal) {
    await window.ohMyGameDesktop.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/**
 * 在浏览器中打开链接并记住最后一个无法打开的链接，因此该页面可以提供它来复制代替（没有默认浏览器的 Windows 在"没有应用关联"的情况下失败）。
 */
export function useExternalLink() {
  const [failedUrl, setFailedUrl] = useState<string>();
  const open = useCallback(async (url: string): Promise<void> => {
    setFailedUrl(undefined);
    try {
      await openExternalUrl(url);
    } catch {
      setFailedUrl(url);
    }
  }, []);
  return { open, failedUrl };
}

/** 浏览器无法打开链接，可以复制。 */
export function ExternalLinkFallback({ url }: { url: string | undefined }) {
  if (!url) return null;
  return (
    <SettingsNote tone="danger">
      <p>{t("common.openLinkFailed")}</p>
      <CommandText command={url} copyLabel={t("common.copyLink")} />
    </SettingsNote>
  );
}
