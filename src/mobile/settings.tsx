import { Image, Scroll, Text, View, appInfo, safeArea, type JSX } from "nsh";
import { NavPage } from "nsh/base";
import { Switch } from "nsh/mobile";
import brandLogo from "../../shared/assets/logo.png";
import { helpContent, helpTopicIds, type HelpTopicId } from "../lib/help-content";
import { localeLabels } from "../lib/i18n";
import { formatBytes } from "../lib/log-storage";
import { notificationDeviceTypes } from "../lib/notification-settings";
import { frontendLogUnavailable } from "../lib/runtime-log";
import type { ThemeMode } from "../lib/types";
import type { Preferences } from "../preferences";
import { HelpArticle, SettingsGroup, SettingsNotice, SettingsRow, createDiagnosticsSettings } from "../settings";
import { Action, Choice, NavigationRow, touchTargetHeight } from "../ui/controls";

/** 系统导航栏跟随应用的浅色/深色主题，否则 Android 深色模式下仍是浅色顶栏。 */
export const pageHeader = "bg-background text-foreground tint-primary";

// 手机端不提供串口连接，帮助中不列出串口主题。
const topics = helpTopicIds.filter(id => id !== "serial");

/** 手机设置：分组列表，开关使用系统控件；帮助与关于进入下一层。 */
export function MobileSettings(props: { preferences: Preferences; onHelp: (topic: HelpTopicId) => void; onAbout: () => void }) {
  const { t, locale } = props.preferences;
  const diagnostics = createDiagnosticsSettings();
  const help = () => helpContent[locale()];
  const version = appInfo().version ?? "--";

  return <View class="w-full max-w-[640px] self-center gap-6">
    <Group title={t("settings.general")}>
      <SettingsRow label={t("toolbar.language")}>
        <View class="w-36"><Choice compact hideLabel label={t("toolbar.language")} value={locale()}
          items={Object.entries(localeLabels).map(([value, title]) => ({ value, title }))}
          onChange={props.preferences.selectLocale} /></View>
      </SettingsRow>
      <SettingsRow separated label={t("toolbar.theme")}>
        <View class="w-36"><Choice compact hideLabel label={t("toolbar.theme")} value={props.preferences.theme()}
          items={[
            { value: "system", title: t("toolbar.themeSystem") }, { value: "light", title: t("toolbar.themeLight") },
            { value: "dark", title: t("toolbar.themeDark") },
          ]} onChange={value => props.preferences.selectTheme(value as ThemeMode)} /></View>
      </SettingsRow>
    </Group>

    <Each of={notificationDeviceTypes}>{device => (
      <Group title={`${t("settings.notifications")} · ${t(`settings.notifications.${device()}`)}`}>
        <SettingsRow label={t("realtime.warning")}>
          <Switch class={touchTargetHeight} accessibilityLabel={`${t(`settings.notifications.${device()}`)} · ${t("realtime.warning")}`}
            checked={props.preferences.notifications()[device()].warning}
            onChange={({ checked }) => void props.preferences.changeNotification(device(), "warning", checked)} />
        </SettingsRow>
        <SettingsRow separated label={t("realtime.faultLabel")}>
          <Switch class={touchTargetHeight} accessibilityLabel={`${t(`settings.notifications.${device()}`)} · ${t("realtime.faultLabel")}`}
            checked={props.preferences.notifications()[device()].fault}
            onChange={({ checked }) => void props.preferences.changeNotification(device(), "fault", checked)} />
        </SettingsRow>
      </Group>
    )}</Each>
    <If when={props.preferences.notificationSaveFailed()}>
      <SettingsNotice error text={t("settings.notificationsSaveFailed")} />
    </If>

    <Group title={t("settings.cache")}>
      <SettingsRow label={t("settings.cache")} hint={diagnostics.size() == null ? "--" : formatBytes(diagnostics.size()!)}>
        <Action label={t(diagnostics.clearing() ? "settings.clearing" : "settings.clearCache")} variant="danger-outline"
          busy={diagnostics.clearing()} disabled={diagnostics.clearing() || !diagnostics.size()} onPress={() => void diagnostics.clear()} />
      </SettingsRow>
      <SettingsRow separated label={t("settings.debugLogs")} hint={t("settings.debugLogsHint")}>
        <Switch class={touchTargetHeight} accessibilityLabel={t("settings.debugLogs")} checked={diagnostics.health()?.debugEnabled ?? false}
          disabled={diagnostics.debugBusy() || !diagnostics.health()} onChange={({ checked }) => void diagnostics.debug(checked)} />
      </SettingsRow>
    </Group>
    <If when={!diagnostics.health()?.available || frontendLogUnavailable() || !!diagnostics.health()?.droppedEvents || diagnostics.notice() !== null}>
      <View class="gap-2 px-4">
        <If when={!diagnostics.health()?.available || frontendLogUnavailable()}>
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
      <NavigationRow label={t("toolbar.about")} hint={`${t("app.name")} · v${version}`} onPress={props.onAbout} />
    </Group>
    <Image src={brandLogo} class="h-8 w-20 self-center object-contain opacity-70" accessibilityLabel={t("app.logoAlt")} />
  </View>;
}

function Group(props: { title: string; children?: JSX.Element }) {
  return <View class="gap-2">
    <Text class="px-4 text-[13px] text-muted-foreground" role="header">{props.title}</Text>
    <SettingsGroup label={props.title}>{props.children}</SettingsGroup>
  </View>;
}

/** 帮助主题页：正文之后列出其他主题，便于连续阅读。 */
export function MobileHelp(props: { topic: HelpTopicId; preferences: Preferences; onTopic: (topic: HelpTopicId) => void }) {
  const { locale } = props.preferences;
  const content = () => helpContent[locale()];
  return <NavPage title={content().topics[props.topic].title} class="flex-1 bg-background" headerClass={pageHeader}>
    <Scroll class="flex-1" contentClass="gap-8 px-5 pt-4" contentStyle={{ paddingBottom: safeArea().bottom + 24 }}>
      <HelpArticle topic={props.topic} narrow preferences={props.preferences} />
      <SettingsGroup label={content().contents}>
        <Each of={topics.filter(id => id !== props.topic)}>{(topic, index) =>
          <NavigationRow separated={index() > 0} label={content().topics[topic()].title} onPress={() => props.onTopic(topic())} />}
        </Each>
      </SettingsGroup>
    </Scroll>
  </NavPage>;
}
