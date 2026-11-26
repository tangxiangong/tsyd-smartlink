export function formatUsageDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isSafeInteger(seconds) || seconds < 0) return "--:--:--";
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}

/** The firmware supplies a calendar day, independent of the client's time zone. */
export function formatUsageDay(day: number): string {
  if (!Number.isInteger(day) || day < 0 || day > 100_000_000) return "--";
  return new Date(day * 86_400_000).toISOString().slice(0, 10).replaceAll("-", ".");
}
