import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error The check is a dependency-free script without type declarations.
import { compareCounts, countStyleValues } from "../scripts/check-style-values.mjs";
// @ts-expect-error The check is a dependency-free script without type declarations.
import { compareIconSizes, countIconSizes } from "../scripts/check-icon-sizes.mjs";

const ROOT = join(import.meta.dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
  });
}

// 指定属性的 var( ) 无任何设置都会使其声明无效，因此一个垫或缺口会悄悄变成 0 而不是在可见的地方失败。
it("only reads CSS variables that a stylesheet or the renderer sets", () => {
  const sources = [...files(join(ROOT, "src/renderer")), ...files(join(ROOT, "src/shared"))];
  const defined = new Set<string>();
  const reads: { name: string; at: string }[] = [];
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    // 在代码中，一个属性被设定为样式密钥或通过 setProperty；符号[" --x "]只读它。
    const declared = file.endsWith(".css") ? /(--[\w-]+)\s*:/g : /["'`](--[\w-]+)["'`]\s*:|setProperty\(\s*["'`](--[\w-]+)/g;
    for (const match of text.matchAll(declared)) defined.add((match[1] ?? match[2])!);
    // 倒置，如 var( --plugin-x，0) 中说，财产可能不见了。
    for (const match of text.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
      reads.push({ name: match[1]!, at: `${relative(ROOT, file)}:${text.slice(0, match.index).split("\n").length}` });
    }
  }
  expect(reads.filter(({ name }) => !defined.has(name)).map(({ name, at }) => `${name} at ${at}`)).toEqual([]);
});

// `bun run lint:styles`：已写出值可能不会超过基准。
describe("style values check", () => {
  it("counts written-out values and leaves tokens, zeros and selectors alone", () => {
    expect(countStyleValues(`
      /* font-size: 99px in a comment */
      .a:hover { font-size: 11px; border-radius: 6px; color: #fff; box-shadow: 0 2px 4px rgb(0 0 0 / 10%); }
      .b { font-size: var(--text-sm); border-radius: var(--radius-md, 8px); color: var(--color-text); }
      .c { border-radius: 0; z-index: 3; font-weight: 600; font: 11px/1.4 Inter, sans-serif; box-shadow: none; }
      .d { --local: #123456; border-top-left-radius: 50%; }
      @media (max-width: 520px) { .e { font-weight: var(--weight-medium); } }
    `)).toEqual({ color: 3, fontSize: 2, fontWeight: 1, radius: 1, shadow: 1, zIndex: 1 });
  });

  it("fails only where a file's count grows, and notes where it shrinks", () => {
    const baseline = { "a.css": { fontSize: 2, color: 1 } };
    expect(compareCounts(baseline, { "a.css": { fontSize: 3, color: 0 }, "new.css": { radius: 1 } })).toEqual({
      grown: [
        { file: "a.css", kind: "fontSize", before: 2, now: 3 },
        { file: "new.css", kind: "radius", before: 0, now: 1 },
      ],
      shrunk: [{ file: "a.css", kind: "color", before: 1, now: 0 }],
    });
  });
});

describe("icon sizes check", () => {
  it("counts icons from icons.ts given a numeric size, and nothing else", () => {
    expect(countIconSizes(`
      import { Check, Image as ImageIcon, type IconComponent } from "./icons.js";
      import { Button } from "./ui/index.js";
      <Check size={14} /> <Check size="sm" /> <ImageIcon className="x" size={wide ? 20 : 16} />
      <ImageIcon size={size} /> <Button size={12} /> <CheckRead size={12} />
    `)).toBe(2);
  });

  it("fails only where a file's count grows", () => {
    expect(compareIconSizes({ "a.tsx": 2, "b.tsx": 1 }, { "a.tsx": 3, "c.tsx": 1 })).toEqual({
      grown: [{ file: "a.tsx", before: 2, now: 3 }, { file: "c.tsx", before: 0, now: 1 }],
      shrunk: 1,
    });
  });
});
