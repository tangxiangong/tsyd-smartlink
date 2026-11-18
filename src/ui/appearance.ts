// 原桌面应用使用三平台的表面色，业务状态色共用。
import { platform, setTheme, type Theme } from "nsh";
import commonTheme from "../../theme.json";
import platformThemes from "../../theme-platforms.json";

type Palette = Theme["cssVars"];
const overrides: Record<"macos" | "windows", Palette> = platformThemes;

export function applyDesktopTheme() {
  if (platform.os !== "macos" && platform.os !== "windows") return;

  const common = commonTheme.cssVars;
  const platformPalette = overrides[platform.os];
  setTheme({
    cssVars: {
      theme: { ...common.theme, ...platformPalette.theme },
      light: { ...common.light, ...platformPalette.light },
      dark: { ...common.dark, ...platformPalette.dark },
    },
  });
}
