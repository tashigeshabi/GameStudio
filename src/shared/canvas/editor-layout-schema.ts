/** JSON Schema 用于持续 editor/layout.json 文件。 Graph/layout ID 函证在运行时检查。 */
export const EDITOR_LAYOUT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["version", "nodes", "viewport", "view"],
  properties: {
    version: { const: 1 },
    nodes: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["x", "y"],
        properties: {
          x: { type: "number" },
          y: { type: "number" },
        },
      },
    },
    viewport: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y", "zoom"],
      properties: {
        x: { type: "number" },
        y: { type: "number" },
        zoom: { type: "number", exclusiveMinimum: 0 },
      },
    },
    view: { enum: ["canvas", "code"] },
  },
} as const;
