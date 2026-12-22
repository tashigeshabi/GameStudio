import type { ProjectActivitySnapshot } from "@/shared/contracts/contracts.js";
import { streamSnapshots } from "@/renderer/api/core/stream.js";

/** 跟踪项目活动，在服务重新启动后重新连接；每个连接都从当前快照开始。 */
export async function streamProjectActivity(signal: AbortSignal, onSnapshot: (snapshot: ProjectActivitySnapshot) => void): Promise<void> {
  return streamSnapshots("/projects/activity/events", signal, onSnapshot);
}
