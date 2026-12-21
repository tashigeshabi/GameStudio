# Game creation

On Home, describe the game in the Agent composer. Choose an engine and template from the engine menu, then a compatible target. Shortcut chips append a starting prompt to the draft. The desktop folder selector sets the parent for this creation only. A separate action opens an existing project. Native JavaScript creates a blank WeChat game. Unreal Engine targets Windows PC and requires an installed engine with a matching Blueprint template. Confirm the installed version and project name before creating the Unreal project.

The shared registry in src/shared/project/creation.ts maps engine and target combinations to the existing creation IDs enabled in config/project-types.json. Existing API clients keep using wechatGame or unreal with the general workspace type. Folder imports retain their previous detection rules.

New game workspaces store .gamestudio/project.json with schemaVersion 1, engine, targets, template, tools and workflow. The creationType and platforms fields remain for compatibility. UE projects also retain the nested engine fields read by older releases. Existing projects are detected without rewriting their descriptors. A Windows target describes project intent only and does not imply an available packaging action.

## Adaptive workbench

Project tools lists available operations. Native WeChat workspaces receive an editable planning board. Cocos targets retain their source and build distinction. Unreal blank templates allow planning and editor launch. Third-person projects also offer Blender conversion and automated scene placement.

On an Unreal workspace, Add WeChat target creates a separate native game after confirmation. It does not translate UE code, assets or levels. The original Windows project remains primary. Existing wechat-game folders are discovered automatically and are never replaced. Open the canvas again to load a new board. Start a new agent session after changing targets to pick up the updated session instructions. Local checks never upload.

## Start from a template

On Home, select a template cover to create and open an editable copy. Play previews it separately. Templates keep their original project type and may need a download on first use. Choose Recent projects to return to an existing workspace.
