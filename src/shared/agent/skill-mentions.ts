/**
 * 已知的Skill的每个 `$name` 在文本中坐落的地方，则 `end` 是独占的。某个符号开始文本或跟随一个空格，然后在空格，标点或句子的全站，所以 `$5` 和 `a$b` 保留文本。
 */
export function skillMentionRanges(text: string, available: Iterable<string>): Array<{ start: number; end: number; name: string }> {
  const names = new Set(available);
  return [...text.matchAll(/(?<=^|\s)\$([a-zA-Z0-9][a-zA-Z0-9._-]*?)(?=$|[\s,!?;:)\]}]|\.(?:$|\s))/g)]
    .filter((match) => names.has(match[1]!))
    .map((match) => ({ start: match.index, end: match.index + match[0].length, name: match[1]! }));
}
