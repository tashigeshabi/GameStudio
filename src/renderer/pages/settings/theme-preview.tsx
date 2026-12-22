import type { CSSProperties } from "react";
import { pluginThemeValues, type Palette } from "@/renderer/app/appearance.js";
import type { PluginTheme } from "@/shared/plugins/plugins.js";
import "./theme-preview.css";

/**
 * 在一个主题：侧边栏、工作表、一行文字和按钮中绘制一个小的应用。它带有自己的数据显示和数据盘，因此，符号会给它一个窗口里的主题颜色。一个插件的主题会带自己的值。
 */
export function ThemePreview({ appearance, palette, theme }: { appearance: "light" | "dark"; palette: Palette; theme?: PluginTheme }) {
  const style = theme ? Object.fromEntries(pluginThemeValues(theme, appearance)) as CSSProperties : undefined;
  return (
    <span className="theme-preview" data-appearance={appearance} data-palette={palette} style={style} aria-hidden="true">
      <span className="theme-preview-rail"><i /><i /><i /></span>
      <span className="theme-preview-sheet"><i /><i /><b /></span>
    </span>
  );
}

/** 遵循系统：光预览，暗的则在它的右半部。 */
export function SystemThemePreview({ palette, theme }: { palette: Palette; theme?: PluginTheme }) {
  return (
    <span className="theme-preview-split" aria-hidden="true">
      <ThemePreview appearance="light" palette={palette} theme={theme} />
      <ThemePreview appearance="dark" palette={palette} theme={theme} />
    </span>
  );
}
