import assert from "node:assert/strict";
import { test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReleaseNotesPanel } from "../src/lib/components/DesktopSettings";

test("release notes render a level-one Markdown heading without its marker", () => {
  const markup = renderToStaticMarkup(
    <ReleaseNotesPanel
      emptyText="暂无更新说明"
      notes={["## v0.2.2", "", "# TSYD SmartLink Desktop v0.2.2", "", "## 更新公告"].join("\n")}
      title="更新说明"
      version="0.2.2"
    />,
  );

  assert.match(markup, />TSYD SmartLink Desktop v0\.2\.2<\/h4>/);
  assert.doesNotMatch(markup, /># TSYD SmartLink Desktop/);
  assert.match(markup, />更新公告<\/h4>/);
});

test("release notes support GFM and reject executable markup", () => {
  const markup = renderToStaticMarkup(<ReleaseNotesPanel emptyText="Empty" title="Notes" version="1.0.0" notes={[
    "**Bold** and *italic* and `code`", "", "1. First", "2. Second", "",
    "- Parent", "  - Child", "", "[Website](https://example.com)", "",
    "| Feature | Status |", "| --- | --- |", "| Update | Ready |", "",
    "```text", "sample", "```", "", "<script>alert(1)</script>", "[unsafe](javascript:alert%281%29)",
  ].join("\n")} />);
  for (const fragment of ["<strong>Bold</strong>", "<em>italic</em>", "<ol", "<ul", "<table", "<pre", 'href="https://example.com"']) {
    assert.ok(markup.includes(fragment), fragment);
  }
  assert.doesNotMatch(markup, /<script|href="javascript:/);
});

test("release notes preserve ordered list starts and fenced code languages", () => {
  const markup = renderToStaticMarkup(<ReleaseNotesPanel emptyText="Empty" title="Notes" version="1.0.0" notes={'3. Third\n4. Fourth\n\n```rust\nfn main() {}\n```'} />);
  assert.match(markup, /<ol start="3"/);
  assert.match(markup, /language-rust/);
});
