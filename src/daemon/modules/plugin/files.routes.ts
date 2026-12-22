import { type ProjectState } from "@/shared/contracts/contracts.js";
import { ProjectAssetError } from "@/daemon/modules/project/project.service.js";
import { createPluginFolder, deletePluginFile, listPluginFiles, movePluginFile, openPluginFile, PLUGIN_FILE_MAX_BYTES, PluginFileError, writablePath, writePluginFile } from "./plugin-files.js";
import { isOwned, ProjectIdle } from "./plugin-pending-writes.js";
import { PluginChangeError } from "./plugin-writes.js";
import { WorkspaceError } from "@/daemon/modules/project/workspace.js";
import { type PluginFileParams } from "./plugin-file.types.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "pluginFileBase" | "pagePluginFiles" | "pendingWrites" | "pageTools" | "pluginWrites"
>;

export function registerPluginFilesRoutes(app: FastifyInstance, services: Dependencies) {
  const { pluginFileBase, pagePluginFiles, pendingWrites, pageTools, pluginWrites } = services;

  const pluginFileReply = (reply: { code(status: number): { send(body: unknown): unknown } }, cause: unknown) => {
    if (cause instanceof PluginFileError || cause instanceof ProjectAssetError) return reply.code(cause.statusCode).send({ error: cause.message });
    if (cause instanceof WorkspaceError) return reply.code(cause.code === "ENOENT" ? 404 : 400).send({ error: cause.message });
    if (cause instanceof PluginChangeError) return reply.code(cause.statusCode).send({ error: cause.message });
    // 文件系统拒绝的就是该页面所要听到的，而不是守护进程失败。它的信息名称路径是在这个计算机上，而一个页面没有业务可言。
    const { code, syscall } = cause as NodeJS.ErrnoException;
    if (code && syscall) {
      const status = ({ EACCES: 403, EPERM: 403, ENOENT: 404, EEXIST: 409, ENOTEMPTY: 409 } as Record<string, number>)[code] ?? 400;
      return reply.code(status).send({ error: status === 403 ? "This file or folder can't be read or changed" : `The file system refused this (${code})` });
    }
    throw cause;
  };
  const NO_PLUGIN_FILES = { error: "This plugin has no such access to this project's files" };
  app.get<{ Params: PluginFileParams; Querystring: { path?: string; recursive?: string } }>(pluginFileBase, async (request, reply) => {
    const found = await pagePluginFiles(request.params, "read");
    if (!found) return reply.code(403).send(NO_PLUGIN_FILES);
    const options = { folder: request.query.path, recursive: request.query.recursive === "true" };
    try {
      if (!pendingWrites.has(found.project, found.id)) return await listPluginFiles(found.root, options);
      // 目前仅等待写入的目录是用于页面的。
      let missing: unknown;
      const listed = await listPluginFiles(found.root, options).catch((cause) => {
        if (!(cause instanceof WorkspaceError && cause.code === "ENOENT")) throw cause;
        missing = cause;
        return { entries: [], truncated: false };
      });
      const merged = pendingWrites.list(found.project, found.id, listed, options);
      if (missing && !merged.entries.length) throw missing;
      return merged;
    } catch (cause) {
      return pluginFileReply(reply, cause);
    }
  });
  app.get<{ Params: PluginFileParams; Querystring: { path?: string } }>(`${pluginFileBase}/content`, async (request, reply) => {
    const found = await pagePluginFiles(request.params, "read");
    if (!found) return reply.code(403).send(NO_PLUGIN_FILES);
    if (!request.query.path) return reply.code(400).send({ error: "File path is required" });
    try {
      const waiting = await pendingWrites.read(found.project, found.id, request.query.path);
      if (waiting === "deleted") throw new WorkspaceError("File not found", "ENOENT");
      const file = waiting ?? await openPluginFile(found.root, request.query.path);
      return reply
        .type(file.contentType)
        .header("content-length", file.size)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .send(file.stream());
    } catch (cause) {
      return pluginFileReply(reply, cause);
    }
  });
  /** 运行页面对项目文件的更改，以作为个人可以撤销的更改。 */
  const changePluginFiles = async <T>(
    { params, headers }: { params: PluginFileParams; headers: Record<string, string | string[] | undefined> },
    reply: { code(status: number): { send(body: unknown): unknown } },
    title: string,
    action: string,
    /** `snapshotRoot` 是当页面文件是项目的目录时设定的，它能抓取整个。 */
    operation: (root: string, snapshotRoot?: string) => Promise<T>,
    /** 其路径会改变，以及它如何等待当项目繁忙。 */
    changes?: { paths: string[]; stage: (project: ProjectState, plugin: string) => Promise<T> },
  ) => {
    const found = await pagePluginFiles(params, "write");
    if (!found) return reply.code(403).send(NO_PLUGIN_FILES);
    try {
      // 其工具运行时，面板的更改是调用器的更改，作为本地工具的更改是：智能体的转动，外部智能体的更改或命令的，它持有工作区并记录它们。窗口将面板命名为一个变化来自。
      const panel = headers["x-plugin-panel"];
      if (typeof panel === "string" && pageTools.running(found.project.id, found.id, panel)) {
        // 插件留下的等待首先，在同一变化中，所以它从不降落在后面。
        await pendingWrites.land(found.project, found.id);
        return { value: await operation(found.root, found.root === found.project.workspacePath ? undefined : found.project.workspacePath) };
      }
      // 当一个智能体工作时，对插件自己目录的更改会等待完成。
      if (changes?.stage && found.owned.length && pluginWrites.busy(found.project) && changes.paths.map(writablePath).every((file) => isOwned(file, found.owned))) {
        try {
          return { value: await changes.stage(found.project, found.id) };
        } catch (cause) {
          // 智能体完成的同时，所以它现在，等待之后。
          if (!(cause instanceof ProjectIdle)) throw cause;
        }
      }
      // 何物先待地，故此后传。
      await pendingWrites.flush(found.project, found.id);
      // 即位，作为智能体编辑是：页面遵循自己的文件，所以工作区不在其下方重新加载，这样会关闭中保存的页面。
      const { result } = await pluginWrites.run(found.project, { plugin: found.id, action: `files:${action}`, title, inPlace: true }, () => operation(found.root, found.root === found.project.workspacePath ? undefined : found.project.workspacePath));
      return { value: result };
    } catch (cause) {
      return pluginFileReply(reply, cause);
    }
  };
  app.put<{ Params: PluginFileParams; Querystring: { path?: string }; Body: Buffer | undefined }>(`${pluginFileBase}/content`, { bodyLimit: PLUGIN_FILE_MAX_BYTES }, async (request, reply) => {
    const { path: filePath } = request.query;
    if (!filePath) return reply.code(400).send({ error: "File path is required" });
    const contents = request.body ?? Buffer.alloc(0);
    if (!Buffer.isBuffer(contents)) return reply.code(415).send({ error: "Send the file as application/octet-stream" });
    return changePluginFiles(request, reply, `Write ${filePath}`, "write", (root, snapshot) => writePluginFile(root, filePath, contents, snapshot), {
      paths: [filePath],
      stage: (project, plugin) => pendingWrites.stageWrite(project, plugin, filePath, contents),
    });
  });
  app.post<{ Params: PluginFileParams; Body: { path: string } }>(`${pluginFileBase}/folder`, {
    schema: { body: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 1000 } } } },
  }, async (request, reply) =>
    changePluginFiles(request, reply, `Create ${request.body.path}`, "create-folder", (root, snapshot) => createPluginFolder(root, request.body.path, snapshot)));
  app.post<{ Params: PluginFileParams; Body: { from: string; to: string } }>(`${pluginFileBase}/move`, {
    schema: { body: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: { type: "string", minLength: 1, maxLength: 1000 }, to: { type: "string", minLength: 1, maxLength: 1000 } } } },
  }, async (request, reply) =>
    changePluginFiles(request, reply, `Move ${request.body.from} to ${request.body.to}`, "move", (root, snapshot) => movePluginFile(root, request.body.from, request.body.to, snapshot)));
  app.delete<{ Params: PluginFileParams; Querystring: { path?: string } }>(pluginFileBase, async (request, reply) => {
    const { path: filePath } = request.query;
    if (!filePath) return reply.code(400).send({ error: "File path is required" });
    return changePluginFiles(request, reply, `Delete ${filePath}`, "delete", async (root, snapshot) => { await deletePluginFile(root, filePath, snapshot); return null; }, {
      paths: [filePath],
      stage: async (project, plugin) => { await pendingWrites.stageDelete(project, plugin, filePath); return null; },
    });
  });
}
