import { useRef } from "react";

/**
 * `held` 开始时的顺序保留一个列表，因为它在指针下打开，所以当对话改变时一行不会从下面移动。到达的行会沿着结尾，排到后面，排到后面；一旦放开，列表会再次显示自己的顺序。
 */
export function useHeldOrder<T extends { id: string }>(items: readonly T[], held: boolean): readonly T[] {
  const order = useRef<readonly string[]>([]);
  if (!held) {
    order.current = [];
    return items;
  }
  // 打开后加载的列表从到达时开始保存。
  if (!order.current.length) order.current = items.map((item) => item.id);
  // 抵达者加入到最后的秩序中，并留在那里。
  const known = new Set(order.current);
  const arrived = items.filter((item) => !known.has(item.id));
  if (arrived.length) order.current = [...order.current, ...arrived.map((item) => item.id)];
  const byId = new Map(items.map((item) => [item.id, item]));
  return order.current.flatMap((id) => byId.get(id) ?? []);
}
