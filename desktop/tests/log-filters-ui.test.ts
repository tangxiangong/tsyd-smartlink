import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

describe("log filters", () => {
  test("start collapsed and remain user-toggleable for every device profile", () => {
    const source = readFileSync("src/lib/components/LogsPage.tsx", "utf8");

    expect(source).toContain("const [filtersOpen, setFiltersOpen] = useState(false)");
    expect(source).toContain("aria-expanded={filtersOpen}");
    expect(source).toContain("onClick={() => setFiltersOpen((open) => !open)}");
    expect(source).toContain("{filtersOpen && (");
    expect(source).not.toContain('type="search"');
    expect(source).not.toContain("setQuery");
  });
});
