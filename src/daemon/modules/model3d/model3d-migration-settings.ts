import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Model3DDefinition } from "@/shared/contracts/contracts.js";
import {
  model3DPreset,
  MODEL_3D_PRESETS,
  type Native3DProviderId,
} from "@/shared/media/model3d-presets.js";
import {
  pluginMediaModelProblem,
  type PluginMediaModels,
} from "@/shared/plugins/plugin-manifest.js";
import { keyAction } from "@/daemon/modules/media/media-migration-inspection.js";
import { equal, type Snapshot } from "@/daemon/modules/media/media-settings-snapshot.js";
import { PluginValues } from "@/daemon/modules/plugin/plugin-values.js";
import { PluginMediaModelChoices } from "@/daemon/modules/plugin/plugin-media-models.js";
import { ProviderModelSettingsStore } from "@/daemon/modules/model/provider-model-settings.js";

type Model = PluginMediaModels["3d"];
type Json = Record<string, any>;
const record = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function model3DSettingsFiles(provider: Native3DProviderId) {
  return [
    `${provider}.json`,
    "plugin-store/configuration.json",
    "model-visibility.json",
    "plugin-media-models.json",
  ] as const;
}
type SettingsFile = ReturnType<typeof model3DSettingsFiles>[number];

/** 明确转换本土生成行为；加工仍然是单独的连接。 */
export function pluginModel3DDefinition(
  provider: Native3DProviderId,
  definition: Model3DDefinition,
): Model {
  const { id, name, settings } = definition;
  const model: Model = {
    id,
    title: name,
    operations: ["text", "image"],
    optionProfile: provider,
    polycount: {
      ...settings.polycount,
      presets: [...settings.polycount.presets],
    },
    maxReferenceImages: settings.maxReferenceImages,
    texture: settings.supportsTexture,
    pbr: settings.supportsPbr,
    defaults: structuredClone(
      settings.defaults ?? { texture: settings.supportsTexture, pbr: false },
    ),
    ...(provider === "meshy"
      ? {
          modelSettings: {
            imageOperation: settings.operation,
            modelType: settings.modelType,
          },
        }
      : {}),
  };
  if (pluginMediaModelProblem("3d", model))
    throw new Error("unsupported-model-definition");
  return model;
}

function sameModel(a: Model, b: Model) {
  // 适配器数据和其他插件拥有的元数据仍然留在目标上。永远不要替换它们。省略的标题显示模型 ID；这不是一个相互冲突的用户选择。
  if ((a.title || a.id) !== (b.title || b.id)) return false;
  const keys = [
    "id",
    "operations",
    "optionProfile",
    "polycount",
    "maxReferenceImages",
    "texture",
    "pbr",
    "defaults",
    "modelSettings",
  ] as const;
  return keys.every((key) => isDeepStrictEqual(a[key], b[key]));
}
const sameIds = (a: string[], b: string[]) =>
  isDeepStrictEqual([...new Set(a)].sort(), [...new Set(b)].sort());

/** 验证和计划一个不可改变的短片，并保存在私人临时副本上。绝不打开所提供的配置文件。 */
export async function proposeModel3DSettings(
  original: Snapshot,
  provider: Native3DProviderId,
  models: readonly Model[],
  processingId = "connection",
) {
  const files = model3DSettingsFiles(provider);
  const target = `plugin.ohmygame.${provider}.${provider}`,
    pluginId = `ohmygame/${provider}`;
  const counts = {
    keys: 0,
    definitions: 0,
    providerPreferences: 0,
    defaultModel3D: false,
    modelStoreUpgrade: false,
  };
  const report = {
    version: 1,
    scope: "settings-only",
    activation: "held",
    provider,
    key: "blocked",
    blockers: [] as string[],
    proposed: counts,
  };
  const changes: Snapshot<SettingsFile> = new Map();
  let directory: string | undefined;
  let stage = "legacy-settings-unreadable";
  const parse = (file: string, fallback: Json): Json => {
    const bytes = original.get(file);
    const value: unknown =
      bytes === undefined ? fallback : JSON.parse(bytes.toString("utf8"));
    if (!record(value)) throw new Error("Invalid settings object");
    return value;
  };
  try {
    const legacy = parse(files[0], { version: 1 });
    if (
      legacy.version !== 1 ||
      (legacy.apiKey !== undefined && typeof legacy.apiKey !== "string")
    )
      throw new Error("Invalid legacy settings");
    directory = await mkdtemp(
      path.join(tmpdir(), "ohmygame-3d-settings-plan-"),
    );
    for (const file of files) {
      const bytes = original.get(file);
      if (bytes === undefined) continue;
      const location = path.join(directory, file);
      await mkdir(path.dirname(location), { recursive: true, mode: 0o700 });
      await writeFile(location, bytes, { mode: 0o600 });
    }
    // 重用每个商店的当前剖析器来进行这个精确的快照，而不是第二读的活数据。
    stage = "plugin-settings-unreadable";
    const configuration = new PluginValues(path.join(directory, files[1]));
    await configuration.load();
    if (configuration.readOnly) throw new Error("Invalid plugin settings");
    stage = "model-preferences-unreadable";
    const preferences = new ProviderModelSettingsStore(directory, directory);
    await preferences.load();
    stage = "plugin-models-unreadable";
    const choices = new PluginMediaModelChoices(directory);
    const choice = await choices.get(target, "3d");
    const preferenceData = parse(files[2], { version: 1, hidden: {} });
    const originalChoices = parse(files[3], { version: 2, providers: {} });
    const rawChoice = originalChoices.providers[target]?.["3d"];
    const storedKey = configuration.storedSecret(pluginId, "apiKey");
    report.key = keyAction(legacy.apiKey, storedKey.value, storedKey.occupied);
    if (report.key === "invalid" || report.key === "conflict")
      report.blockers.push(`key-${report.key}`);
    const sourceVisibility = preferences.providerVisibility(provider);
    if (provider === "hyper3d") {
      // 本地自有钥匙和自由云请求先前共享了两个开关。在新开关独立之前，保留其有效状态。
      const cloudEnabled = preferences.isEnabled("cloud-hyper3d");
      sourceVisibility.enabled &&= cloudEnabled;
      sourceVisibility.configured ||= !cloudEnabled;
    }
    const targetVisibility = preferences.providerVisibility(target);
    const targetHidden = [...targetVisibility.hiddenModelIds, ...choice.hidden];
    const targetConfigured =
      targetVisibility.configured || rawChoice !== undefined;
    if (
      targetConfigured &&
      (!sameIds(sourceVisibility.hiddenModelIds, targetHidden) ||
        sourceVisibility.enabled !== targetVisibility.enabled)
    )
      report.blockers.push("visibility-conflict");

    const definitions = structuredClone(choice.definitions ?? []);
    const sourceDefinitions = preferences.models3D(provider);
    const rawDefinitions: Json[] =
      preferenceData.nativeModels3D?.[provider] ?? [];
    const modelIds = new Set(models.map((model) => model.id));
    const references = new Map(
      models.map(({ id, operations }) => [id, { id, operations: [...operations] }]),
    );
    stage = "unsupported-model-definition";
    for (const raw of rawDefinitions) {
      // 不要默默地放下新的行为字段，同时将它转换成不同的合同。
      if (
        Object.keys(raw).some(
          (key) => !["id", "name", "settings"].includes(key),
        ) ||
        Object.keys(raw.settings).some(
          (key) =>
            ![
              "protocol",
              "baseUrl",
              "operation",
              "operations",
              "modelType",
              "maxReferenceImages",
              "polycount",
              "supportsTexture",
              "supportsPbr",
              "defaults",
            ].includes(key),
        ) ||
        Object.keys(raw.settings.polycount).some(
          (key) => !["min", "max", "default", "presets"].includes(key),
        ) ||
        Object.keys(raw.settings.defaults ?? {}).some(
          (key) => !["texture", "pbr"].includes(key),
        )
      ) {
        report.blockers.push("unsupported-model-definition");
        continue;
      }
      const definition = sourceDefinitions.find(
        (model) => model.id === raw.id.trim(),
      )!;
      const converted = pluginModel3DDefinition(provider, definition);
      if (converted.id === processingId) {
        report.blockers.push("processing-model-conflict");
        continue;
      }
      const preset = models.find((model) => model.id === converted.id);
      // 一个新的本地预设需要审查插件，而不是默默地使其习惯化。
      if (model3DPreset(provider, converted.id) && !preset) {
        report.blockers.push("unsupported-model-definition");
        continue;
      }
      const existing =
        definitions.find((entry) => entry.model.id === converted.id)?.model ??
        choice.added.find((entry) => entry.id === converted.id);
      if (existing) {
        if (!sameModel(existing, converted))
          report.blockers.push("model-definition-conflict");
      } else if (!preset || !sameModel(preset, converted)) {
        definitions.push({
          custom: !preset,
          model: { ...structuredClone(preset ?? {}), ...converted },
        });
        counts.definitions++;
      }
      modelIds.add(converted.id);
      references.set(converted.id, { id: converted.id, operations: [...converted.operations] });
    }
    const currentDefault = preferenceData.defaultModel3D;
    if (
      currentDefault?.provider === provider &&
      !modelIds.has(currentDefault.id)
    )
      report.blockers.push("default-model-unsupported");
    report.blockers = [...new Set(report.blockers)];
    if (report.blockers.length) return { report, changes, counts };

    stage = "proposal-validation-failed";
    const configData = parse(files[1], { version: 1, plugins: {} });
    if (report.key === "copy") {
      configData.plugins[pluginId] = {
        ...configData.plugins[pluginId],
        apiKey: { type: "secret", value: legacy.apiKey },
      };
      counts.keys++;
    }
    if (provider === "hyper3d" && !sourceVisibility.enabled && preferences.isEnabled("cloud-hyper3d")) {
      preferenceData.disabled = [...(preferenceData.disabled ?? []), "cloud-hyper3d"];
      counts.providerPreferences++;
    }
    if (!targetConfigured && sourceVisibility.configured) {
      if (!sourceVisibility.enabled)
        preferenceData.disabled = [...(preferenceData.disabled ?? []), target];
      counts.providerPreferences++;
    }
    if (currentDefault?.provider === provider) {
      preferenceData.defaultModel3D = { ...currentDefault, provider: target };
      counts.defaultModel3D = true;
    }
    const needsChoice =
      counts.definitions > 0 ||
      (!targetConfigured && sourceVisibility.configured);
    if (needsChoice)
      await choices.update(target, "3d", (before) => ({
        ...before,
        definitions,
        hidden: targetConfigured
          ? before.hidden
          : [...sourceVisibility.hiddenModelIds],
      }));
    const add = (file: SettingsFile, before: Json, after: Json) => {
      if (!isDeepStrictEqual(before, after))
        changes.set(file, Buffer.from(`${JSON.stringify(after, null, 2)}\n`));
    };
    add(files[1], parse(files[1], { version: 1, plugins: {} }), configData);
    add(files[2], parse(files[2], { version: 1, hidden: {} }), preferenceData);
    const modelBytes = await readFile(path.join(directory, files[3])).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    );
    if (!equal(original.get(files[3]), modelBytes))
      changes.set(files[3], modelBytes);
    counts.modelStoreUpgrade =
      originalChoices.version === 1 && modelBytes !== undefined;
    // 在公布提案之前，精确地验证计划字节与拥有的商店。
    for (const [file, bytes] of changes)
      if (bytes) {
        await mkdir(path.dirname(path.join(directory, file)), {
          recursive: true,
          mode: 0o700,
        });
        await writeFile(path.join(directory, file), bytes, { mode: 0o600 });
      }
    await configuration.load();
    if (configuration.readOnly) throw new Error("Invalid target configuration");
    await preferences.load();
    await new PluginMediaModelChoices(directory).get(target, "3d");
    return { report, changes, counts, references: [...references.values()], recovery: {
      models: sourceDefinitions.map(({ id, settings }) => ({ id, settings: structuredClone(settings) })),
      processing: { id: "connection", settings: structuredClone(MODEL_3D_PRESETS[provider][0]!.settings) },
    } };
  } catch {
    report.blockers = [...new Set([...report.blockers, stage])];
    return { report, changes: new Map() as Snapshot<SettingsFile>, counts };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
