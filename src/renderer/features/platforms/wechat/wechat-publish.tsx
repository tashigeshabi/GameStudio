import { useEffect, useRef, useState } from "react";
import { executeWeChatAction, getWeChatStatus, type WeChatActionRequest, type WeChatStatus } from "@/renderer/api/platforms/wechat.js";
import { t } from "@/renderer/i18n.js";
import { Button, Dialog, Field, Input } from "@/renderer/ui/index.js";

export function useWeChatStatus(id?: string,revision=0) {
  const [status, setStatus] = useState<WeChatStatus & { id: string }>();
  useEffect(() => {
    setStatus(undefined);
    if (!id) return;
    let active = true;
    void getWeChatStatus(id)
      .then((value) => {
        if (active) setStatus({ ...value, id });
      })
      .catch(() => {
        if (active) setStatus({ id, enabled: false, tools: false });
      });
    return () => {
      active = false;
    };
  }, [id,revision]);
  if (!id) return { enabled: false, tools: false, appid: "", folder: undefined, needsBuild: false };
  return status?.id === id ? status : undefined;
}

export function WeChatPublish({
  id,
  busy,
  tools,
  folder,
  needsBuild,
  initialAppid = "",
  open,
  onClose,
}: {
  id: string;
  open: boolean;
  onClose: () => void;
  folder?: string;
  needsBuild?: boolean;
  initialAppid?: string;
  busy: boolean;
  tools: boolean;
}) {
  const [appid, setAppid] = useState(initialAppid);
  const [version, setVersion] = useState("0.1.0");
  const [message, setMessage] = useState(needsBuild ? t("wechat.buildRequired") : "");
  const [target, setTarget] = useState(folder);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  async function execute(action: WeChatActionRequest["action"]) {
    if (busy || lock.current) return;
    lock.current = true;
    setPending(true);
    setMessage(t("wechat.running"));
    try {
      const result = await executeWeChatAction(id, { action, appid: appid.trim(), version });
      if (result.folder) setTarget(result.folder);
      setMessage(
        t(
          action === "check"
            ? "wechat.checked"
            : action === "open"
              ? "wechat.opened"
              : "wechat.uploaded",
        ),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setMessage(
        reason.includes("WECHAT_BUILD_REQUIRED") ? t("wechat.buildRequired") :
          reason.includes("WECHAT_PORT_DISABLED") ? t("wechat.port") : reason,
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const disabled = pending || busy;
  if (!open) return null;
  return (
    <Dialog
      open
      size="md"
      title={t("wechat.publish")}
      onClose={() => {
        if (!pending) onClose();
      }}
      footer={
        <>
          <Button disabled={disabled} onClick={() => void execute("check")}>
            {t("wechat.check")}
          </Button>
          <Button
            disabled={
              disabled || !tools || !/^wx[a-f0-9]{16}$/i.test(appid.trim())
            }
            onClick={() => void execute("open")}
          >
            {t("wechat.open")}
          </Button>
          <Button
            variant="primary"
            disabled={
              disabled ||
              !tools ||
              !/^wx[a-f0-9]{16}$/i.test(appid.trim()) ||
              !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)
            }
            onClick={() => void execute("upload")}
          >
            {t("wechat.upload")}
          </Button>
        </>
      }
    >
      <div className="wechat-form">
        {target && <p className="wechat-path">{t("wechat.folder")} <bdi>{target}</bdi></p>}
        <p>{t("wechat.hint")}</p>
        {!tools && <p role="alert">{t("wechat.missing")}</p>}
        <Field label={t("wechat.id")}>
          {(props) => (
            <Input
              {...props}
              value={appid}
              disabled={pending}
              placeholder="wx0123456789abcdef"
              onChange={(e) => setAppid(e.target.value)}
            />
          )}
        </Field>
        <Field label={t("wechat.version")}>
          {(props) => (
            <Input
              {...props}
              value={version}
              disabled={pending}
              onChange={(e) => setVersion(e.target.value)}
            />
          )}
        </Field>
        <p role="status">{busy ? t("wechat.busy") : message}</p>
      </div>
    </Dialog>
  );
}
