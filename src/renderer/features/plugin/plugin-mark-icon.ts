import { useEffect, useState } from "react";
import { MODELS_CHANGED_EVENT, readPluginAgentIcon, readPluginProviderIcon } from "@/renderer/api/api.js";

interface IconEntry {
  read: Promise<string | null>;
  url?: string | null;
  /** 目前安装在本条目上的标记，包括正在飞行的读数。 */
  holders: number;
  /** 一次模型改变就是真的，替换了 `icons` 中的条目。 */
  evicted: boolean;
}

// 插件的模型提供者或智能体可以带自己的图标。每个图标都读一次，并保存为对象 URL，因为模型菜单多次显示相同的标记；对模型或智能体的更改会再次读取它们。
const icons = new Map<string, IconEntry>();
let listening = false;

function revokeIfUnused(entry: IconEntry): void {
  if (!entry.evicted || entry.holders > 0 || !entry.url) return;
  URL.revokeObjectURL(entry.url);
  entry.url = null;
}

/** id是插件的提供者（`plugin.<publisher>.<name>.<id>`）还是智能体（`agent.<publisher>.<name>.<id>`）。 */
export function isPluginMarkId(id: string | undefined): id is string {
  return Boolean(id?.startsWith("plugin.") || id?.startsWith("agent."));
}

/** 插件提供者或智能体的图标作为对象 URL：在加载时的 undefined， null 没有一个。 */
export function usePluginIcon(id: string | undefined, revision = ""): string | null | undefined {
  const key = id ? `${id}\n${revision}` : undefined;
  const [url, setUrl] = useState<{ key: string; url: string | null }>();
  useEffect(() => {
    if (!key || !id) return;
    if (!listening) {
      listening = true;
      // 仍然在屏幕上的标记保留其 URL 直到卸载；未挂载的条目现在已解禁。
      window.addEventListener(MODELS_CHANGED_EVENT, () => {
        for (const entry of icons.values()) {
          entry.evicted = true;
          revokeIfUnused(entry);
        }
        icons.clear();
      });
    }
    let entry = icons.get(key);
    if (!entry) {
      const created: IconEntry = {
        read: (id.startsWith("agent.") ? readPluginAgentIcon(id) : readPluginProviderIcon(id))
          .then((blob) => URL.createObjectURL(blob), () => null)
          .then((next) => {
            created.url = next;
            revokeIfUnused(created);
            return next;
          }),
        holders: 0,
        evicted: false,
      };
      entry = created;
      icons.set(key, entry);
    }
    entry.holders += 1;
    let live = true;
    void entry.read.then((next) => { if (live) setUrl({ key, url: next }); });
    return () => {
      live = false;
      entry.holders -= 1;
      revokeIfUnused(entry);
    };
  }, [key]);
  return !key ? null : url?.key === key ? url.url : undefined;
}
