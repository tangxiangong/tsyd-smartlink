import { describe, expect, test } from "bun:test";
import { paginateLogs, paginationItems } from "../src/lib/log-view";

describe("paginateLogs", () => {
  test("shows the latest 10 records on the first page without reordering them", () => {
    const logs = Array.from({ length: 65 }, (_, index) => `log-${index}`);

    expect(paginateLogs(logs, 1)).toEqual({
      items: logs.slice(0, 10),
      page: 1,
      pageSize: 10,
      totalItems: 65,
      totalPages: 7,
      startIndex: 1,
      endIndex: 10,
    });
  });

  test("returns later records and clamps pages after filtered data shrinks", () => {
    const logs = Array.from({ length: 45 }, (_, index) => `log-${index}`);

    expect(paginateLogs(logs, 2).items).toEqual(logs.slice(10, 20));
    expect(paginateLogs(logs, 99)).toMatchObject({
      items: logs.slice(40),
      page: 5,
      startIndex: 41,
      endIndex: 45,
    });
    expect(paginateLogs([], -4)).toMatchObject({
      items: [],
      page: 1,
      totalItems: 0,
      totalPages: 1,
      startIndex: 0,
      endIndex: 0,
    });
  });
});

describe("paginationItems", () => {
  test("shows every page for short result sets", () => {
    expect(paginationItems(2, 4)).toEqual([1, 2, 3, 4]);
  });

  test("keeps the current page visible between stable edge links", () => {
    expect(paginationItems(1, 12)).toEqual([1, 2, 3, 4, 5, "ellipsis-end", 12]);
    expect(paginationItems(6, 12)).toEqual([1, "ellipsis-start", 5, 6, 7, "ellipsis-end", 12]);
    expect(paginationItems(12, 12)).toEqual([1, "ellipsis-start", 8, 9, 10, 11, 12]);
  });
});
