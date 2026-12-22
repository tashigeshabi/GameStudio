// 由媒体提供者移民检查员共享的只读的飞行前设置。
import { stat } from "node:fs/promises";
import path from "node:path";
import { AUDIO_KINDS, type AudioKind } from "@/shared/media/audio.js";
import { PluginValues } from "@/daemon/modules/plugin/plugin-values.js";
import { ProviderModelSettingsStore } from "@/daemon/modules/model/provider-model-settings.js";

export interface MediaMigrationMapping<Source extends string> {
  source: Source;
  target: string;
  field: string;
  imageModels?: readonly string[];
  videoModels?: readonly string[];
  audioModels?: readonly { id: string; kinds: readonly AudioKind[] }[];
}

/** 只读这三家商店。绝不启动应用、 加载项目或给供应商打电话。 */
export async function inspectMediaMigration<Source extends string>(
  dataDirectory: string,
  pluginId: string,
  legacy: { load(): Promise<void>; key(source: Source): string | undefined },
  mappings: readonly MediaMigrationMapping<Source>[],
) {
  const directory = await stat(dataDirectory).catch(() => undefined);
  if (!directory?.isDirectory())
    throw new Error("An existing app data directory is required");
  const plugin = new PluginValues(
    path.join(dataDirectory, "plugin-store", "configuration.json"),
  );
  // 仅读 model-visibility.json；智能体目录不访问。
  const preferences = new ProviderModelSettingsStore(
    dataDirectory,
    dataDirectory,
  );
  const [legacyReadable, pluginLoaded, preferencesReadable] = await Promise.all(
    [
      readable(() => legacy.load()),
      readable(() => plugin.load()),
      readable(() => preferences.load()),
    ],
  );
  const pluginReadable = pluginLoaded && !plugin.readOnly;
  const blockers: string[] = [];
  if (!legacyReadable) blockers.push("legacy-settings-unreadable");
  if (!pluginReadable) blockers.push("plugin-settings-unreadable");
  if (!preferencesReadable) blockers.push("model-preferences-unreadable");

  const regions = mappings.map(
    ({
      source,
      target,
      field,
      imageModels = [],
      videoModels = [],
      audioModels = [],
    }) => {
      const models = [
        ...imageModels,
        ...videoModels,
        ...audioModels.map((model) => model.id),
      ];
      const stored = pluginReadable
        ? plugin.storedSecret(pluginId, field)
        : undefined;
      const key =
        !legacyReadable || !pluginReadable
          ? "blocked"
          : keyAction(
              legacy.key(source),
              stored?.value,
              stored?.occupied ?? false,
            );
      if (key === "conflict" || key === "invalid")
        blockers.push(`${source}:key-${key}`);
      let visibility = null;
      if (preferencesReadable) {
        const from = preferences.providerVisibility(source);
        const to = preferences.providerVisibility(target);
        const unknownSourceModels = from.hiddenModelIds.filter(
          (id) => !models.includes(id),
        ).length;
        const unknownTargetModels = to.hiddenModelIds.filter(
          (id) => !models.includes(id),
        ).length;
        const same =
          from.enabled === to.enabled &&
          models.every(
            (id) =>
              from.hiddenModelIds.includes(id) ===
              to.hiddenModelIds.includes(id),
          );
        const action =
          unknownSourceModels || unknownTargetModels
            ? "unsupported-models"
            : !to.configured
              ? "copy"
              : same
                ? "same"
                : "review-target";
        if (action === "unsupported-models" || action === "review-target")
          blockers.push(`${source}:visibility-${action}`);
        visibility = {
          action,
          source: {
            enabled: from.enabled,
            hiddenModels: models.filter((id) =>
              from.hiddenModelIds.includes(id),
            ),
            unknownModels: unknownSourceModels,
          },
          target: {
            configured: to.configured,
            enabled: to.enabled,
            hiddenModels: models.filter((id) => to.hiddenModelIds.includes(id)),
            unknownModels: unknownTargetModels,
          },
        };
      }
      return { source, target, key, visibility };
    },
  );

  const inspectDefault = (kind: "image" | "video" | AudioKind) => {
    const current = preferencesReadable
      ? preferences.defaultMediaModel(kind)
      : undefined;
    const mapping =
      current && mappings.find(({ source }) => source === current.provider);
    const models =
      mapping &&
      (kind === "image"
        ? (mapping.imageModels ?? [])
        : kind === "video"
          ? (mapping.videoModels ?? [])
          : (mapping.audioModels ?? [])
              .filter((model) => model.kinds.includes(kind))
              .map((model) => model.id));
    const result = !preferencesReadable
      ? { action: "blocked" }
      : !current
        ? { action: "absent" }
        : !mapping
          ? { action: "unchanged" }
          : !models!.includes(current.id)
            ? { action: "unsupported-model" }
            : {
                action: "map",
                source: mapping.source,
                target: mapping.target,
                model: current.id,
              };
    if (result.action === "unsupported-model")
      blockers.push(`default-${kind}-model-unsupported`);
    return result;
  };
  const defaultVideoModel = inspectDefault("video");
  const defaultImageModel = mappings.some(
    ({ imageModels }) => imageModels !== undefined,
  )
    ? inspectDefault("image")
    : undefined;

  const defaultAudioModels = mappings.some(
    ({ audioModels }) => audioModels !== undefined,
  )
    ? (Object.fromEntries(
        AUDIO_KINDS.map((kind) => [kind, inspectDefault(kind)]),
      ) as Record<AudioKind, ReturnType<typeof inspectDefault>>)
    : undefined;

  // 只有固定的标识符、布尔和计数符离开此函数。永远不要返回键、 键散列、 未知元数据、 解析器错误或任意的 IDs。
  return {
    version: 1,
    scope: "settings-only",
    activation: "held",
    stores: {
      legacy: legacyReadable,
      plugin: pluginReadable,
      preferences: preferencesReadable,
    },
    regions,
    defaultVideoModel,
    ...(defaultImageModel ? { defaultImageModel } : {}),
    ...(defaultAudioModels ? { defaultAudioModels } : {}),
    blockers,
    remainingChecks: [
      "live-generation-and-restart-acceptance",
      "publication-authorization-and-integrity-pinned-package",
      "plugin-installation-and-enablement",
      "saved-canvas-model-references",
      "unfinished-jobs-and-recovery-journals",
      "transactional-apply-and-rollback",
    ],
  };
}

export function keyAction(
  source: string | undefined,
  target: string | undefined,
  targetStored: boolean,
) {
  // 插件字段的极限比遗留键存储小。绝不修剪、 调制或默默替换一个被占用但不兼容的目标字段。
  const valid = (value: string) =>
    value.length <= 4096 && /^[\x21-\x7e]+$/.test(value);
  if (
    (source !== undefined && source !== "" && !valid(source)) ||
    (targetStored && (!target || !valid(target)))
  )
    return "invalid";
  if (!source) return target ? "target-only" : "absent";
  return !target ? "copy" : source === target ? "same" : "conflict";
}

async function readable(load: () => Promise<void>): Promise<boolean> {
  try {
    await load();
    return true;
  } catch {
    return false;
  }
}
