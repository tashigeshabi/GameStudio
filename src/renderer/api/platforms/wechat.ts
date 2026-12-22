import { request } from "@/renderer/api/core/request.js";

export interface WeChatStatus {
  engine?:string;
  enabled: boolean;
  tools?: boolean;
  appid?: string;
  folder?: string;
  needsBuild?: boolean;
}

export interface WeChatActionRequest {
  action: "check" | "open" | "upload";
  appid?: string;
  version?: string;
}

export interface WeChatActionResult {
  ok: boolean;
  folder?: string;
}

function wechatUrl(projectId: string): string {
  return "/projects/" + encodeURIComponent(projectId) + "/wechat-game";
}

export function getWeChatStatus(projectId: string): Promise<WeChatStatus> {
  return request(wechatUrl(projectId));
}

export function executeWeChatAction(projectId: string, input: WeChatActionRequest): Promise<WeChatActionResult> {
  return request(wechatUrl(projectId), {
    method: "POST",
    body: JSON.stringify(input),
  });
}
