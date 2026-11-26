import { Image, Scroll, View, colorScheme, safeArea, type JSX } from "nsh";
import { NavPage, type StatusBar } from "nsh/base";
import brandLogo from "../../shared/assets/logo.png";
import { helpContent, helpTopicIds, type HelpTopicId } from "../lib/help-content";
import { localeLabels } from "../lib/i18n";
import { formatBytes } from "../lib/log-storage";
import { notificationDeviceTypes } from "../lib/notification-settings";
import type { ThemeMode } from "../lib/types";
import type { Preferences } from "../preferences";
import { HelpArticle, SettingsNotice, aboutAppName, createDiagnosticsSettings } from "../settings";
import { Action, Choice, NavigationRow } from "../ui/controls";
import { FormRow, FormSection, FormSwitch } from "../ui/mobile-form";
import { isAndroid, isIos } from "../ui/appearance";

/**
 * 系统导航栏：Android 需要显式跟随应用的浅色/深色背景，否则深色模式下仍是浅色顶栏；
 * iOS 不设背景色，保留系统半透明导航栏、iOS 26 液态玻璃与滚动边缘效果。
 */
export const pageHeader = isIos ? "text-foreground tint-primary" : "bg-background text-foreground tint-primary";

/** 状态栏文字与图标跟随应用内主题（而非仅系统外观），避免手动切明暗时出现暗底暗字或亮底亮字。 */
export function mobileStatusBar(): StatusBar {
  return { foreground: colorScheme() === "dark" ? "light" : "dark" };
}

// 手机端不提供串口连接，帮助中不列出串口主题。
const topics = helpTopicIds.filter(id => id !== "serial");

/** 手机设置：分组列表，开关使用系统控件；帮助与关于进入下一层。 */
export function MobileSettings(props: {
  onCheckUpdates: () => void; preferences: Preferences; initialized: Promise<void>; version: string;
  onHelp: (topic: HelpTopicId) => void; onAbout: () => void;
}) {
  const { t, locale } = props.preferences;
  const diagnostics = createDiagnosticsSettings(props.initialized);
  const help = () => helpContent[locale()];

  return <View class="w-full max-w-2xl self-center gap-6">
    <Group title={t("settings.general")}>
      <FormRow label={t("toolbar.language")}
        error={props.preferences.languageSaveFailed() ? t("settings.languageSaveFailed") : undefined}>
        <View class="w-36"><Choice compact hideLabel label={t("toolbar.language")} value={locale()}
          items={Object.entries(localeLabels).map(([value, title]) => ({ value, title }))}
          onChange={props.preferences.selectLocale} /></View>
      </FormRow>
      <FormRow separated label={t("toolbar.theme")}
        error={props.preferences.themeSaveFailed() ? t("settings.themeSaveFailed") : undefined}>
        <View class="w-36"><Choice compact hideLabel label={t("toolbar.theme")} value={props.preferences.theme()}
          items={[
            { value: "system", title: t("toolbar.themeSystem") }, { value: "light", title: t("toolbar.themeLight") },
            { value: "dark", title: t("toolbar.themeDark") },
          ]} onChange={value => props.preferences.selectTheme(value as ThemeMode)} /></View>
      </FormRow>
    </Group>

    <Each of={notificationDeviceTypes}>{device => {
      const name = () => t(`settings.notifications.${device()}`);
      return <Group title={`${t("settings.notifications")} · ${name()}`}>
        <FormSwitch label={t("realtime.warning")}
          accessibilityLabel={`${name()} · ${t("realtime.warning")}`}
          checked={props.preferences.notifications()[device()].warning}
          onChange={checked => void props.preferences.changeNotification(device(), "warning", checked)} />
        <FormSwitch separated label={t("realtime.faultLabel")}
          accessibilityLabel={`${name()} · ${t("realtime.faultLabel")}`}
          checked={props.preferences.notifications()[device()].fault}
          onChange={checked => void props.preferences.changeNotification(device(), "fault", checked)} />
      </Group>;
    }}</Each>
    <If when={props.preferences.notificationSaveFailed()}>
      <SettingsNotice error text={t("settings.notificationsSaveFailed")} />
    </If>

    <Group title={t("settings.cache")}>
      <FormRow label={t("settings.cache")} hint={diagnostics.size() == null ? "--" : formatBytes(diagnostics.size()!)}>
        <Action label={t(diagnostics.clearing() ? "settings.clearing" : "settings.clearCache")} variant="danger-outline"
          busy={diagnostics.clearing()} disabled={diagnostics.clearing() || !diagnostics.size()} onPress={() => void diagnostics.clear()} />
      </FormRow>
      <FormSwitch separated label={t("settings.debugLogs")} hint={t("settings.debugLogsHint")}
        checked={diagnostics.health()?.debugEnabled ?? false}
        disabled={diagnostics.debugBusy() || !diagnostics.health()} onChange={checked => void diagnostics.debug(checked)} />
    </Group>
    <If when={diagnostics.logUnavailable() || !!diagnostics.health()?.droppedEvents || diagnostics.notice() !== null}>
      <View class="gap-2 px-4">
        <If when={diagnostics.logUnavailable()}>
          <SettingsNotice error text={t("settings.logUnavailable")} />
        </If>
        <If when={diagnostics.health()?.droppedEvents}>{count => (
          <SettingsNotice error text={t("settings.logDropped", { count: count() })} />
        )}</If>
        <If when={diagnostics.notice()}>{message => <SettingsNotice error={message() !== "cleared"} text={t(`settings.${message()}`)} />}</If>
      </View>
    </If>

    <Group title={help().title}>
      <Each of={topics}>{(topic, index) =>
        <NavigationRow separated={index() > 0} label={help().topics[topic()].title}
          onPress={() => props.onHelp(topic())} />}
      </Each>
    </Group>

    <Group title={t("toolbar.about")}>
      <If when={isAndroid}><NavigationRow label={t("toolbar.checkUpdates")} onPress={props.onCheckUpdates} /></If>
      <NavigationRow separated={isAndroid} label={t("toolbar.about")}
        hint={`${aboutAppName()} · ${t("about.version", { version: props.version })}`} onPress={props.onAbout} />
    </Group>
    <Image src={brandLogo} class="h-8 w-20 self-center object-contain opacity-70" accessibilityLabel={t("app.logoAlt")} />
  </View>;
}

/** 手机设置分组：iOS 为无描边的 Inset Grouped 圆角组，Android 为描边卡片 + 主色组标题。 */
function Group(props: { title: string; children?: JSX.Element }) {
  return <FormSection title={props.title}>{props.children}</FormSection>;
}

/** 帮助主题页：正文之后列出其他主题，便于连续阅读。 */
export function MobileHelp(props: { topic: HelpTopicId; preferences: Preferences; onTopic: (topic: HelpTopicId) => void }) {
  const { locale } = props.preferences;
  const content = () => helpContent[locale()];
  return <NavPage title={content().topics[props.topic].title} class="flex-1 bg-background" headerClass={pageHeader}
    statusBar={mobileStatusBar()}>
    <Scroll class="flex-1" contentClass="gap-8 px-5 pt-4" contentStyle={{ paddingBottom: safeArea().bottom + 24 }}>
      <HelpArticle topic={props.topic} narrow preferences={props.preferences} />
      <FormSection title={content().contents}>
        <Each of={topics.filter(id => id !== props.topic)}>{(topic, index) =>
          <NavigationRow separated={index() > 0} label={content().topics[topic()].title} onPress={() => props.onTopic(topic())} />}
        </Each>
      </FormSection>
    </Scroll>
  </NavPage>;
}
