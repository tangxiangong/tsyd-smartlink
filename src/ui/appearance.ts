// 业务状态色各平台共用；表面色、圆角与字体跟随各平台的原生外观。
import {
  platform,
  setTheme,
  type AndroidHostProps,
  type BackdropMaterial,
  type MacOsBackdrop,
  type Theme,
  type ViewStyle,
  type WindowsBackdrop,
} from "nsh";
import { SmartLink } from "tsyd-smartlink/native";
import commonTheme from "../../theme.json";
import platformThemes from "../../theme-platforms.json";
import type { ThemeMode } from "../lib/types";

type PlatformThemeKey = "macos" | "windows" | "linux" | "ios" | "android";
type Palette = Theme["cssVars"];
const overrides: Record<PlatformThemeKey, Palette> = platformThemes;

export const isMacos = platform.os === "macos";
export const isWindows = platform.os === "windows";
export const isLinux = platform.os === "linux";
export const isIos = platform.os === "ios";
export const isAndroid = platform.os === "android";

export const windowsMicaBackdrop = isWindows && SmartLink.supportsWindowMica?.() ? "window" : undefined;

/** 手动选主题时给 Mica 补一层应用配色，旧版 Windows 使用主题实底。 */
export function windowsChromeFillClass(mode: ThemeMode): string {
  if (!isWindows) return "";
  if (!windowsMicaBackdrop) return "bg-chrome";
  return mode === "system" ? "" : "bg-chrome/95";
}

const majorVersion = Number.parseInt(platform.version, 10);
export const macosLiquidGlass = isMacos && majorVersion >= 26;
export const iosLiquidGlass = isIos && majorVersion >= 26;
export const appleLiquidGlass = macosLiquidGlass || iosLiquidGlass;

const frosted = { backdropFilter: "blur(24px)" } satisfies ViewStyle;
export const continuousCornerStyle: ViewStyle | undefined = isMacos || isIos
  ? { borderCurve: "continuous" }
  : undefined;

// 原生材质配置：
// - macOS < 26 用 AppKit NSVisualEffectView（底色须透明以透出系统模糊，不可叠高不透明 bg-popover）
// - macOS/iOS 26+ 用 Liquid Glass（不要在玻璃上叠高不透明实色压平折射）
// - Windows 11 浮层用 Acrylic/blur
// - iOS < 26 用 UIBlurEffect material
export const macosPopoverBackdrop: { backdrop: MacOsBackdrop } | undefined = isMacos && !macosLiquidGlass
  ? { backdrop: { material: "popover", blending: "withinWindow" } }
  : undefined;
export const macosSidebarBackdrop: { backdrop: MacOsBackdrop } | undefined = isMacos && !macosLiquidGlass
  ? { backdrop: { material: "sidebar", blending: "behindWindow" } }
  : undefined;
export const windowsBlurBackdrop: { backdrop: WindowsBackdrop } | undefined = isWindows
  ? { backdrop: { material: "blur" } }
  : undefined;
export const iosChromeBackdrop: { backdropMaterial: BackdropMaterial } | undefined = isIos && !iosLiquidGlass
  ? { backdropMaterial: "chrome" }
  : undefined;
export const iosPopoverBackdrop: { backdropMaterial: BackdropMaterial } | undefined = isIos && !iosLiquidGlass
  ? { backdropMaterial: "regular" }
  : undefined;
export const androidRipple: AndroidHostProps | undefined = isAndroid
  ? { ripple: { foreground: true } }
  : undefined;

// 浮层（下拉菜单、日期选择、悬浮提示）：
// - Apple 26+：纯 Liquid Glass（透明底色，由系统折射与材质提供前景可读性）
// - macOS < 26：透明底色 + AppKit popover vibrancy
// - iOS < 26：透明底色 + UIBlurEffect regular
// - Windows：轻微模糊 + 高可读性 popover 底色 + Fluent 投影
// - Linux / Android：不透明 popover 底色
export const floatingSurfaceStyle: ViewStyle | undefined = appleLiquidGlass
  ? { ...frosted, glassEffect: "regular", borderCurve: "continuous" }
  : isMacos || isIos
    ? { ...frosted, borderCurve: "continuous" }
    : isWindows
      ? frosted
      : undefined;
export const floatingSurfaceClass = appleLiquidGlass || isMacos || isIos
  ? "bg-transparent"
  : isWindows
    ? "bg-popover/92 shadow-lg"
    : "bg-popover";
export const floatingSurfaceBorderClass = appleLiquidGlass
  ? "border-0"
  : "border border-border";

// 移动端悬浮控制条与状态胶囊：iOS 26+ 用纯 Liquid Glass 胶囊，iOS < 26 回退至系统 chrome 模糊材质。
export const iosFloatingChromeStyle: ViewStyle | undefined = iosLiquidGlass
  ? { ...frosted, glassEffect: "regular", borderCurve: "continuous" }
  : isIos
    ? { ...frosted, borderCurve: "continuous" }
    : undefined;
export const iosFloatingChromeClass = iosLiquidGlass
  ? "bg-transparent shadow-lg"
  : isIos
    ? "border border-border/70 bg-transparent shadow-md"
    : "border border-border bg-card shadow-md";

// 确认框的说明文字需要比短菜单更稳定的可读性：
// - Apple 26+：Liquid Glass 配合较深遮罩保证正文对比度
// - macOS < 26：透明底色 + AppKit popover vibrancy 配合深遮罩
// - Windows：高可读性 Fluent 弹层
export const compactDialogSurfaceClass = appleLiquidGlass
  ? "bg-popover/25"
  : isMacos
    ? "bg-transparent"
    : isWindows
      ? "bg-popover/94"
      : "bg-card";
export const compactDialogBackdropClass = appleLiquidGlass || isMacos ? "bg-overlay/75" : "bg-overlay";
export const compactDialogTextClass = appleLiquidGlass || isMacos ? "text-popover-foreground" : "text-muted-foreground";

export function applyPlatformTheme() {
  if (!(platform.os in overrides)) return;

  const common = commonTheme.cssVars;
  const platformPalette = overrides[platform.os as PlatformThemeKey];
  setTheme({
    cssVars: {
      theme: { ...common.theme, ...platformPalette.theme },
      light: { ...common.light, ...platformPalette.light },
      dark: { ...common.dark, ...platformPalette.dark },
    },
  });
}
