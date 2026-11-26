import { ErrorBoundary, Text, View, locale, localeSettings, mount, platform } from "nsh";
import { Window } from "nsh/desktop";
import { SmartLinkDesktop } from "./src/desktop";
import { SmartLinkMobile } from "./src/mobile/app";
import { t } from "nsh/i18n";
import { normalizeLocale } from "./src/lib/i18n";
import { logError } from "./src/lib/runtime-log";
import { Action } from "./src/ui/controls";
import { applyPlatformTheme } from "./src/ui/appearance";

function AppContent() {
  return <ErrorBoundary fallback={(error, retry) => {
    logError("render.failed", error);
    // 早期渲染失败时偏好可能尚未加载，按系统首选语言选择界面词条。
    const language = () => normalizeLocale(localeSettings().languages[0] ?? locale());
    return <View class="flex-1 items-center justify-center gap-3 bg-background" role="alert">
      <Text class="text-lg font-bold text-foreground">TSYD SmartLink</Text>
      <Text class="text-sm text-muted-foreground">{t("app.interfaceError", { locale: language() })}</Text>
      <Action label={t("common.retry", { locale: language() })} onPress={retry} />
    </View>;
  }}>
    {platform.desktop ? <SmartLinkDesktop /> : <SmartLinkMobile />}
  </ErrorBoundary>;
}

function App() {
  applyPlatformTheme();
  // 显式声明主窗，让它和帮助窗都能在 NSH 0.7 的窗口模型中挂载。
  return platform.desktop ? <Window id="main"><AppContent /></Window> : <AppContent />;
}

mount(App);
