import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { analyzeCommonJsStaticFixture } from "../../../tests/fixtures/javascriptCommonJsAnalysis.js";

const load = (expression: string) =>
  analyzeCommonJsStaticFixture(
    `const path=require("path");const{BrowserWindow}=require("electron");
    const page=\`file://\${__dirname}/constant.html\`;
    const win=new BrowserWindow();win.loadURL(${expression});`,
  );

const DIRECTORY = "/app/main";

it.each([
  ["`file://${__dirname}/index.html`"],
  ['"file://" + __dirname + "/index.html"'],
  ['"file://" + path.join(__dirname, "../build/index.html")'],
  ['`file://${path.join(__dirname, "index.html")}`'],
  ['`file://${path.resolve(__dirname, "pages", "index.html")}`'],
  ["`file://${__dirname}/index.html#/settings`"],
  ["`file://${__dirname}/index.html?theme=${theme}`"],
])("resolves the page that loadURL(%s) opens", (expression) => {
  const url = new Function(
    "__dirname",
    "path",
    "theme",
    `return ${expression};`,
  )(DIRECTORY, path.posix, "dark") as string;
  const page = path.posix.relative(
    DIRECTORY,
    fileURLToPath(url, { windows: false }),
  );
  expect(load(expression).role_paths).toMatchObject([
    {
      role: "renderer",
      path: page,
      path_base: "source-directory",
      resolution_context: "filesystem-expression",
      mechanism: "call:win.loadURL",
    },
  ]);
});

it("resolves a page URL held in a constant", () => {
  expect(load("page").role_paths).toMatchObject([
    { role: "renderer", path: "constant.html", path_base: "source-directory" },
  ]);
});

it.each([
  ["`file://${root}/index.html`"],
  ["`file://${__dirname}/${name}.html`"],
  ["`file://${__dirname}index.html`"],
  ["`http://${__dirname}/index.html`"],
  ["`file://host${__dirname}/index.html`"],
  ["`file://${__dirname}/a%20b.html`"],
  ['`file://${path.join(__dirname, "a#b.html")}`'],
])("keeps the page of loadURL(%s) unknown", (expression) => {
  const analysis = load(expression);
  expect(analysis.role_paths).toEqual([]);
  expect(
    analysis.analysis_coverage.semantics.unknown_findings,
  ).toBeGreaterThan(0);
});
