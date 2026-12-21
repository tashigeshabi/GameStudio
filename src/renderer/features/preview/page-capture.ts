/**
 * 屏幕将桌面窗口的元素截图为 WebP，以设备像素密度和最多 `maxWidth` 像素宽度为单位，可选择地绘制到上面。当无法捕获时，如在浏览器 dev 构建中，或者当元素没有大小时，返回 `undefined`。
 */
export async function captureElementImage(
  element: Element,
  maxWidth: number,
  /** 绘制抓取，在输出图像的像素中。 */
  annotate?: (context: CanvasRenderingContext2D, width: number, height: number) => void,
  capture?: () => Promise<Uint8Array>,
): Promise<Blob | undefined> {
  return (await captureElement(element, maxWidth, annotate, capture))?.blob;
}

/** `captureElementImage`，以像素表示图像大小。 */
export async function captureElement(
  element: Element,
  maxWidth: number,
  annotate?: (context: CanvasRenderingContext2D, width: number, height: number) => void,
  capture?: () => Promise<Uint8Array>,
): Promise<{ blob: Blob; width: number; height: number } | undefined> {
  const capturePage = window.ohMyGameDesktop?.capturePage;
  const bounds = element.getBoundingClientRect();
  if ((!capture && !capturePage) || bounds.width < 1 || bounds.height < 1) return undefined;
  // 游戏本身的捕获是 JPEG，窗口是 PNG；解码从字节读取格式。
  const encoded = capture ? await capture() : await capturePage!({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  });
  const image = await createImageBitmap(new Blob([encoded as BlobPart]));
  try {
    const width = Math.min(maxWidth, image.width);
    const height = Math.max(1, Math.round(image.height * width / image.width));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context?.drawImage(image, 0, 0, width, height);
    if (context) annotate?.(context, width, height);
    const blob = await new Promise<Blob | undefined>((resolve) => canvas.toBlob((value) => resolve(value ?? undefined), "image/webp", 0.8));
    return blob && { blob, width, height };
  } finally {
    image.close();
  }
}

/** 下一张画后就决定了，或者很快在不画的窗口中，比如隐藏的一幅。 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, 100);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timeout);
      resolve();
    }));
  });
}

export async function blobBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
