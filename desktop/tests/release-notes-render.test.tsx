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
