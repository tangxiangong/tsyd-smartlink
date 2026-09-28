import type { Locale } from "$lib/i18n";

export type CalendarDay = {
  isoDate: string;
  dayOfMonth: number;
  inMonth: boolean;
};

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

export function formatCalendarMonthTitle(locale: Locale, date: Date): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(date);
}

export function weekdayLabels(locale: Locale): string[] {
  const baseSunday = new Date(2026, 5, 7);
  return Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(locale, { weekday: "short" }).format(
      new Date(baseSunday.getFullYear(), baseSunday.getMonth(), baseSunday.getDate() + index),
    ),
  );
}

export function addMonths(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

export function buildCalendarDays(monthDate: Date): CalendarDay[] {
  const monthStart = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
  const gridStart = new Date(monthStart);
  gridStart.setDate(monthStart.getDate() - monthStart.getDay());

  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setDate(gridStart.getDate() + index);
    return {
      isoDate: formatIsoDate(date),
      dayOfMonth: date.getDate(),
      inMonth: date.getMonth() === monthDate.getMonth(),
    };
  });
}

/** Calendar navigation preserves the day where possible, clamping short months. */
export function moveCalendarDate(value: string, key: string): string | null {
  const date = parseIsoDate(value);
  if (!date) return null;
  const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  if (key in offsets) date.setDate(date.getDate() + offsets[key]);
  else if (key === "Home") date.setDate(date.getDate() - date.getDay());
  else if (key === "End") date.setDate(date.getDate() + 6 - date.getDay());
  else if (key === "PageUp" || key === "PageDown") {
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + (key === "PageUp" ? -1 : 1));
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, lastDay));
  } else return null;
  return formatIsoDate(date);
}
