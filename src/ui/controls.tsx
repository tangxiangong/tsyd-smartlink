import { Text, View, effect, reduceMotion, signal, type JSX } from "nsh";
import { Button, Checkbox, DatePicker, Dialog, Input, Progress, Select, Switch, Tab, Tabs, Tooltip, type SelectItem } from "nsh/base";
import { AppIcon, type AppIconName, type Tone } from "./AppIcon";

const press = "active:opacity-75 focus-visible:border-ring disabled:opacity-45 transition-colors duration-150 motion-reduce:transition-none";
const button = "flex-row h-8 shrink-0 items-center justify-center gap-2 rounded-(--radius) border border-transparent px-3";
const variants = {
  primary: { surface: "bg-primary hover:opacity-85", text: "text-primary-foreground", icon: "primary-foreground" },
  quiet: { surface: "bg-transparent hover:bg-muted selected:bg-muted", text: "text-foreground", icon: "foreground" },
  outline: { surface: "border-border bg-action-surface hover:bg-muted", text: "text-foreground", icon: "foreground" },
  danger: { surface: "bg-destructive hover:opacity-85", text: "text-destructive-foreground", icon: "destructive-foreground" },
  "danger-outline": { surface: "border-border bg-action-surface hover:bg-muted", text: "text-destructive", icon: "destructive" },
} as const;
const tones: Record<Tone, string> = {
  muted: "text-muted-foreground", primary: "text-primary", success: "text-success",
  warning: "text-warning", destructive: "text-destructive", info: "text-info",
};

export function Action(props: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  variant?: keyof typeof variants;
  icon?: AppIconName;
  iconOnly?: boolean;
  disabled?: boolean;
  selected?: boolean;
  class?: string;
}) {
  const iconDanger = () => props.variant === "danger" && props.iconOnly;
  const appearance = () => variants[props.variant ?? "outline"];
  return (
    <Button class={`${button} ${press} ${iconDanger() ? "bg-transparent hover:bg-destructive/10" : appearance().surface} ${props.iconOnly ? "w-8 px-0" : ""} ${props.class ?? ""}`}
      accessibilityLabel={props.accessibilityLabel ?? props.label} disabled={props.disabled} selected={props.selected} onPress={props.onPress}
      tooltip={props.iconOnly ? <Tooltip class="rounded-(--radius) border border-border bg-popover px-2 py-1">
        <Text class="text-xs text-popover-foreground">{props.label}</Text>
      </Tooltip> : undefined}>
      <If when={props.icon}>{name => <AppIcon name={name()} tone={iconDanger() ? "destructive" : appearance().icon} />}</If>
      <If when={!props.iconOnly}>
        <Text class={`text-sm font-semibold ${appearance().text}`}>{props.label}</Text>
      </If>
    </Button>
  );

}

export function Section(props: { title?: string; actions?: JSX.Element; children?: JSX.Element; class?: string }) {
  return <View class={`shrink-0 gap-3 rounded-(--radius-card) border border-border bg-card p-4 ${props.class ?? ""}`}>
    <If when={props.title}>{title => <View class="flex-row items-center justify-between gap-2">
      <Text class="text-base font-bold text-foreground" role="header">{title()}</Text>
      {props.actions}
    </View>}</If>
    {props.children}
  </View>;
}

export function Heading(props: { title: string; children?: JSX.Element }) {
  return <View class="flex-row min-h-10 shrink-0 items-center justify-between gap-3">
    <Text class="text-2xl font-bold text-foreground" role="header">{props.title}</Text>
    {props.children}
  </View>;
}

export function Copy(props: { text: string; tone?: Tone; small?: boolean }) {
  return <Text class={`${props.small ? "text-xs" : "text-sm"} ${tones[props.tone ?? "muted"]}`}>{props.text}</Text>;
}

export function Badge(props: { label: string; tone?: Tone }) {
  return <View class="shrink-0 self-start rounded-full border border-border bg-card px-2 py-1">
    <Text class={`text-xs font-semibold ${tones[props.tone ?? "muted"]}`}>{props.label}</Text>
  </View>;
}

export function Notice(props: { message: string; tone?: Tone }) {
  return <If when={props.message}>{message => (
    <View class={`shrink-0 rounded-(--radius) border px-3 py-2 ${props.tone === "destructive"
      ? "bg-error-surface border-error-border" : props.tone === "warning"
        ? "bg-warning-surface border-warning-border" : "bg-card border-border"}`} role="alert">
      <Text class={`text-sm ${props.tone === "destructive" || props.tone === "warning" ? "text-foreground" : tones[props.tone ?? "info"]}`}>{message()}</Text>
    </View>
  )}</If>;
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  masked?: boolean;
  numeric?: boolean;
  maxLength?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  autoComplete?: "off" | "one-time-code";
}) {
  return <View class="min-w-0 gap-1">
    <Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text>
    <Input class="h-8 w-full rounded-(--radius-field) border border-input bg-surface px-2 text-sm text-foreground focus:border-ring disabled:opacity-45"
      accessibilityLabel={props.label} value={props.value} placeholder={props.placeholder} disabled={props.disabled} readonly={props.disabled}
      masked={props.masked} keyboardType={props.numeric ? "number-pad" : "default"} autoComplete={props.autoComplete ?? "off"}
      autoCapitalize="none" autoCorrect={false} maxLength={props.maxLength} autoFocus={props.autoFocus}
      onChange={({ value }) => props.onChange(value)} onSubmit={() => props.onSubmit?.()} />
  </View>;
}

export function Choice(props: {
  label: string;
  value: string | null;
  items: SelectItem[];
  onChange: (value: string) => void;
  disabled?: boolean;
  onOpen?: () => void;
  hideLabel?: boolean;
  placeholder?: string;
}) {
  const selected = () => props.items.find(item => "value" in item && item.value === props.value)?.title;
  const title = () => selected() ?? props.placeholder ?? props.label;
  return <View class="min-w-0 gap-1">
    <If when={!props.hideLabel}><Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text></If>
    <Select accessibilityLabel={props.label} value={props.value} items={props.items}
      class="w-full disabled:opacity-45" disabled={props.disabled} onOpen={props.onOpen}
      popupClass="rounded-(--radius) border border-border bg-popover p-1"
      itemClass="h-8 rounded-(--radius) px-2 text-sm text-foreground focus:bg-muted selected:text-primary disabled:opacity-45"
      onChange={event => { if (event.value !== null) props.onChange(event.value); }}
      trigger={<View class="flex-row h-8 items-center justify-between gap-2 rounded-(--radius-field) border border-input bg-card px-2">
        <Text class={selected() === undefined && props.placeholder ? "text-sm text-muted-foreground" : "text-sm text-foreground"} style={{ numberOfLines: 1 }}>{title()}</Text>
        <Text class="text-xs text-muted-foreground">▾</Text>
      </View>} />
  </View>;
}

export function Toggle(props: { label: string; checked: boolean; disabled?: boolean; hideLabel?: boolean; onChange: (value: boolean) => void }) {
  return <Switch class="flex-row min-h-8 items-center gap-2 rounded-(--radius) border border-transparent focus-visible:border-ring"
    trackClass="h-6 w-11 justify-center rounded-full border border-switch-off-border bg-switch-off p-0.5 checked:bg-switch-on checked:border-switch-on disabled:opacity-45 transition-colors duration-150 motion-reduce:transition-none"
    thumbClass="h-[18px] w-[18px] rounded-full bg-switch-thumb checked:translate-x-5 transition-transform duration-150 motion-reduce:transition-none"
    accessibilityLabel={props.label} checked={props.checked} disabled={props.disabled}
    onChange={({ checked }) => props.onChange(checked)}>
    <If when={!props.hideLabel}><Text class="text-sm text-foreground">{props.label}</Text></If>
  </Switch>;
}

export function CheckOption(props: { label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <Checkbox class={`flex-row items-start gap-3 rounded-(--radius-card) border border-transparent bg-muted px-3 py-3 ${press}`}
    accessibilityLabel={`${props.label} · ${props.hint}`} checked={props.checked} disabled={props.disabled}
    indicatorClass="mt-0.5 size-4 shrink-0 items-center justify-center rounded-sm border border-input bg-surface checked:border-primary checked:bg-primary"
    indicator={<If when={props.checked}><Text class="text-xs font-bold text-primary-foreground">✓</Text></If>}
    onChange={({ checked }) => props.onChange(checked)}>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-sm font-semibold text-foreground">{props.label}</Text>
      <Copy text={props.hint} small />
    </View>
  </Checkbox>;
}

export type Option<T> = { id: T; label: string; icon?: AppIconName; disabled?: boolean; hint?: string };
export function Segments<T extends string>(props: {
  label: string;
  items: readonly Option<T>[];
  value: T;
  fill?: boolean;
  cards?: boolean;
  onChange: (value: T) => void;
}) {
  const hasHints = () => props.items.some(item => item.hint);
  return <View role="group" accessibilityLabel={props.label}>
    <Tabs class={`flex-row shrink-0 ${props.cards ? "gap-2" : "gap-1 rounded-(--radius) border border-border bg-muted p-1"} ${props.fill ? "w-full" : ""}`}
      indicatorClass={props.cards ? undefined : "inset-y-1 rounded-(--radius) bg-card"}>
      <Each of={props.items} key={item => item.id}>{item => (
        <Tab selected={props.value === item().id} disabled={item().disabled}
          accessibilityLabel={item().hint ? `${item().label} · ${item().hint}` : item().label}
          class={`items-center justify-center gap-0.5 rounded-(--radius) border px-3 ${press} ${props.cards ? "min-h-12 border-border bg-card selected:border-primary selected:bg-primary/5" : hasHints() ? "min-h-12 border-transparent" : "h-8 border-transparent"} ${props.fill ? "min-w-0 flex-1" : ""}`}
          onPress={() => props.onChange(item().id)}>
          <View class="flex-row items-center justify-center gap-2">
            <If when={item().icon}>{icon => <AppIcon name={icon()} />}</If>
            <Text class={props.value === item().id ? "text-sm font-semibold text-primary" : "text-sm text-foreground"}>{item().label}</Text>
          </View>
          <If when={item().hint}>{hint => <Text class="text-center text-xs font-semibold text-warning">{hint()}</Text>}</If>
        </Tab>
      )}</Each>
    </Tabs>
  </View>;
}

export function Modal(props: {
  title: string;
  open: boolean;
  onClose: () => void;
  locked?: boolean;
  actions?: JSX.Element;
  children?: JSX.Element;
  wide?: boolean;
  width?: number;
}) {
  return <Dialog open={props.open} accessibilityLabel={props.title}
    class="m-auto max-h-[90%] max-w-[95%] shrink-1 gap-4 rounded-(--radius-dialog) border border-border bg-surface p-5"
    style={{ width: props.width ?? (props.wide ? 760 : 480) }}
    backdropClass="bg-overlay" animation={reduceMotion() ? "none" : "fade"}
    closeOnEscape={!props.locked} closeOnBackdropPress={!props.locked}
    onOpenChange={({ open }) => { if (!open) props.onClose(); }}>
    <View class="flex-row min-h-8 items-center justify-between gap-3">
      <Text class="min-w-0 flex-1 text-base font-semibold text-popover-foreground" role="header">{props.title}</Text>
      {props.actions}
    </View>
    {props.children}
  </Dialog>;
}

export function ProgressBar(props: { label: string; percent?: number | null; tone?: Tone }) {
  const color = () => props.tone === "warning" ? "bg-warning" : props.tone === "destructive" ? "bg-destructive" : "bg-primary";
  return <Progress accessibilityLabel={props.label} value={props.percent ?? undefined} indeterminate={props.percent == null}
    class="shrink-0 gap-1" trackClass="h-2 overflow-hidden rounded-full bg-border"
    indicatorClass={`h-full rounded-full ${color()} ${props.percent == null ? "w-1/4" : ""}`}>
    <Copy small text={props.label} />
  </Progress>;
}

export function InfoLine(props: { label: string; value: string }) {
  return <View class="flex-row min-h-8 items-center justify-between gap-3 border-b border-border py-1">
    <Text class="shrink-0 text-sm text-muted-foreground">{props.label}</Text>
    <Text class="min-w-0 shrink text-right text-sm text-foreground">{props.value}</Text>
  </View>;
}

export function DateChoice(props: {
  label: string; ariaLabel: string; value: string; onChange: (date: string) => void; disabled?: boolean;
  before?: string; after?: string; previousMonthLabel: string; nextMonthLabel: string;
}) {
  const open = signal(false);
  // 日志页签隐藏后仍然挂载，禁用时也需要收掉原生日历浮层。
  effect(() => { if (props.disabled) open.set(false); });

  return <View class="min-w-0 flex-1 gap-1">
    <Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text>
    <DatePicker class="relative w-full disabled:opacity-45" value={props.value || null}
      open={open()} onOpenChange={({ open: next }) => open.set(next)}
      disabled={props.disabled} accessibilityLabel={`${props.ariaLabel}: ${props.value || "--"}`}
      dateFormat="%Y-%m-%d" align="start" offset={6}
      disabledMatcher={{ before: props.before, after: props.after }}
      previousAccessibilityLabel={props.previousMonthLabel} nextAccessibilityLabel={props.nextMonthLabel}
      popupClass="rounded-(--radius-card) border border-border bg-popover p-3 shadow-md"
      headerClass="flex-row items-center gap-2 justify-between" rowClass="flex-row gap-1"
      monthClass="gap-1" itemClass="h-8 min-w-8 rounded-(--radius) border border-transparent text-xs text-foreground tabular-nums hover:bg-muted selected:bg-primary selected:text-primary-foreground disabled:opacity-45 focus-visible:border-ring"
      trigger={<View class="h-8 w-full flex-row items-center justify-between gap-2 rounded-(--radius) border border-input bg-action-surface px-2 hover:bg-muted focus-visible:border-ring active:opacity-75">
        <Text class="text-sm tabular-nums text-foreground">{props.value || "--"}</Text>
        <View class="shrink-0 -rotate-90"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
      </View>}
      onChange={({ value }) => { if (!Array.isArray(value)) props.onChange(value ?? ""); }} />
  </View>;
}
