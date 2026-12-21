import { createClient } from "@supabase/supabase-js";

/** 为编辑器共享 OAuth 项目和浏览器会话，并发布游戏。 */
export function createSupabaseClient(
  configuredUrl = import.meta.env.VITE_SUPABASE_URL,
  configuredKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
): ReturnType<typeof createClient> | undefined {
  const url = configuredUrl?.trim();
  const key = configuredKey?.trim();
  if (!url || !key) return undefined;
  return createClient(url, key, { auth: { flowType: "pkce" } });
}
