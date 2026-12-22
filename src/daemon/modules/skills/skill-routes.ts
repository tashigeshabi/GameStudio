import type { FastifyInstance, FastifyReply } from "fastify";
import { fileExtension } from "@/shared/media/media-files.js";
import {
  SKILL_ARCHIVE_MAX_BYTES,
  SKILL_NAME_MAX_LENGTH,
  SKILL_NAME_PATTERN,
  type InstallSkillsRequest,
  type SkillScope,
  type SkillUpdate,
} from "@/shared/agent/skills.js";
import { PluginFileError } from "@/daemon/modules/plugin/plugin-files.js";
import { projectFolderKey } from "@/daemon/modules/project/project-plugins.js";
import { SkillLibraryError, type SkillLibrary, type SkillPlace } from "./skill-library.js";
import { SkillMarketError, type SkillMarket } from "./skill-market.js";
import { WorkspaceError } from "@/daemon/modules/project/workspace.js";

/** 文本 a Skill的页面显示的原样：Markdown，脚本和数据。 */
const TEXT_FILES = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".csv", ".py", ".js", ".mjs", ".cjs", ".ts", ".sh", ".gd", ".cs", ".lua", ".html", ".css", ".xml"]);

const name = { type: "string", pattern: SKILL_NAME_PATTERN, maxLength: SKILL_NAME_MAX_LENGTH } as const;
const scope = { type: "string", enum: ["global", "project"] } as const;
const sourceSchema = {
  oneOf: [
    { type: "object", additionalProperties: false, required: ["type", "url"], properties: { type: { const: "github" }, url: { type: "string", minLength: 1, maxLength: 2048 } } },
    { type: "object", additionalProperties: false, required: ["type", "path"], properties: { type: { const: "directory" }, path: { type: "string", minLength: 1, maxLength: 4096 } } },
  ],
} as const;
const skillParams = { type: "object", required: ["scope", "name"], properties: { scope, name } } as const;

/**
 * `/skills`：个人安装的每个项目或一个项目的技能。 `project` 以 id 命名项目。请见 docs/skills.md.
 */
export function registerSkillRoutes(app: FastifyInstance, { library, market, project, projects, leavingEveryProject }: {
  library: SkillLibrary;
  /** 告诉当一个人为每个项目删除一个技能（第一）或移动到一个（一动），所以应用不会带回。 */
  leavingEveryProject?: (name: string) => Promise<void>;
  /** 技能市场，没有市场，它的路线就说它关闭了。 */
  market?: SkillMarket;
  /** 一个项目的目录，以及要写入新 `ohmygame.json` 的类型。 */
  project: (id: string) => { folder: string; initialType: string } | undefined;
  /** 人物项目身份证明，为 `projects=all`。 */
  projects: () => string[];
}) {
  const failed = (reply: FastifyReply, cause: unknown) => {
    if (cause instanceof SkillLibraryError && cause.code) return reply.code(cause.statusCode).send({ error: cause.message, code: cause.code });
    if (cause instanceof SkillLibraryError || cause instanceof PluginFileError || cause instanceof SkillMarketError) return reply.code(cause.statusCode).send({ error: cause.message });
    if (cause instanceof WorkspaceError) return reply.code(cause.code === "ENOENT" ? 404 : 400).send({ error: cause.message });
    // 无法读取的 `ohmygame.json` 从未被写入。
    if (cause instanceof Error && /^ohmygame\.json (?:is invalid|does not exist)/.test(cause.message)) return reply.code(409).send({ error: cause.message });
    throw cause;
  };
  /** 哪里 `scope` 和 `project` 点，与项目的真实目录。 */
  const place = async (scope: SkillScope, id: string | undefined): Promise<SkillPlace> => {
    if (scope === "global") return { scope };
    const found = id ? project(id) : undefined;
    if (!found) throw new SkillLibraryError(id ? "There is no such project." : "Name the project.", id ? 404 : 400);
    return { scope, folder: await projectFolderKey(found.folder) };
  };

  app.get<{ Querystring: { project?: string; projects?: string } }>("/skills", async (request, reply) => {
    try {
      const id = request.query.project;
      if (request.query.projects === "all") {
        const listed = await Promise.all(projects().map(async (each) => {
          const found = project(each);
          // 目录已丢失或无法读取的项目没有要列出的内容。
          const skills = found ? await library.projectSkills(found.folder).catch(() => []) : [];
          return { project: each, skills };
        }));
        return { ...(await library.list()), projects: listed.filter(({ skills }) => skills.length) };
      }
      if (!id) return await library.list();
      const found = project(id);
      if (!found) return reply.code(404).send({ error: "There is no such project." });
      return await library.list(found.folder);
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  app.post<{ Body: InstallSkillsRequest }>("/skills", {
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["source", "scope"],
        properties: {
          source: sourceSchema,
          scope,
          project: { type: "string", minLength: 1 },
          names: { type: "array", items: name, maxItems: 200 },
          replace: { type: "boolean" },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const { source, scope: where, project: id, names, replace } = request.body;
      const result = await library.install(source, await place(where, id), { ...(names ? { names } : {}), ...(replace ? { replace } : {}) });
      return reply.code(201).send(result);
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 源头在安装前会怎么选择。
  app.post<{ Body: Omit<InstallSkillsRequest, "names" | "replace"> }>("/skills/inspect", {
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["source", "scope"],
        properties: { source: sourceSchema, scope, project: { type: "string", minLength: 1 } },
      },
    },
  }, async (request, reply) => {
    try {
      return await library.inspect(request.body.source, await place(request.body.scope, request.body.project));
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 这个人选择的 ZIP 作为请求的体型。
  app.addContentTypeParser("application/zip", { parseAs: "buffer", bodyLimit: SKILL_ARCHIVE_MAX_BYTES }, (_request, body, done) => done(null, body));
  // 守护进程不强制查询字符串：一个 `names` 是字符串，而 `replace` 是" true "。
  app.post<{ Querystring: { scope: SkillScope; project?: string; name?: string; names?: string | string[]; replace?: "true" | "false" }; Body: Buffer }>("/skills/archive", {
    bodyLimit: SKILL_ARCHIVE_MAX_BYTES,
    schema: {
      querystring: {
        type: "object",
        required: ["scope"],
        properties: {
          scope, project: { type: "string", minLength: 1 }, name: { type: "string", maxLength: 255 },
          names: { anyOf: [name, { type: "array", items: name, maxItems: 200 }] }, replace: { type: "string", enum: ["true", "false"] },
        },
      },
    },
  }, async (request, reply) => {
    if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: "Send the Skills as a ZIP." });
    try {
      const { scope: where, project: id, name: file, names, replace } = request.query;
      const result = await library.installArchive(request.body, await place(where, id), {
        ...(file ? { name: file } : {}), ...(names ? { names: [names].flat() } : {}), ...(replace === "true" ? { replace: true } : {}),
      });
      return reply.code(201).send(result);
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  app.post<{ Querystring: { scope: SkillScope; project?: string; name?: string }; Body: Buffer }>("/skills/archive/inspect", {
    bodyLimit: SKILL_ARCHIVE_MAX_BYTES,
    schema: {
      querystring: {
        type: "object",
        required: ["scope"],
        properties: { scope, project: { type: "string", minLength: 1 }, name: { type: "string", maxLength: 255 } },
      },
    },
  }, async (request, reply) => {
    if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: "Send the Skills as a ZIP." });
    try {
      const { scope: where, project: id, name: file } = request.query;
      return await library.inspectArchive(request.body, await place(where, id), file ? { name: file } : {});
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  app.delete<{ Params: { scope: SkillScope; name: string }; Querystring: { project?: string } }>("/skills/:scope/:name", {
    schema: { params: skillParams },
  }, async (request, reply) => {
    try {
      const where = await place(request.params.scope, request.query.project);
      if (where.scope === "global") await leavingEveryProject?.(request.params.name);
      await library.remove(request.params.name, where);
      return reply.code(204).send();
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 至另一个范围：从每个项目到 `project`，或者从它到每个项目。
  app.post<{ Params: { scope: SkillScope; name: string }; Body: { project: string } }>("/skills/:scope/:name/move", {
    schema: {
      params: skillParams,
      body: { type: "object", additionalProperties: false, required: ["project"], properties: { project: { type: "string", minLength: 1 } } },
    },
  }, async (request, reply) => {
    try {
      const { scope: from, name: skill } = request.params;
      const inProject = await place("project", request.body.project);
      const moved = from === "global"
        ? await library.move(skill, { scope: "global" }, inProject)
        : await library.move(skill, inProject, { scope: "global" });
      if (from === "global") await leavingEveryProject?.(skill);
      return moved;
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // `projectId`，因此更改像其他写作一样等待项目的工作区，一个Undo不带。
  app.put<{ Params: { projectId: string; name: string }; Body: { on: boolean } }>("/projects/:projectId/skills/:name", {
    schema: {
      params: { type: "object", required: ["projectId", "name"], properties: { projectId: { type: "string" }, name } },
      body: { type: "object", additionalProperties: false, required: ["on"], properties: { on: { type: "boolean" } } },
    },
  }, async (request, reply) => {
    const found = project(request.params.projectId);
    if (!found) return reply.code(404).send({ error: "There is no such project." });
    try {
      await library.setOn(found.folder, request.params.name, request.body.on, found.initialType);
      return await library.list(found.folder);
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 斯屈尔的目录所在，供桌面应用显示。
  app.get<{ Params: { scope: SkillScope; name: string }; Querystring: { project?: string } }>("/skills/:scope/:name/folder", {
    schema: { params: skillParams },
  }, async (request, reply) => {
    try {
      return { path: await library.folder(request.params.name, await place(request.params.scope, request.query.project)) };
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  app.get<{ Params: { scope: SkillScope; name: string }; Querystring: { project?: string } }>("/skills/:scope/:name/files", {
    schema: { params: skillParams },
  }, async (request, reply) => {
    try {
      return await library.files(request.params.name, await place(request.params.scope, request.query.project));
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  app.get<{ Params: { scope: SkillScope; name: string }; Querystring: { project?: string; path?: string } }>("/skills/:scope/:name/file", {
    schema: { params: skillParams },
  }, async (request, reply) => {
    if (!request.query.path) return reply.code(400).send({ error: "File path is required" });
    try {
      const file = await library.open(request.params.name, await place(request.params.scope, request.query.project), request.query.path);
      const text = file.contentType === "application/octet-stream" && TEXT_FILES.has(fileExtension(request.query.path).toLowerCase());
      return reply
        .type(text ? "text/plain; charset=utf-8" : file.contentType)
        .header("content-length", file.size)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .send(file.stream());
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 技能市场：它列出的内容，它的图片，安装和从中更新。
  const marketBody = {
    type: "object",
    additionalProperties: false,
    required: ["name", "scope"],
    properties: { name, scope, project: { type: "string", maxLength: 200 }, replace: { type: "boolean" } },
  } as const;
  const installedNames = async (where: SkillPlace) => new Set((where.scope === "global"
    ? (await library.list()).global
    : await library.projectSkills(where.folder)).map((skill) => skill.name));

  app.get<{ Querystring: { locale?: string } }>("/skills/market", async (request) =>
    market ? market.listing(request.query.locale) : { status: "off", categories: [], collections: [], skills: [] });

  app.get<{ Querystring: { path?: string } }>("/skills/market/asset", async (request, reply) => {
    const asset = request.query.path ? await market?.asset(request.query.path).catch(() => undefined) : undefined;
    if (!asset) return reply.code(404).send({ error: "There is no such picture." });
    return reply
      .type(asset.contentType)
      // 以其内容命名，所以它永远不会改变。
      .header("cache-control", "private, max-age=31536000, immutable")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .send(asset.bytes);
  });

  // 安装一个技能以及它连接到还没有的；一个名称的技能仅被替换为 `replace`，而其中之一从来没有。
  app.post<{ Body: { name: string; scope: SkillScope; project?: string; replace?: boolean } }>("/skills/market/install", {
    schema: { body: marketBody },
  }, async (request, reply) => {
    if (!market) return reply.code(409).send({ error: "The Skills market is off." });
    try {
      const where = await place(request.body.scope, request.body.project);
      const listed = (await market.listing(undefined)).skills.find((skill) => skill.name === request.body.name);
      const downloads = await market.download(request.body.name, { skip: await installedNames(where) });
      return reply.code(201).send(await library.installMarket(downloads, where, {
        ...(request.body.replace ? { replace: [request.body.name] } : {}),
        ...(listed?.collection ? { collection: listed.collection } : {}),
      }));
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 将一个已安装的市场技能替换为市场版本，仅是：自己链接更新的技能。只有在 `confirmed` 时才会替换自安装以来更改的文件。
  app.post<{ Body: { name: string; scope: SkillScope; project?: string; confirmed?: boolean } }>("/skills/market/update", {
    schema: { body: { ...marketBody, properties: { name, scope, project: { type: "string", maxLength: 200 }, confirmed: { type: "boolean" } } } },
  }, async (request, reply) => {
    if (!market) return reply.code(409).send({ error: "The Skills market is off." });
    try {
      const where = await place(request.body.scope, request.body.project);
      if (!(await library.marketInstalls(where)).some((skill) => skill.name === request.body.name))
        return reply.code(404).send({ error: `There is no Skill named ${request.body.name} from the market here.` });
      const listed = (await market.listing(undefined)).skills.find((skill) => skill.name === request.body.name);
      const downloads = await market.download(request.body.name, { alone: true });
      return await library.installMarket(downloads, where, {
        replace: [request.body.name],
        update: { confirmed: request.body.confirmed === true },
        ...(listed?.collection ? { collection: listed.collection } : {}),
      });
    } catch (cause) {
      return failed(reply, cause);
    }
  });

  // 市场已经安装了新的市场技能，到处都是。
  app.get("/skills/market/updates", async (_request, reply): Promise<SkillUpdate[] | undefined> => {
    if (!market) return [];
    try {
      const latest = await market.versions();
      const updates: SkillUpdate[] = [];
      const add = (installs: { name: string; version: string; modified: boolean }[], scope: SkillScope, id?: string) => {
        for (const install of installs) {
          const version = latest.get(install.name);
          if (version && version !== install.version)
            updates.push({ name: install.name, scope, ...(id ? { project: id } : {}), version: install.version, latest: version, modified: install.modified });
        }
      };
      add(await library.marketInstalls({ scope: "global" }), "global");
      for (const id of projects()) {
        const found = project(id);
        // 目录已丢失或无法读取的项目没有更新内容。
        if (found) add(await projectFolderKey(found.folder).then((folder) => library.marketInstalls({ scope: "project", folder })).catch(() => []), "project", id);
      }
      return updates;
    } catch (cause) {
      return failed(reply, cause);
    }
  });
}
