import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";

const read = (file) => readFileSync(`dist/${file}`, "utf8");
const app = JSON.parse(read("app.json"));
const workspace = app.subPackages.find((pkg) => pkg.root === "workspace");
assert.ok(workspace, "Device pages must remain in the workspace subpackage");
assert.deepEqual(app.pages, ["pages/overview/overview"]);

function filesIn(directory = "") {
  return readdirSync(`dist/${directory}`, { withFileTypes: true }).flatMap((entry) => {
    const file = posix.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(file) : [file];
  });
}

const files = filesIn();
for (const file of files.filter((file) => file.endsWith(".wxss"))) {
  const css = read(file);
  assert.doesNotMatch(css, /\d(?:PX|Px)\b/, `${file} contains Skyline-incompatible pixel units`);
  assert.doesNotMatch(css, /(?<!:):(?:before|after)\b/, `${file} contains shortened pseudo-elements`);
  assert.doesNotMatch(css, /:active\b|\[(?:disabled|aria-disabled)[^\]]*\]/, `${file} needs native state classes`);
  assert.doesNotMatch(css, /(?:font-variant-numeric|overflow-wrap|clip|cursor):/, `${file} contains unsupported declarations`);
  assert.doesNotMatch(css, /@media\s*\((?:prefers-reduced-|max-width)/, `${file} contains unsupported media queries`);
}
const mainFiles = files.filter((file) => !file.startsWith("workspace/"));
for (const file of mainFiles) {
  if (file.endsWith(".js")) {
    for (const match of read(file).matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
      const target = posix.normalize(posix.join(posix.dirname(file), match[1]));
      assert.ok(!target.startsWith("workspace/"), `${file} synchronously imports ${target}`);
    }
  }
  if (file.endsWith(".wxss")) {
    assert.doesNotMatch(read(file), /@import\s+["'][^"']*workspace\//, `${file} imports subpackage styles`);
  }
}

for (const page of workspace.pages) {
  const route = `workspace/${page}`;
  const script = read(`${route}.js`);
  assert.equal([...script.matchAll(/\bPage\(/g)].length, 1, `${route} must register exactly one page`);
  assert.ok(script.includes(`"${route}"`), `${route} registers a different page`);
  assert.match(read(`${route}.wxss`), /@import "\.\.\/shared\.wxss";/);
  for (const extension of ["json", "wxml"]) read(`${route}.${extension}`);
}
assert.doesNotMatch(read("workspace/shared.js"), /\bPage\(/, "Shared code must not register pages");
assert.match(read("common.js"), /require\.async\(["']\.\/workspace\/xlsx\.js["']\)/);
assert.ok(read("workspace/xlsx.js").length > 0);

const size = (items) => items.reduce((sum, file) => sum + statSync(`dist/${file}`).size, 0);
const mainSize = size(mainFiles);
assert.ok(mainSize < 1.5 * 1024 * 1024, `Main package is too large: ${mainSize} bytes`);
console.log(`Subpackage checks passed: main ${mainSize} bytes; workspace ${size(files) - mainSize} bytes`);
