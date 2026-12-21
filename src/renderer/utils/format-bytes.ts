export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  // 圆形可达到1024 KB，仅低于1 MiB；显示为1.0 MB。
  const kilobytes = Math.ceil(value / 1024);
  if (kilobytes < 1024) return `${kilobytes} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
