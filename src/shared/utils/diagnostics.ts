/** 名称为 ZIP 诊断器保存在下面，例如 `ohmygame-diagnostics-20261021-080000.zip`。 */
export function diagnosticsFileName(now: Date): string {
  const stamp = now
    .toISOString()
    .slice(0, 19)
    .replace(/[-:]/g, "")
    .replace("T", "-");
  return `ohmygame-diagnostics-${stamp}.zip`;
}
