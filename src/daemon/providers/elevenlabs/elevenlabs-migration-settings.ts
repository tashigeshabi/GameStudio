import {
  inspectMediaMigration,
  type MediaMigrationMapping,
} from "@/daemon/modules/media/media-migration-inspection.js";
import { proposeMediaSettings } from "@/daemon/modules/media/media-settings-proposal.js";
import type { Snapshot } from "./elevenlabs-settings-snapshot.js";
import { ElevenLabsSettingsStore } from "./elevenlabs-settings.js";

// 已审查 Beta 01.0 身份；未来的模型需要单独进行兼容性审查。
export const ELEVENLABS_MIGRATION_MAPPINGS = [
  {
    source: "elevenlabs",
    target: "plugin.ohmygame.elevenlabs.elevenlabs",
    field: "apiKey",
    sourceField: "apiKey",
    audioModels: [
      { id: "eleven_v4", kinds: ["speech"] },
      { id: "eleven_flash_v2_5", kinds: ["speech"] },
      { id: "eleven_text_to_sound_v3", kinds: ["sound-effect"] },
      { id: "eleven_text_to_sound_v2", kinds: ["sound-effect"] },
      { id: "music_v2_5", kinds: ["music"] },
      { id: "music_v1", kinds: ["music"] },
      { id: "scribe_v2", kinds: [] },
    ],
  },
] as const satisfies readonly (MediaMigrationMapping<"elevenlabs"> & {
  sourceField: string;
})[];

/** 只读：没有安装，设置写，模型重映或供应商请求。 */
export function inspectElevenLabsMigration(directory: string) {
  return inspectMediaMigration(
    directory,
    "ohmygame/elevenlabs",
    new ElevenLabsSettingsStore(directory),
    ELEVENLABS_MIGRATION_MAPPINGS,
  );
}

/** 由所检查的精确快照构成；采用它是一种单独的有戒备的交易。 */
export function proposeElevenLabsSettings(
  original: Snapshot,
  inspected: Awaited<ReturnType<typeof inspectElevenLabsMigration>>,
) {
  const proposal = proposeMediaSettings(
    original,
    inspected,
    "elevenlabs.json",
    "ohmygame/elevenlabs",
    ELEVENLABS_MIGRATION_MAPPINGS,
  );
  const bytes =
    proposal.changes.get("model-visibility.json") ??
    original.get("model-visibility.json");
  const preferences = bytes
    ? JSON.parse(bytes.toString("utf8"))
    : { version: 1, hidden: {} };
  const before = JSON.stringify(preferences);
  const counts = {
    ...proposal.counts,
    defaultSpeechModel: false,
    defaultSoundEffectModel: false,
    defaultMusicModel: false,
  };
  for (const [kind, field] of [
    ["speech", "defaultSpeechModel"],
    ["sound-effect", "defaultSoundEffectModel"],
    ["music", "defaultMusicModel"],
  ] as const) {
    const mapped = inspected.defaultAudioModels?.[kind];
    if (mapped?.action !== "map") continue;
    // 在每个保存的引用上保留未知字段；只有提供者更改。
    preferences[field] = { ...preferences[field], provider: mapped.target };
    counts[field] = true;
  }
  if (JSON.stringify(preferences) !== before)
    proposal.changes.set(
      "model-visibility.json",
      Buffer.from(`${JSON.stringify(preferences, null, 2)}\n`),
    );
  return { changes: proposal.changes, counts };
}
