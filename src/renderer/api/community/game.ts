import type {
  CommunityGamesQuery,
  CommunityProfile,
  CommunityAuthor,
  CommunityGameStats,
  CommunityCommentPage,
  CreateCommunityCommentResult,
  GameNameAvailability,
} from "@/shared/contracts/publish-v1.js";
import type { CommunityGame } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

export async function listExploreGames(accessToken?: string, options: CommunityGamesQuery = {}): Promise<CommunityGame[]> {
  const query = new URLSearchParams({ metrics: "true" });
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.excludeGameId) query.set("excludeGameId", options.excludeGameId);
  return request(`/community/games?${query}`, { headers: communityHeaders(accessToken) });
}

export async function getExploreGame(gameId: string, accessToken?: string): Promise<CommunityGame> {
  return request(`/community/games/${encodeURIComponent(gameId)}?metrics=true`, { headers: communityHeaders(accessToken) });
}

export async function getExploreGameCover(gameId: string, deploymentId: string, accessToken?: string): Promise<Blob | undefined> {
  const response = await fetch(apiUrl(
    `/community/games/${encodeURIComponent(gameId)}/deployments/${encodeURIComponent(deploymentId)}/cover`,
  ), { headers: { ...runtimeHeaders(), ...communityHeaders(accessToken) } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export function getCommunityProfile(authorId: string, accessToken?: string): Promise<CommunityProfile> {
  return request(`/community/authors/${encodeURIComponent(authorId)}`, { headers: communityHeaders(accessToken) });
}

export function getAccountProfile(accessToken: string): Promise<CommunityAuthor> {
  return request("/account/profile", { headers: communityHeaders(accessToken) });
}

export function renameAccount(accessToken: string, displayName: string): Promise<CommunityAuthor> {
  return request("/account/profile", { method: "PATCH", headers: communityHeaders(accessToken), body: JSON.stringify({ displayName }) });
}

export function getMyCommunityGames(accessToken: string): Promise<CommunityProfile> {
  return request("/community/me/games", { headers: communityHeaders(accessToken) });
}

export function setCommunityLike(gameId: string, accessToken: string | undefined, liked: boolean): Promise<CommunityGameStats> {
  return request(`/community/games/${encodeURIComponent(gameId)}/like`, { method: "PUT", body: JSON.stringify({ accessToken, liked }) });
}

export function getCommunityComments(gameId: string, cursor?: string): Promise<CommunityCommentPage> {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
  return request(`/community/games/${encodeURIComponent(gameId)}/comments${query}`);
}

export function addCommunityComment(gameId: string, accessToken: string, body: string): Promise<CreateCommunityCommentResult> {
  return request(`/community/games/${encodeURIComponent(gameId)}/comments`, { method: "POST", body: JSON.stringify({ accessToken, body }) });
}

export function deleteCommunityComment(commentId: string, accessToken: string): Promise<void> {
  return request(`/community/comments/${encodeURIComponent(commentId)}`, { method: "DELETE", body: JSON.stringify({ accessToken }) });
}

export function unpublishCommunityGame(gameId: string, accessToken: string): Promise<void> {
  return request(`/community/games/${encodeURIComponent(gameId)}`, { method: "DELETE", body: JSON.stringify({ accessToken }) });
}

export function updateCommunityGame(gameId: string, accessToken: string, metadata: { title: string; description: string }): Promise<Pick<CommunityGame, "title" | "description">> {
  return request(`/community/games/${encodeURIComponent(gameId)}`, { method: "PUT", body: JSON.stringify({ accessToken, ...metadata }) });
}

/** 重命名已出版的游戏页面；发布它的项目学习新地址。 */
export function setCommunityGameName(gameId: string, accessToken: string, name: string): Promise<{ name?: string; pageUrl?: string }> {
  return request(`/community/games/${encodeURIComponent(gameId)}/name`, { method: "PUT", body: JSON.stringify({ accessToken, name }) });
}

export function communityGameNameAvailability(name: string, gameId: string, accessToken: string): Promise<GameNameAvailability> {
  return request(`/community/game-names/${encodeURIComponent(name)}?${new URLSearchParams({ gameId })}`, { headers: communityHeaders(accessToken) });
}

function communityHeaders(accessToken?: string): Record<string, string> {
  return accessToken ? { "x-publish-access-token": accessToken } : {};
}
