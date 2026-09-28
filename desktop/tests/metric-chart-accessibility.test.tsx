import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MetricChart from "../src/lib/components/MetricChart";
import { I18nProvider } from "../src/lib/i18n-react";

function renderChart(values: Array<number | null>, targetValues: Array<number | null> = [], times = values.map((_, index) => `10:0${index}`)) {
  return renderToStaticMarkup(
    <I18nProvider>
      <MetricChart label="按压深度" unit="mm" tone="accent" times={times} values={values} targetValues={targetValues} />
    </I18nProvider>,
  );
}

function rows(markup: string) {
  return markup.match(/<tbody>(.*?)<\/tbody>/)?.[1].match(/<tr>.*?<\/tr>/g) ?? [];
}

test("trend data is readable without canvas, with times, units and target values", () => {
  const markup = renderChart([0, 45.25, null], [50, null, 55]);
  expect(markup).toContain('<section class="');
  expect(markup).toContain('aria-label="按压深度历史曲线"');
  expect(markup).toContain('<caption>按压深度历史曲线</caption>');
  expect(markup).toContain('<th scope="col">时间</th>');
  expect(markup).toContain('<th scope="col">实际值 (mm)</th>');
  expect(markup).toContain('aria-hidden="true"');
  expect(rows(markup)).toEqual([
    '<tr><th scope="row">10:00</th><td>0</td><td>50</td></tr>',
    '<tr><th scope="row">10:01</th><td>45.25</td><td>--</td></tr>',
    '<tr><th scope="row">10:02</th><td>--</td><td>55</td></tr>',
  ]);
});

test("series without targets do not invent a target column", () => {
  const markup = renderChart([12, 15], [null, null]);
  expect(markup.match(/scope="col"/g)).toHaveLength(2);
  expect(rows(markup)).toEqual([
    '<tr><th scope="row">10:00</th><td>12</td></tr>',
    '<tr><th scope="row">10:01</th><td>15</td></tr>',
  ]);
});

test("invalid and missing samples stay unknown while valid targets remain readable", () => {
  const markup = renderChart([null, NaN, Infinity], [0, NaN, Infinity], ["10:00", "10:01", "10:02", "10:03"]);
  expect(markup).toContain("暂无有效读数");
  expect(rows(markup)).toEqual([
    '<tr><th scope="row">10:00</th><td>--</td><td>0</td></tr>',
    '<tr><th scope="row">10:01</th><td>--</td><td>--</td></tr>',
    '<tr><th scope="row">10:02</th><td>--</td><td>--</td></tr>',
    '<tr><th scope="row">10:03</th><td>--</td><td>--</td></tr>',
  ]);
  expect(markup).not.toContain("NaN");
  expect(markup).not.toContain("Infinity");
});

test("empty history retains the no-readings message without an empty table", () => {
  const markup = renderChart([]);
  expect(markup).toContain("暂无有效读数");
  expect(markup).not.toContain("<table");
});
