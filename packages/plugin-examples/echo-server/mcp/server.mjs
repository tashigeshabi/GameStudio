// 一个本地的 MCP 服务器在 stdio 之上：每行一个 JSON - RPC 消息。 OhMyGame 当智能体首先需要其工具之一时启动，并且只向智能体列出显示名称的工具。
import { createInterface } from "node:readline";

const tools = [
  {
    name: "echo",
    description: "Says back what it was given. Replace it with what the server does.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
];

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

function answer(method, params) {
  if (method === "initialize")
    return { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "server", version: "0.1.0" } };
  if (method === "tools/list") return { tools };
  if (method === "tools/call" && params?.name === "echo") return { content: [{ type: "text", text: String(params.arguments?.text ?? "") }] };
  throw Object.assign(new Error(`Unknown method ${method}`), { code: -32601 });
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { id, method, params } = JSON.parse(line);
  // 通知没有身份证明，也没有得到答复。
  if (id === undefined) continue;
  try {
    send({ id, result: answer(method, params) });
  } catch (error) {
    send({ id, error: { code: error.code ?? -32603, message: error.message } });
  }
}
