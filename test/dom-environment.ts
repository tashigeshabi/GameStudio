// 快乐度使这些浏览器的功能脱离测试全球，而Vitest只监视已有的功能。惰性默认让测试间谍监视它使用什么。
if (typeof document !== "undefined") {
  const browser = globalThis as unknown as Record<string, unknown>;
  for (const name of ["alert", "confirm", "prompt", "open", "close"]) {
    if (typeof browser[name] !== "function") browser[name] = () => undefined;
  }
  const objectUrls = URL as unknown as Record<string, unknown>;
  if (typeof objectUrls.createObjectURL !== "function") objectUrls.createObjectURL = () => "blob:test";
  if (typeof objectUrls.revokeObjectURL !== "function") objectUrls.revokeObjectURL = () => undefined;
}
