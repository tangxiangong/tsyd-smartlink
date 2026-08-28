// Shared class helpers. Everything is expressed in daisyUI semantic tokens so
// the two clinical themes (cpr-light / cpr-dark) drive colour automatically.

export const surface = "liquid-surface rounded-box border border-base-300 shadow-sm";

export const softSurface = "liquid-soft-surface rounded-box border border-base-300";

// daisyUI already paints a focus ring on .btn/.input; this keeps bespoke
// clickable elements (nav items, segments) consistent and keyboard-visible.
export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export const buttonBase = "btn btn-sm sm:btn-md font-semibold";

export const primaryButton = "btn-primary";

export const ghostButton = "btn btn-ghost btn-sm sm:btn-md font-semibold";

export const statusClasses = {
  ok: "badge-success",
  warn: "badge-warning",
  danger: "badge-error",
  info: "badge-info",
  muted: "badge-neutral"
} as const;

export type Tone = keyof typeof statusClasses;

// Status badge: soft fill + a leading status dot (colour is never the only cue,
// the label text always states the state too).
export function statusBadge(tone: Tone) {
  return `badge badge-soft ${statusClasses[tone]} gap-1.5 font-semibold before:size-1.5 before:rounded-full before:bg-current before:content-['']`;
}

export function plainBadge(tone: Tone) {
  return `badge badge-soft ${statusClasses[tone]} font-semibold`;
}

export const pageShell = "grid gap-4 sm:gap-5";
export const pageHeading = "flex flex-wrap items-start justify-between gap-3";
export const eyebrow = "m-0 text-xs font-bold uppercase tracking-wide text-primary";
export const pageTitle = "m-0 text-xl font-bold text-base-content sm:text-2xl";

export const fieldLabel = "form-control grid min-w-0 gap-1.5";
export const fieldLabelText = "text-xs font-semibold text-base-content/60";
export const inputBase = "input input-bordered w-full";
export const selectBase = "select select-bordered w-full";

export const cardPanel = surface;
export const softCardPanel = softSurface;
