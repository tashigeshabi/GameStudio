import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  PLUGIN_ICON_MEDIA_TYPES,
  PLUGIN_ICON_MAX_BYTES,
  PLUGIN_ICON_MAX_DIMENSION,
} from "../../../shared/plugins/plugin-icons.js";
import { PLUGIN_SCREENSHOT_MAX_BYTES } from "../../../shared/plugins/plugin-manifest.js";
import { isPluginIcon, type PluginIcon } from "../../../shared/plugins/plugins.js";
import { sniffImageType } from "../media/image-format.js";
import { validatePluginSvg } from "./plugin-svg.js";

// 内容缓存验证成功。读取仍然检查路径和当前字节。
const validatedIcons = new Set<string>();
const VALIDATED_ICON_CACHE_LIMIT = 128;

export async function validatePluginIconImage(
  bytes: Buffer,
  expected?: string,
) {
  if (!bytes.length || bytes.length > PLUGIN_ICON_MAX_BYTES)
    throw new Error("Plugin icons must be between 1 byte and 1 MB");
  const mediaType = sniffImageType(bytes) ?? "image/svg+xml";
  if (
    (mediaType !== "image/png" &&
      mediaType !== "image/webp" &&
      mediaType !== "image/svg+xml") ||
    (expected && mediaType !== expected)
  )
    throw new Error("Choose a PNG, WebP, or static SVG plugin icon");
  const revision = createHash("sha256").update(bytes).digest("hex");
  const { PhotonImage } = await import("@silvia-odwyer/photon-node");
  if (!validatedIcons.has(revision)) {
    if (mediaType === "image/svg+xml") {
      validatePluginSvg(bytes);
    } else {
      let image: InstanceType<typeof PhotonImage> | undefined;
      try {
        image = PhotonImage.new_from_byteslice(bytes);
        if (
          !image.get_width() ||
          !image.get_height() ||
          image.get_width() > PLUGIN_ICON_MAX_DIMENSION ||
          image.get_height() > PLUGIN_ICON_MAX_DIMENSION
        )
          throw new Error("Plugin icons must be at most 2048 × 2048 pixels");
      } catch (cause) {
        throw new Error(
          cause instanceof Error
            ? cause.message
            : "The plugin icon could not be decoded",
        );
      } finally {
        image?.free();
      }
    }
    validatedIcons.add(revision);
    if (validatedIcons.size > VALIDATED_ICON_CACHE_LIMIT)
      validatedIcons.delete(validatedIcons.values().next().value!);
  }
  return { bytes, mediaType, revision };
}

/** `./relative` 的套件内一个普通文件，无法连接到。 */
async function packageFile(root: string, relative: string, maxBytes: number): Promise<Buffer> {
  const packageRoot = await realpath(root);
  let target = packageRoot;
  for (const part of relative.slice(2).split("/")) {
    target = path.join(target, part);
    const info = await lstat(target);
    if (info.isSymbolicLink())
      throw new Error("Plugin images must not contain symbolic links");
  }
  const inside = path.relative(packageRoot, await realpath(target));
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside))
    throw new Error("Plugin image must be inside its package");
  const info = await lstat(target);
  if (!info.isFile() || info.size > maxBytes)
    throw new Error(`Plugin images must be files up to ${maxBytes / 1024 / 1024} MB`);
  return readFile(target);
}

export async function readPluginIconAsset(
  root: string,
  icon: PluginIcon | undefined,
) {
  if (icon?.type !== "asset") return undefined;
  if (!isPluginIcon(icon)) throw new Error("Invalid plugin icon path");
  return validatePluginIconImage(
    await packageFile(root, icon.path, PLUGIN_ICON_MAX_BYTES),
    PLUGIN_ICON_MEDIA_TYPES[
      path.extname(icon.path).slice(1) as keyof typeof PLUGIN_ICON_MEDIA_TYPES
    ],
  );
}

/** 截图或项目类型覆盖了显示名称：一个 PNG， JPEG 或 WebP，以它的字节表示。 SVG 不是一个，所以它里没有运行。 */
export async function readPluginScreenshot(root: string, relative: string) {
  const bytes = await packageFile(root, relative, PLUGIN_SCREENSHOT_MAX_BYTES);
  const mediaType = sniffImageType(bytes);
  if (!mediaType) throw new Error("Plugin screenshots must be PNG, JPEG or WebP");
  return { bytes, mediaType, revision: createHash("sha256").update(bytes).digest("hex") };
}

export function registerPluginIconRoutes(
  app: FastifyInstance,
  readIcon: (id: string) => ReturnType<typeof readPluginIconAsset>,
  readScreenshot: (id: string, index: number) => Promise<Awaited<ReturnType<typeof readPluginScreenshot>> | undefined>,
  readProviderIcon: (providerId: string) => Promise<Awaited<ReturnType<typeof readPluginIconAsset>> | undefined> = async () => undefined,
  readAgentIcon: (agentId: string) => Promise<Awaited<ReturnType<typeof readPluginIconAsset>> | undefined> = async () => undefined,
  readTypeCover: (id: string, typeId: string) => Promise<Awaited<ReturnType<typeof readPluginScreenshot>> | undefined> = async () => undefined,
) {
  app.get<{ Params: { pluginId: string; typeId: string } }>(
    "/plugins/:pluginId/project-types/:typeId/cover",
    async (request, reply) => {
      try {
        const image = await readTypeCover(request.params.pluginId, request.params.typeId);
        if (!image) return reply.code(404).send({ error: "Project type cover not found" });
        return sendImage(request.headers["if-none-match"], reply, image);
      } catch {
        return reply.code(404).send({ error: "Project type cover not found" });
      }
    },
  );
  app.get<{ Params: { agentId: string } }>(
    "/plugin-agents/:agentId/icon",
    async (request, reply) => {
      try {
        const image = await readAgentIcon(request.params.agentId);
        if (!image) return reply.code(404).send({ error: "Agent icon not found" });
        return sendImage(request.headers["if-none-match"], reply, image);
      } catch {
        return reply.code(404).send({ error: "Agent icon not found" });
      }
    },
  );
  app.get<{ Params: { providerId: string } }>(
    "/plugin-providers/:providerId/icon",
    async (request, reply) => {
      try {
        const image = await readProviderIcon(request.params.providerId);
        if (!image) return reply.code(404).send({ error: "Provider icon not found" });
        return sendImage(request.headers["if-none-match"], reply, image);
      } catch {
        return reply.code(404).send({ error: "Provider icon not found" });
      }
    },
  );
  app.get<{ Params: { pluginId: string; index: string } }>(
    "/plugins/:pluginId/screenshots/:index",
    async (request, reply) => {
      try {
        const index = /^\d{1,2}$/.test(request.params.index) ? Number(request.params.index) : -1;
        const image = index < 0 ? undefined : await readScreenshot(request.params.pluginId, index);
        if (!image) return reply.code(404).send({ error: "Plugin screenshot not found" });
        return sendImage(request.headers["if-none-match"], reply, image);
      } catch {
        return reply.code(404).send({ error: "Plugin screenshot not found" });
      }
    },
  );
  app.get<{ Params: { pluginId: string } }>(
    "/plugins/:pluginId/icon",
    async (request, reply) => {
      try {
        const image = await readIcon(request.params.pluginId);
        if (!image)
          return reply.code(404).send({ error: "Plugin icon not found" });
        return sendImage(request.headers["if-none-match"], reply, image);
      } catch {
        return reply.code(404).send({ error: "Plugin icon not found" });
      }
    },
  );
}

function sendImage(
  ifNoneMatch: string | undefined,
  reply: FastifyReply,
  image: { bytes: Buffer; mediaType: string; revision: string },
) {
  const etag = `"${image.revision}"`;
  reply
    .header("Cache-Control", "private, no-cache")
    .header("ETag", etag)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .type(image.mediaType);
  if (
    ifNoneMatch
      ?.split(",")
      .some((tag) => [etag, `W/${etag}`, "*"].includes(tag.trim()))
  )
    return reply.code(304).send();
  return reply.send(image.bytes);
}
