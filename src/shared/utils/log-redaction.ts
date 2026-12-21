import os from "node:os";
import path from "node:path";
import { sanitizeDiagnosticText } from "@earendil-works/pi-ai/utils/provider-failure";

/** 较长的行被剪切，因此一个运行中的写入无法填充日志文件。 */
export const MAX_LOG_LINE_LENGTH = 16_000;
export const MAX_LOG_INPUT_LENGTH = MAX_LOG_LINE_LENGTH * 4;
export const OMITTED_LOG_TEXT = "[diagnostic text omitted: too long]";
const SENSITIVE_FIELD =
  /^(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|password|secret|cookie)$/i;

interface LogTextOptions {
  maxLength?: number;
  tail?: boolean;
}

/**
 * 从日志行中删除密钥，令牌和 URL 证书和查询，并将主目录显示为 `~`，这样共享日志就不会带有账户名称。
 */
export function createLogRedactor(
  home = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): (line: string, options?: LogTextOptions) => string {
  const homePattern = homeFolderPattern(home, platform);
  const redact = (line: string, depth = 0): string => {
    // 在解码前不要剪切序列化的字符串：切可以隐藏其信用域从消毒器中，同时将数值留为可见。
    if (line.length > MAX_LOG_INPUT_LENGTH) return OMITTED_LOG_TEXT;
    if (/^\s*\{\s*"/.test(line)) {
      try {
        JSON.parse(line);
      } catch {
        return "[diagnostic text omitted: incomplete JSON]";
      }
    }
    const fields = line.replace(
      /("(?:\\.|[^"\\])*")(\s*:\s*)("(?:\\.|[^"\\])*")/g,
      (entry, key: string, separator: string) => {
        try {
          return SENSITIVE_FIELD.test(JSON.parse(key))
            ? `${key}${separator}"[redacted]"`
            : entry;
        } catch {
          return entry;
        }
      },
    );
    // pino引用错误和工具输出。解码字符串字元，将其内容进行消毒，再引用一遍，包括巢 JSON 输出。
    const decoded = fields.replace(/"(?:\\.|[^"\\])*"/g, (literal) => {
      if (!literal.includes("\\")) return literal;
      if (depth >= 8) return '"[redacted nested value]"';
      try {
        return JSON.stringify(redact(JSON.parse(literal), depth + 1));
      } catch {
        return literal;
      }
    });
    // 节点控制台用于对象值的单引号（或 backticks）。保留值内的空格、 分隔符和逃出引号。
    const quoted = decoded.replace(
      /(\b(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|password|secret|cookie)["']?\s*[:=]\s*)(["'`])(?:\\[\s\S]?|(?!\2)[^\\])*(?:\2|$)/gi,
      (_entry, field: string, quote: string) =>
        `${field}${quote}[redacted]${quote}`,
    );
    // 未引用的 Cookie 头头可能包含多个分号分隔的证书，头头的剩余部分都无法保存。
    const cookies = quoted.replace(
      /(\bcookie["']?\s*[:=]\s*)(?!\s*["'`])[^\r\n]+/gi,
      "$1[redacted]",
    );
    const text = sanitizeDiagnosticText(cookies, MAX_LOG_INPUT_LENGTH) ?? "";
    return homePattern ? text.replace(homePattern, "~") : text;
  };
  return (line, { maxLength = MAX_LOG_LINE_LENGTH, tail = false } = {}) => {
    // 先切除可以删除证书的字段名称或关闭引号。
    const text = redact(line);
    return tail ? text.slice(-maxLength) : text.slice(0, maxLength);
  };
}

function homeFolderPattern(
  home: string,
  platform: NodeJS.Platform,
): RegExp | undefined {
  const pathModule = platform === "win32" ? path.win32 : path.posix;
  if (!home || pathModule.parse(home).root === home) return undefined;
  // Windows 路径也以前斜鞭和 JSON -逃逸后斜鞭出现。
  const forms = new Set([
    home,
    home.replaceAll("\\", "/"),
    home.replaceAll("\\", "\\\\"),
  ]);
  const alternatives = [...forms]
    .sort((left, right) => right.length - left.length)
    .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // 无法继续账户名的任何字符都会结束主目录。
  return new RegExp(
    `(?:${alternatives.join("|")})(?![\\p{L}\\p{N}_-])`,
    platform === "win32" ? "giu" : "gu",
  );
}
