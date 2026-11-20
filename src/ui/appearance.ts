// 业务状态色各平台共用；表面色、圆角与字体跟随各平台的原生外观。
import { platform, setTheme, type Theme, type ViewStyle } from "nsh";
import commonTheme from "../../theme.json";
import platformThemes from "../../theme-platforms.json";

type Palette = Theme["cssVars"];
const overrides: Record<"macos" | "windows" | "ios" | "android", Palette> = platformThemes;

const macos = platform.os === "macos";
const windows = platform.os === "windows";
export const macosLiquidGlass = macos && Number.parseInt(platform.version, 10) >= 26;
const frosted = { backdropFilter: "blur(24px)" } satisfies ViewStyle;

// macOS 旧系统用 AppKit 的模糊材质，Windows 用 Direct2D 模糊窗内背景。
export const floatingSurfaceStyle: ViewStyle | undefined = macos
  ? { ...frosted, glassEffect: "regular" }
  : windows ? frosted : undefined;
export const floatingSurfaceClass = macosLiquidGlass ? "bg-popover/40"
  : macos ? "bg-transparent" : windows ? "bg-popover/90" : undefined;

// 确认框的说明文字需要比菜单更稳定的底色，遮罩也会影响玻璃取样。
export const compactDialogSurfaceClass = macosLiquidGlass ? "bg-popover/55" : floatingSurfaceClass;
export const compactDialogBackdropClass = macosLiquidGlass ? "bg-overlay/70" : "bg-overlay";
export const compactDialogTextClass = macosLiquidGlass ? "text-popover-foreground" : "text-muted-foreground";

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
