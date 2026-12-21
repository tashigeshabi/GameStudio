// 在 OhMyGame 的扩展主机中运行，每个项目的节点进程。只有工具和命令可以注册。
export function activate(context) {
  context.registerTool("hello", async (input, options) => {
    options.progress("Saying hello…");
    return { text: `Hello, ${input.name ?? "there"}, from ${context.project?.folder ?? "OhMyGame"}` };
  });
  context.registerCommand("hello", async () => ({ text: `Hello from ${context.project?.folder ?? "OhMyGame"}` }));
}
