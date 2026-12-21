# GameStudio 配置指南

这里存放构建配置。修改后重启开发服务。已打包的桌面应用需要重新构建。前端会把这些配置编译到应用里，请勿填写 AppSecret、访问令牌、密码或私钥。

| 文件 | 控制范围 |
| --- | --- |
| [brand.json](brand.json) | 品牌、应用标识、安装包名称、关于页面链接 |
| [assets/logo.svg](assets/logo.svg) | 页面、网站图标及桌面图标的原始图形 |
| [features.json](features.json) | 导航、社区推荐、技能和微信发布入口 |
| [project-types.json](project-types.json) | 新建项目时允许使用的内置类型 |
| [platforms/wechat.json](platforms/wechat.json) | 新微信小游戏的屏幕方向和默认公开 AppID |
| [preinstalled-plugins.json](preinstalled-plugins.json) | 预装插件版本锁定 |
| [preinstalled-skills.json](preinstalled-skills.json) | 预装技能版本锁定 |

## 更换品牌

- displayName 控制界面、语言包、窗口标题、系统提示和打包产品名。留空时取 name。
- desktop.executableName 和 desktop.installerName 分别指定 Windows 程序名和安装包名前缀，留空时取 name。改品牌时同时核对 copyright、company 和 description。
- 保持 desktop.userDataDirectory、desktop.appId 以及 package.json 内部包名稳定，避免更换用户数据位置或安装身份。开发版保留 package.json 的启动目录名。
- logo.source 相对本目录，使用 ./assets/ 下的 SVG 文件。直接覆盖 logo.svg 即可。使用方需要的 ICO 与 ICNS 由打包命令生成。
- links.website 和 links.feedback 留空时沿用原链接。documentation 和 privacyPolicy 留空时隐藏。只填写公开的 HTTP 或 HTTPS 地址。

## 新建项目

将 project-types.json 中的 web-game 改为 true，可同时创建微信小游戏和网页游戏。支持 wechat-game、web-game、general、asset-canvas。至少保留一个 true，排在最前面的已启用项是默认值，也是插件试用新建项目的目标。只有一个类型时不显示切换菜单。导入已有目录仍按原工程识别。

新平台需要先实现初始化、预览和发布逻辑，再扩展类型配置。微信小游戏底层使用 general 和 wechatGame 标记。已有工程的 game.json 和 project.config.json 不会因为修改默认配置而重写。

微信方向支持 portrait 和 landscape。touristappid 用于本地验证。微信开发者工具和上传还需要有效的小游戏 AppID 及相应权限。

## 功能入口

- communityEntry 控制侧栏、命令菜单和首页社区推荐。
- pluginsEntry 控制侧栏和命令菜单的插件入口。
- skillsEntry 控制技能导航、命令菜单与项目中的技能标签。
- wechatPublishEntry 控制微信小游戏工作台的发布按钮。

入口开关只影响界面，原有路由和后端能力仍然可用。

## 本地使用

在仓库根目录运行以下命令。按需选择一条。

| 命令 | 作用 |
| --- | --- |
| bun run dev:desktop | 启动 Electron 开发版 |
| bun run build:win-icon | 单独刷新 Windows ICO |
| bun run package:win | 按现有桌面发布环境打包 Windows |
| bun run package:mac | 在 macOS 生成 ICNS 并打包 |

桌面打包通过 electron-builder.cjs 合并品牌信息和 electron-builder.yml。单独调用 electron-builder 时请指定 --config electron-builder.cjs。安装包更新地址沿用 DESKTOP_UPDATE_URL。
