/** 无论两个 JSON 值持有相同的数据，无论按什么顺序，它们的键都写入其中。 */
export function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => sameJson(item, right[index]));
  }
  // 键控 undefined 时会像 JSON.stringify 一样被丢弃。
  const keys = (value: object) => Object.entries(value).filter(([, item]) => item !== undefined).map(([key]) => key);
  const leftKeys = keys(left), rightKeys = keys(right);
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.hasOwn(right, key)
      && sameJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}
