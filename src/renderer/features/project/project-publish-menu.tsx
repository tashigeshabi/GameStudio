import { useState, type ComponentProps } from "react";
import { Smartphone } from "@/icons.js";
import { t } from "@/i18n.js";
import { DropdownMenu, type MenuEntry } from "@/ui/index.js";
import { WeChatPublish } from "../platforms/wechat/wechat-publish.js";

type Props = Pick<ComponentProps<typeof DropdownMenu>, "items" | "trigger"> & {
  wechat?: Omit<ComponentProps<typeof WeChatPublish>, "open" | "onClose">;
};

export function ProjectPublishMenu({ items, trigger, wechat }: Props) {
  const [open, setOpen] = useState(false);
  const entries: MenuEntry[] = [...items];
  if (wechat) {
    if (entries.length) entries.push("separator");
    entries.push({
      label: t("wechat.publish"),
      icon: <Smartphone size="sm" />,
      onSelect: () => setOpen(true),
    });
  }
  return (
    <>
      <DropdownMenu placement="bottom-end" items={entries} trigger={trigger} />
      {wechat && (
        <WeChatPublish key={wechat.id} {...wechat} open={open} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
