import path from "node:path";
import { appName, brand } from "../src/shared/config/index.js";

export function renderBrandHtml(html: string): string {
  return html.replace("__BRAND_TITLE__", () => appName.replaceAll("&", "&amp;"))
    .replace("__BRAND_LOGO__", () => "/" + path.posix.join("config", brand.logo.source));
}
