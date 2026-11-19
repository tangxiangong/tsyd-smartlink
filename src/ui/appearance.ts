// 业务状态色各平台共用；表面色、圆角与字体跟随各平台的原生外观。
import { platform, setTheme, type Theme } from "nsh";
import commonTheme from "../../theme.json";
import platformThemes from "../../theme-platforms.json";

type Palette = Theme["cssVars"];
const overrides: Record<"macos" | "windows" | "ios" | "android", Palette> = platformThemes;

export function applyPlatformTheme() {
  if (!(platform.os in overrides)) return;

  const common = commonTheme.cssVars;
  const platformPalette = overrides[platform.os as keyof typeof overrides];
  setTheme({
    cssVars: {
      theme: { ...common.theme, ...platformPalette.theme },
      light: { ...common.light, ...platformPalette.light },
      dark: { ...common.dark, ...platformPalette.dark },
    },
  });
}
