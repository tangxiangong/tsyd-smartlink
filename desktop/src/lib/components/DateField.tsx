import { useMemo, useState } from "react";
import { addMonths, buildCalendarDays, formatCalendarMonthTitle, parseIsoDate, weekdayLabels } from "$lib/date-picker";
import { useI18n } from "$lib/i18n-react";
import { buttonBase, fieldLabel, fieldLabelText, inputBase } from "$lib/ui";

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
  const selectedDate = parseIsoDate(value) ?? new Date();
  const [open, setOpen] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1));
  const days = useMemo(() => buildCalendarDays(visibleMonth), [visibleMonth]);
  const weekdays = useMemo(() => weekdayLabels(locale), [locale]);

  function selectDate(nextValue: string) {
    onChange(nextValue);
    setOpen(false);
  }

  return (
    <div className={`${fieldLabel} relative ${className}`}>
      <span className={fieldLabelText}>{label}</span>
      <button
        className={`liquid-date-trigger ${inputBase} flex h-10 items-center justify-between text-left font-semibold tabular-nums`}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setVisibleMonth(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1));
          setOpen((current) => !current);
        }}
      >
        <span>{value}</span>
        <span aria-hidden="true" className="text-base-content/45">
          v
        </span>
      </button>

      {open && (
        <div className="liquid-date-popover liquid-popover absolute left-0 top-full z-40 mt-1.5 grid w-72 gap-2 rounded-box border p-3">
          <div className="flex items-center justify-between gap-2">
            <button
              className={`liquid-calendar-nav ${buttonBase} btn-square btn-sm`}
              type="button"
              aria-label={t("datePicker.previousMonth")}
              onClick={() => setVisibleMonth((current) => addMonths(current, -1))}
            >
              &lt;
            </button>
            <strong className="text-sm font-bold">{formatCalendarMonthTitle(locale, visibleMonth)}</strong>
            <button
              className={`liquid-calendar-nav ${buttonBase} btn-square btn-sm`}
              type="button"
              aria-label={t("datePicker.nextMonth")}
              onClick={() => setVisibleMonth((current) => addMonths(current, 1))}
            >
              &gt;
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[0.68rem] font-bold text-base-content/50">
            {weekdays.map((weekday) => (
              <span key={weekday}>{weekday}</span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {days.map((day) => {
              const selected = day.isoDate === value;
              return (
                <button
                  key={day.isoDate}
                  className={`liquid-calendar-day btn btn-xs h-8 min-h-0 rounded-field px-0 text-xs font-bold tabular-nums ${
                    selected ? "liquid-calendar-day-active text-primary-content" : day.inMonth ? "btn-ghost" : "btn-ghost liquid-calendar-day-outside"
                  }`}
                  type="button"
                  aria-label={t("datePicker.chooseDate", { date: day.isoDate })}
                  aria-pressed={selected}
                  onClick={() => selectDate(day.isoDate)}
                >
                  {day.dayOfMonth}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
