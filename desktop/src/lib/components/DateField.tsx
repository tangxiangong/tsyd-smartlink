import { useEffect, useId, useMemo, useRef, useState } from "react";
import { addMonths, buildCalendarDays, formatCalendarMonthTitle, formatIsoDate, moveCalendarDate, parseIsoDate, weekdayLabels } from "$lib/date-picker";
import { useI18n } from "$lib/i18n-react";
import { buttonBase, fieldLabel, fieldLabelText, inputBase } from "$lib/ui";
import AppIcon from "./AppIcon";

type Props = {
  className?: string;
  label: string;
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

export default function DateField({ className = "", label, ariaLabel, value, onChange, disabled = false }: Props) {
  const { locale, t } = useI18n();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [focusDate, setFocusDate] = useState(() => formatIsoDate(parseIsoDate(value) ?? new Date()));
  const [visibleMonth, setVisibleMonth] = useState(() => parseIsoDate(focusDate)!);
  const days = useMemo(() => buildCalendarDays(visibleMonth), [visibleMonth]);
  const weekdays = useMemo(() => weekdayLabels(locale), [locale]);

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  useEffect(() => {
    if (open) root.current?.querySelector<HTMLButtonElement>(`[data-date="${focusDate}"]`)?.focus();
  }, [open, focusDate]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  function focusDay(next: string) {
    setFocusDate(next);
    const date = parseIsoDate(next)!;
    setVisibleMonth(new Date(date.getFullYear(), date.getMonth(), 1));
  }

  return (
    <div ref={root} className={`${fieldLabel} relative ${className}`} onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    }}>
      <span className={fieldLabelText}>{label}</span>
      <button ref={trigger} className={`liquid-date-trigger ${inputBase} flex items-center justify-between text-left tabular-nums`}
        type="button" aria-label={`${ariaLabel}: ${value || "--"}`} aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
        disabled={disabled} onClick={() => {
          if (open) close();
          else { focusDay(formatIsoDate(parseIsoDate(value) ?? new Date())); setOpen(true); }
        }}>
        <span>{value || "--"}</span>
        <AppIcon name="chevron-left" className="size-3.5 -rotate-90 opacity-60" />
      </button>
      {open && (
        <div id={id} role="dialog" aria-label={ariaLabel} className="liquid-date-popover liquid-popover absolute left-0 top-full z-40 mt-1.5 grid gap-2 rounded-box border p-3">
          <div className="flex items-center justify-between gap-2">
            <button className={`liquid-calendar-nav ${buttonBase} btn-square btn-sm`} type="button" aria-label={t("datePicker.previousMonth")}
              onClick={() => focusDay(formatIsoDate(addMonths(visibleMonth, -1)))}><AppIcon name="chevron-left" className="size-4" /></button>
            <strong className="text-sm font-medium" aria-live="polite">{formatCalendarMonthTitle(locale, visibleMonth)}</strong>
            <button className={`liquid-calendar-nav ${buttonBase} btn-square btn-sm`} type="button" aria-label={t("datePicker.nextMonth")}
              onClick={() => focusDay(formatIsoDate(addMonths(visibleMonth, 1)))}><AppIcon name="chevron-left" className="size-4 rotate-180" /></button>
          </div>
          <div role="grid" aria-label={formatCalendarMonthTitle(locale, visibleMonth)} className="grid gap-1">
            <div role="row" className="grid grid-cols-7 gap-1 text-center text-xs text-base-content/60">
              {weekdays.map((weekday, index) => <span role="columnheader" key={index}>{weekday}</span>)}
            </div>
            {Array.from({ length: 6 }, (_, row) => (
              <div role="row" className="grid grid-cols-7 gap-1" key={row}>
                {days.slice(row * 7, row * 7 + 7).map((day) => (
                  <button key={day.isoDate} role="gridcell" data-date={day.isoDate} type="button"
                    tabIndex={day.isoDate === focusDate ? 0 : -1} aria-selected={day.isoDate === value}
                    aria-current={day.isoDate === formatIsoDate(new Date()) ? "date" : undefined}
                    aria-label={t("datePicker.chooseDate", { date: day.isoDate })}
                    className={`liquid-calendar-day btn btn-xs h-8 min-h-0 rounded-field px-0 text-xs tabular-nums ${day.isoDate === value ? "liquid-calendar-day-active" : day.inMonth ? "btn-ghost" : "btn-ghost liquid-calendar-day-outside"}`}
                    onKeyDown={(event) => {
                      const next = moveCalendarDate(day.isoDate, event.key);
                      if (next) { event.preventDefault(); focusDay(next); }
                    }}
                    onClick={() => { onChange(day.isoDate); close(true); }}>
                    {day.dayOfMonth}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
