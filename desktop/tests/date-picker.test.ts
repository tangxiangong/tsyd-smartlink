import { describe, expect, test } from "bun:test";
import {
  buildCalendarDays,
  formatCalendarMonthTitle,
  formatIsoDate,
  parseIsoDate,
  weekdayLabels,
} from "../src/lib/date-picker";

describe("date picker helpers", () => {
  test("formats calendar labels with the app locale instead of the browser control locale", () => {
    const date = new Date(2026, 5, 9);

    expect(formatCalendarMonthTitle("en", date)).toBe("June 2026");
    expect(formatCalendarMonthTitle("zh-CN", date)).toBe("2026年6月");
    expect(weekdayLabels("en")).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  });

  test("parses and formats ISO date filter values", () => {
    expect(formatIsoDate(new Date(2026, 5, 9))).toBe("2026-06-09");
    expect(parseIsoDate("2026-06-09")).toEqual(new Date(2026, 5, 9));
    expect(parseIsoDate("invalid")).toBeNull();
  });

  test("builds a stable six-week calendar grid with outside-month days", () => {
    const days = buildCalendarDays(new Date(2026, 5, 1));

    expect(days).toHaveLength(42);
    expect(days[0]).toMatchObject({ isoDate: "2026-05-31", inMonth: false });
    expect(days[1]).toMatchObject({ isoDate: "2026-06-01", inMonth: true });
  });
});
