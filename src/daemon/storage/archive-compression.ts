import path from "node:path";

// 这些格式已经压缩了内容。减缩它们再次花费 CPU 来缩小尺寸，尤其是对于许多视频的项目。
const STORED_EXTENSIONS = new Set([
  ".avif",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".webp",
  ".m4a",
  ".mp3",
  ".ogg",
  ".mp4",
  ".mov",
  ".webm",
  ".woff2",
  ".zip",
]);

export function compressArchiveFile(file: string): boolean {
  return !STORED_EXTENSIONS.has(path.extname(file).toLowerCase());
}
