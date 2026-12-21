import type {
  Adapter,
  Definition,
  Port,
} from "../../../shared/workflow/graph.js";

const node = (
  type: string,
  title: string,
  inputs: Definition["inputs"],
  output: Port,
  effect?: Definition["effect"],
): Definition => ({ type, title, version: 1, inputs, output, effect });

export const adapters: Adapter[] = [
  {
    id: "canvas",
    kind: "canvas",
    nodes: ["image", "video", "audio", "model-3d", "animate-3d", "plugin"].map(
      (key, i) =>
        node(
          "canvas." + key,
          [
            "图片生成",
            "视频生成",
            "音频生成",
            "三维建模",
            "角色动画",
            "插件执行",
          ][i]!,
          { sources: { type: "media", multiple: true, optional: true } },
          { type: "media" },
          "write",
        ),
    ),
  },
  {
    id: "blender",
    kind: "tool",
    nodes: [
      node("blender.detect", "检查 Blender", {}, { type: "result" }),
      node(
        "blender.convert",
        "Blender 模型转换",
        { models: { type: "model3d", format: "glb" } },
        { type: "model3d", format: "fbx" },
        "write",
      ),
    ],
  },
  {
    id: "unreal",
    kind: "engine",
    nodes: [
      node("unreal.detect", "检查 UE 工程与版本", {}, { type: "result" }),
      node(
        "unreal.sources",
        "读取场景素材",
        {},
        { type: "model3d", format: "glb" },
      ),
      node(
        "unreal.place",
        "导入并布置关卡",
        { models: { type: "model3d", format: "fbx" } },
        { type: "level", format: "umap" },
        "write",
      ),
      node(
        "unreal.verify",
        "验证关卡",
        { level: { type: "level", format: "umap" } },
        { type: "verified-level" },
      ),
      node(
        "unreal.play",
        "试运行",
        { level: { type: "verified-level" } },
        { type: "result" },
      ),
      node("unreal.open", "打开 UE", {}, { type: "result" }, "editor"),
      node("unreal.undo", "撤销场景搭建", {}, { type: "result" }, "write"),
    ],
  },
  {
    id: "wechat",
    kind: "platform",
    nodes: [
      node(
        "wechat.resolve",
        "识别微信工程",
        {},
        { type: "artifact", format: "wechat-game" },
      ),
      ...(["check", "open", "upload"] as const).map((key, i) =>
        node(
          "wechat." + key,
          ["微信本地检查", "打开微信开发者工具", "上传开发版"][i]!,
          { game: { type: "artifact", format: "wechat-game" } },
          { type: "result" },
          key === "upload" ? "publish" : key === "open" ? "editor" : undefined,
        ),
      ),
    ],
  },
];
