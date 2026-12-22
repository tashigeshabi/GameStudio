import kiwi from "@brand/logo.svg?inline";

export function BrandLogo({ size = 24 }: { size?: number }) {
  return <img className="brand-logo" src={kiwi} width={size} height={size} alt="" aria-hidden="true" />;
}

/** 将图片内容内置为单独的 SVG 导出包括图标。导出的时候使用 */
export function BrandLogoArt() {
  return <image href={kiwi} width="280" height="280" />;
}
