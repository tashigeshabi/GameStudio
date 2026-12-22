# GameStudio 目录结构

产品名称、Logo、入口开关及项目类型见 [配置指南](../config/README.md)。

按运行环境划分顶层目录，同一业务的页面、组件与样式尽量放在一起。

| 要修改的功能 | 入口 |
| --- | --- |
| 前端启动、路由 | [main.tsx](renderer/main.tsx)、[app](renderer/app/) |
| 首页 | [home.tsx](renderer/pages/home/home.tsx)、[home.css](renderer/pages/home/home.css) |
| 侧边栏 | [app-sidebar.tsx](renderer/layouts/app-sidebar.tsx) |
| 项目列表 | [projects.tsx](renderer/pages/projects/projects.tsx) |
| 新建项目 | [new-game.tsx](renderer/features/project/new-game.tsx)、[project-create-dialog.tsx](renderer/features/project/project-create-dialog.tsx) |
| 开发工作台 | [project-shell.tsx](renderer/pages/workspace/project-shell.tsx) |
| 微信小游戏 | [发布界面](renderer/features/platforms/wechat/wechat-publish.tsx)、[后端服务](daemon/modules/platforms/wechat/wechat.service.ts) |
| 画布 | [前端](renderer/features/canvas/)、[后端](daemon/modules/canvas/)、[共享数据结构](shared/canvas/) |
| 接口请求 | [api.ts](renderer/api/api.ts) |
| 语言和文案 | [locales](renderer/locales/) |
| 后端启动和服务注册 | [server.ts](daemon/server.ts)、[app.ts](daemon/app.ts) |
| Electron 启动和主窗口 | [main.ts](desktop/main.ts)、[window.ts](desktop/window.ts) |

## 本地后端调用链

[server.ts](daemon/server.ts) 启动服务，[app.ts](daemon/app.ts) 组装路由。[app-services.ts](daemon/app-services.ts) 创建共享服务、注册依赖初始化结果的路由，并管理关闭时的清理工作。

以项目首页为例，按以下顺序查找代码。

1. [项目路由](daemon/modules/project/project.routes.ts) 定义列表和创建接口，[参数校验](daemon/modules/project/project.schema.ts) 定义创建参数。
2. [控制器](daemon/modules/project/project.controller.ts) 处理请求、选择创建流程并返回结果。
3. [项目服务](daemon/modules/project/project.service.ts) 管理项目状态，[仓储](daemon/modules/project/project.repository.ts) 读写项目元数据，[工作区工具](daemon/modules/project/project.workspace.ts) 处理路径和启动目录。
4. 微信小游戏的创建、检查和上传逻辑在 [微信服务](daemon/modules/platforms/wechat/wechat.service.ts)，操作接口见 [微信路由](daemon/modules/platforms/wechat/wechat.routes.ts)。

[config](daemon/config/) 读取环境配置，[middleware](daemon/middleware/) 处理请求鉴权，[clients](daemon/clients/) 调用外部接口。[database](daemon/database/) 管理 SQLite 业务数据和本地目录锁，[storage](daemon/storage/) 提供文件操作工具。项目数据沿用原有文件格式。

## SQLite 业务存储

启动本地服务时，[数据库初始化](daemon/database/business-db.ts) 会在数据目录创建 `gamestudio.sqlite`，根据 `application_id` 和 `user_version` 检查格式并按顺序执行迁移。开发服务默认使用仓库的 `.data`，Electron 默认使用 `app.getPath("userData")` 下的 `data`。两者都可以用 `OHMYGAME_DATA_DIR` 指定目录。原有目录锁文件仍由 [profile-ownership.ts](daemon/database/profile-ownership.ts) 单独管理。

[BusinessStore](daemon/database/business-store.ts) 从已加载的项目同步数据。旧项目在后台逐个建立索引，首次扫描会读取会话引用的快照。素材和任务通过 [保存事件](daemon/storage/storage-events.ts) 更新。数据库无法打开时原有文件流程仍可用，历史查询返回 503。请先保留出错的库和原文件，查明原因再恢复。

| 表 | 内容 | 文件与数据库的关系 |
| --- | --- | --- |
| projects | 项目名称、类型、路径、更新时间、是否在列表中 | 项目配置继续随文件保存，项目移除后将索引标记为非活动并保留历史 |
| assets | 素材 ID、名称、相对路径和来源 | 读取素材登记表，保留图片、音频等原文件 |
| tasks、task_events | 媒体任务、画布文本、设计文档和表格生成状态及变化 | 旧媒体任务只补录可读的当前状态。任务输入、凭证和生成物不入库 |
| snapshots | 快照提交 ID 和索引时间 | 快照内容由原有检查点系统管理，历史索引不代表对象仍可恢复 |
| releases | 平台、版本或部署 ID、开始结束时间和状态 | 微信 uploaded 表示上传成功。Web 和本地调试发布分开记录。旧项目只补录可读的最近一次发布 |

通过 `GET /projects/:id/business-history` 查询项目及各类索引，每类最多返回 100 条。该接口沿用本地服务鉴权。项目文件仍是配置及素材的来源，数据库单独保存新增的执行和发布历史。启动时无法凭文件还原全部历史。

### 离线备份与恢复

退出使用该数据目录的 GameStudio 和开发服务。在仓库根目录运行以下命令，示例针对开发版。桌面版请把 `.data` 换为实际数据目录。备份文件使用新的文件名，避免覆盖已有副本。

```powershell
node --import tsx scripts/business-db.mjs backup .data .runtime/studio-backup.sqlite
node --import tsx scripts/business-db.mjs restore .data .runtime/studio-backup.sqlite
```

[备份工具](../scripts/business-db.mjs) 获取目录锁后操作。恢复时只接受可信、完整且与当前架构版本相同的业务库副本，先在数据目录保存 `gamestudio.sqlite.<时间戳>.bak`，再用事务恢复各表。恢复后再次启动会根据磁盘上的项目刷新索引。

**单独备份 SQLite 无法恢复整个游戏。** 完整备份还要保存数据目录中的项目、会话和检查点，以及所有自行选择的外部工作区。当前没有在设置页面提供恢复按钮。

## 新文件放在哪里

- renderer/pages 放页面，renderer/features 放业务功能，renderer/layouts 放布局。跨页面组件放到 renderer/components，基础控件沿用 renderer/ui。
- daemon/modules 放后端业务，daemon/providers 放供应商适配。原有的 agent-runtimes 和 publish 目录保留。
- desktop 按 windows、menus、ipc、updater、services 分类。预加载脚本和进程入口保留在顶层。
- shared 存放跨进程复用的契约、数据结构与工具。全局声明放 src/types。

使用仓库现有的相对导入规则。移动文件时同步检查 test、scripts 和 docs 下的路径。

## 模块路径

同目录和子目录使用 `./`。向上跨目录导入时，使用以下别名。

| 别名 | 仓库目录 |
| --- | --- |
| `@/` | src |
| `@config/` | config |

例如 `@/renderer/api/api.js` 和 `@/shared/config/index.js`。别名不改变模块边界。渲染器通过 API 或 IPC 访问后端和桌面功能。
在 TypeScript 中保留已有的 .js 和 .cjs 导入扩展名。
运行 `bun run lint` 检查路径，运行 `node scripts/import-paths.mjs --write` 自动修正 src 内可替换的上级引用。
使用 `bun run build:host` 构建宿主，生成的 JS 和声明文件会转换为 Node.js 可加载的相对路径。
Vite 和 Vitest 使用 Bun 原生加载配置，避免配置初始化阶段提前打包别名依赖。
