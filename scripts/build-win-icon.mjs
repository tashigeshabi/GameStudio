import brand from "../config/brand.json" with { type: "json" };
// 将品牌 SVG 转换成 build/icon.ico，并具有多个大小。运行方式为： npm 运行 build：win- icon
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const source = join(root, "config", brand.logo.source);
const output = join(root, "build/icon.ico");

const sizes = [256, 128, 64, 48, 32, 16];

const pngBuffers = await Promise.all(
  sizes.map(async (size) => {
    const png = await sharp(source).resize(size, size).png().toBuffer();
    return { size, buffer: png };
  }),
);

// ICO 文件格式：6字节标题+每个图像16字节条目+图像数据
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // 保留
header.writeUInt16LE(1, 2); // 类型： ICO
header.writeUInt16LE(pngBuffers.length, 4); // 图像计数

const entries = Buffer.alloc(16 * pngBuffers.length);
const dataBuffers = [];
let dataOffset = 6 + 16 * pngBuffers.length;

for (let i = 0; i < pngBuffers.length; i++) {
  const { size, buffer } = pngBuffers[i];
  const offset = dataOffset;
  dataBuffers.push(buffer);
  dataOffset += buffer.length;

  entries.writeUInt8(size === 256 ? 0 : size, i * 16 + 0); // 宽度（0 = 256）
  entries.writeUInt8(size === 256 ? 0 : size, i * 16 + 1); // 高度
  entries.writeUInt8(0, i * 16 + 2); // 调色板
  entries.writeUInt8(0, i * 16 + 3); // 保留
  entries.writeUInt16LE(1, i * 16 + 4); // 彩色飞机
  entries.writeUInt16LE(32, i * 16 + 6); // 每个像素位数
  entries.writeUInt32LE(buffer.length, i * 16 + 8); // 图像大小
  entries.writeUInt32LE(offset, i * 16 + 12); // 图像擦除
}

const ico = Buffer.concat([header, entries, ...dataBuffers]);
writeFileSync(output, ico);

console.log(`Generated ${output} with sizes: ${sizes.join(", ")}`);
