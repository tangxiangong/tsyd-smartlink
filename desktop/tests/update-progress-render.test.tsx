import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateDownloadProgress } from "../src/lib/components/DesktopSettings";
import { I18nProvider } from "../src/lib/i18n-react";

function renderProgress(percent: number | null, finished = false) {
  return renderToStaticMarkup(<I18nProvider><UpdateDownloadProgress progress={{
    downloadedBytes: 1024, totalBytes: percent === null ? null : 2048, percent, finished,
  }} /></I18nProvider>);
}

test("known download size renders the percentage and native progress value", () => {
  const markup = renderProgress(50);
  expect(markup).toContain('value="50"');
  expect(markup).toContain("50%");
  expect(markup).toContain('role="status"');
  expect(markup).toContain("1.0 KiB / 2.0 KiB");
});

test("unknown download size and installation remain indeterminate", () => {
  expect(renderProgress(null)).not.toContain('value=');
  expect(renderProgress(null)).not.toContain('%');
  expect(renderProgress(100, true)).not.toContain('value=');
  expect(renderProgress(100, true)).not.toContain('100%');
});
