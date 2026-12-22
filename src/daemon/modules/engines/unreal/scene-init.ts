import { ensureStarterBoard, readCanvasBoard, withCanvasLock, writeCanvasBoard } from "@/daemon/modules/canvas/canvas-workspace.js";
import { normalizeScene } from "@/shared/contracts/scene.js";
import { readPlan } from "./forest.js";
import { seedSceneBoard, sceneBoardId } from "./scene-board.js";

export async function ensureSceneBoard(workspace:string, _third:boolean) {
  await ensureStarterBoard(workspace,sceneBoardId,"UE 场景规划",async board => {
    const draft = await readPlan(workspace);
    await seedSceneBoard(workspace,board,draft.plan ? normalizeScene(draft.plan) : undefined);
  });
  await withCanvasLock(workspace,async () => {
    const current = await readCanvasBoard(workspace,"ue-scene");
    if (!current || current.board.nodes.some(n=>n.id==="brief") || !current.board.nodes.some(n=>n.id==="build")) return;
    const board = current.board;
    const position = {x:Math.min(...board.nodes.map(n=>n.position.x))-520,y:board.nodes.find(n=>n.id==="layout")?.position.y ?? 80};
    board.nodes.push({id:"brief",type:"text",title:"场景需求",position,data:{text:"",instruction:""}});
    board.editorLayout.nodes.brief = position;
    for (const n of board.nodes.filter(n=>n.id.startsWith("model-")))
      board.edges.push({id:"brief-"+n.id,source:"brief",target:n.id});
    await writeCanvasBoard(workspace,board);
  });
}
