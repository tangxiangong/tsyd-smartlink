export const surface =
  "border border-[var(--app-border)] bg-[var(--surface)] shadow-[var(--soft-shadow)]";

export const softSurface =
  "border border-[color-mix(in_srgb,var(--app-border)_76%,transparent)] bg-[var(--surface-2)]";

export const focusRing =
  "focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_srgb,var(--accent)_34%,transparent)]";

export const buttonBase =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-[0.45rem] border border-[var(--app-border)] bg-[var(--surface)] px-3 text-[0.875rem] font-[800] text-[var(--app-ink)] transition-colors duration-150 hover:border-[color-mix(in_srgb,var(--accent)_40%,var(--app-border))] hover:bg-[var(--accent-soft)] active:translate-y-px";

export const primaryButton =
  "!border-[var(--accent)] !bg-[var(--accent)] !text-white hover:!border-[var(--accent-strong)] hover:!bg-[var(--accent-strong)]";

export const ghostButton =
  "inline-flex min-h-8 items-center justify-center gap-2 rounded-[0.42rem] border border-transparent bg-transparent px-3 text-[0.84rem] font-[850] text-[var(--app-muted)] hover:border-[var(--app-border)] hover:bg-[var(--surface)] hover:text-[var(--app-ink)] active:translate-y-px";

export const statusBadgeBase =
  "badge inline-flex min-h-0 items-center gap-1.5 rounded-full border-0 px-2.5 py-1 text-[0.75rem] font-[800] leading-tight before:size-[0.45rem] before:rounded-full before:bg-current before:content-['']";

export const plainBadgeBase =
  "badge inline-flex min-h-0 rounded-full border-0 px-2.5 py-1 text-[0.75rem] font-[850] leading-tight";

export const statusClasses = {
  ok: "bg-[var(--ok-soft)] text-[var(--ok)]",
  warn: "bg-[var(--warn-soft)] text-[var(--warn)]",
  danger: "bg-[var(--danger-soft)] text-[var(--danger)]",
  info: "bg-[var(--info-soft)] text-[var(--info)]",
  muted: "bg-[var(--surface-3)] text-[var(--app-muted)]"
} as const;

export const pageShell = "grid gap-3";
export const pageHeading = "flex items-start justify-between gap-4";
export const eyebrow = "m-0 text-[0.78rem] font-black text-[var(--accent-strong)]";
export const pageTitle = "mt-0.5 text-[1.42rem] font-black text-[var(--app-ink)]";

export const fieldLabel = "grid min-w-0 gap-1.5";
export const fieldLabelText = "text-[0.72rem] font-[850] text-[var(--app-muted)]";
export const inputBase =
  "input h-9 min-h-0 w-full rounded-[0.42rem] border border-[var(--app-border)] bg-[var(--surface)] px-2.5 text-[var(--app-ink)]";
export const selectBase =
  "select h-9 min-h-0 w-full rounded-[0.42rem] border border-[var(--app-border)] bg-[var(--surface)] px-2.5 text-[var(--app-ink)] disabled:cursor-not-allowed disabled:opacity-70";

export const cardPanel = `rounded-[0.55rem] ${surface}`;
export const softCardPanel = `rounded-[0.55rem] ${softSurface}`;

export function statusBadge(tone: keyof typeof statusClasses) {
  return `${statusBadgeBase} ${statusClasses[tone]}`;
}

export function plainBadge(tone: keyof typeof statusClasses) {
  return `${plainBadgeBase} ${statusClasses[tone]}`;
}
