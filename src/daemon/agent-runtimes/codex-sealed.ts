/**
 * Codex 的特性给出线索工具或运行人物自己的代码：shell，代码模式，子代理，插件和应用，浏览器和计算机使用，图像查看，工作树和钩子。 Codex 忽略了它不知道的名字。
 */
const TOOL_FEATURES = [
  "shell_tool", "unified_exec", "shell_snapshot", "multi_agent", "code_mode", "code_mode_host", "plugins", "apps",
  "remote_plugin", "browser_use", "browser_use_external",
  "browser_use_full_cdp_access", "in_app_browser", "computer_use",
  "in_app_local_automation", "view_image", "worktrees", "goals", "hooks",
  "sleep_tool", "tool_suggest", "skill_search", "skill_mcp_dependency_install",
  "workspace_dependencies",
];

/**
 * Codex 设置一个可能不使用 Codex 自身工具的线程：它没有工具特性，网络搜索或 MCP 服务器，没有项目 AGENTS.md。只有该线程开始的动态工具是剩余工具。 `$CODEX_HOME/AGENTS.md` 仍然适用；没有设置它。
 */
export function sealedCodexConfig(
  configured: Record<string, unknown> | undefined,
  { imageGeneration = false }: { imageGeneration?: boolean } = {},
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    ...Object.fromEntries(TOOL_FEATURES.map((name) => [`features.${name}`, false])),
    "features.image_generation": imageGeneration,
    // 较新的 Codex 中的一个表格，其中不读取一个平原 false。
    "features.multi_agent_v2.enabled": false,
    "agents_md.max_total": 0,
    "skills.include_instructions": false,
    developer_instructions: "",
    web_search: "disabled",
    notify: [],
    project_root_markers: [],
  };
  const servers = configured?.mcp_servers;
  if (servers && typeof servers === "object" && !Array.isArray(servers))
    for (const name of Object.keys(servers))
      config[`mcp_servers.${name}.enabled`] = false;
  return config;
}
