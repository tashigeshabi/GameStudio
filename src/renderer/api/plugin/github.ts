import { request } from "@/renderer/api/core/request.js";
import { pluginPath } from "@/renderer/api/plugin/path.js";

/** 插件构建器所出版的 GitHub 账户。 */
export function readGitHubAccount(): Promise<import("@/shared/plugins/plugin-setup.js").GitHubAccountView> {
  return request("/github/account");
}

/** 启动 GitHub 设备流：人物输入它给出的代码，以 GitHub。 */
export function signInToGitHub(): Promise<import("@/shared/plugins/plugin-setup.js").GitHubAccountView> {
  return request("/github/account/sign-in", { method: "POST" });
}

export function signOutOfGitHub(): Promise<void> {
  return request("/github/account", { method: "DELETE" });
}

/** 将插件构建器中制作的插件作为已签名的 GitHub 账户发布。 */
export function publishStorePluginToGitHub(id: string): Promise<import("@/shared/plugins/plugin-setup.js").GitHubPublished> {
  return request(`/plugin-store/${pluginPath(id)}/publish-github`, { method: "POST" });
}
