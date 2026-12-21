// OhMyGame 账户的名称在社区、 游戏和应用中显示。名称不需要独有。复制 ohmygame- cloud 的 packages/contracts/src/account-names.ts，因此应用拒绝 Cloud 的名称；两者同时更改。

/** 在代码点中，如数据库统计它们。 */
export const ACCOUNT_NAME_MAX_LENGTH = 24;
/** 重命名账户可能要一天。 */
export const ACCOUNT_RENAMES_PER_DAY = 5;

/** 用于 OhMyGame 发言的不带大小写、空格或标点的名词。 */
const RESERVED_PARTS = ["ohmygame", "official", "官方", "管理员", "客服"];

export type AccountNameProblem = "empty" | "long" | "characters" | "reserved";

/** 一个人的输入是如何存储的：编成，运行的空间为一并修剪。 */
export function normalizeAccountName(value: string): string {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

/** 为什么一个普通化的名字不能被选择，或者在可以的时候可以选择 undefined。 */
export function accountNameProblem(name: string): AccountNameProblem | undefined {
  if (!name) return "empty";
  if (Array.from(name).length > ACCOUNT_NAME_MAX_LENGTH) return "long";
  // 控制和隐形格式化字符，如方向覆盖，可以使名称读作另一个名称。零宽的加入器会保留用于emoji序列。
  if (/[\p{Cc}\p{Cf}\p{Co}]/u.test(name.replace(/\u200d/gu, ""))) return "characters";
  // 加入者与结合者也降下标记，因此一个隐形者无法分词。
  const compact = name.toLowerCase().replace(/[\s\p{P}\p{S}\p{M}\u200d]/gu, "");
  if (RESERVED_PARTS.some((part) => compact.includes(part))) return "reserved";
  return undefined;
}
