import { ensureStarterBoard } from "@/daemon/modules/canvas/canvas-workspace.js";
export async function ensureWechatPlan(workspace: string, append: boolean) {
  await ensureStarterBoard(
    workspace,
    "wechat-plan",
    "微信小游戏规划",
    async (board) => {
      const stages = [
        ["idea", "玩法目标", "描述玩家目标、胜负条件和单局时长。"],
        ["input", "触控与界面", "规划触控方式、屏幕方向和界面布局。"],
        ["assets", "素材清单", "列出角色、背景、按钮和音效，标记可复用素材。"],
        [
          "check",
          "本地验证",
          "在工作流中检查工程结构，再用微信开发者工具验证触控和适配。",
        ],
      ];
      for (const [i, [id, title, text]] of stages.entries()) {
        const position = { x: i * 440, y: 120 };
        board.nodes.push({
          id,
          title,
          type: "text",
          position,
          data: { text, instruction: "" },
        });
        board.editorLayout.nodes[id] = position;
        if (i)
          board.edges.push({
            id: "plan-" + i,
            source: stages[i - 1]![0]!,
            target: id,
          });
      }
      board.editorLayout.fitView = true;
    },
    append,
  );
}
