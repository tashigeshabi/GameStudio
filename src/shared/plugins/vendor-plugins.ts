/**
 * 内建的供应商连接，其供应商现在作为正式插件，由内建供应商的代号。Hyper3D 仍然使用：其条目还持有 OhMyGame 的免费每日津贴。 `test/vendor-plugins.test.ts` 对照已审查的迁移包检查这些内容。
 */
export const VENDOR_PLUGINS: Readonly<Record<string, string>> = {
  meshy: "ohmygame/meshy",
  tripo: "ohmygame/tripo",
  "minimax-video-cn": "ohmygame/minimax",
  "minimax-video-global": "ohmygame/minimax",
  "volcengine-ark": "ohmygame/seedance",
  "byteplus-modelark": "ohmygame/seedance",
  "volcengine-tts": "ohmygame/doubao-voice",
  elevenlabs: "ohmygame/elevenlabs",
};
