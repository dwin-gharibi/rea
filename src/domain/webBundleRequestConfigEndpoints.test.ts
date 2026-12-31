import { expect, it } from "vitest";

import { analyzeJavaScriptStaticSource } from "../../tests/fixtures/javascriptStaticAnalysis.js";
import { analyzeWebBundleFixture } from "../../tests/support/browser/analyzeWebBundleFixture.js";
import { createWebPageInspection } from "../../tests/support/browser/webPageInspection.js";

const candidates = (source: string) => {
  const inferred = analyzeWebBundleFixture(
    createWebPageInspection([
      {
        source,
        scriptKey: `scr_${"1".repeat(64)}`,
        url: "https://app.example.test/app.js",
        origin: "https://app.example.test",
        cdpHash: "hash",
        language: "JavaScript",
      },
    ]),
  )
    .inferences.filter(({ kind }) => kind === "endpoint_candidate")
    .map(({ value }) => value)
    .sort();
  const { endpoints } = analyzeJavaScriptStaticSource(source);
  expect(
    endpoints.every(({ interpretation }) => interpretation === "candidate"),
  ).toBe(true);
  expect(endpoints.map(({ value }) => value).sort()).toEqual(inferred);
  return inferred;
};

it.each([
  ['axios({ method: "put", url: "/api/profile", data });', "/api/profile"],
  ['axios("/api/session", { method: "delete" });', "/api/session"],
  ['api.request({ url: "/api/items", method: "post" });', "/api/items"],
  ["n.default.request({ url: `/api/team` });", "/api/team"],
  ['$.ajax({ type: "PUT", url: "/api/cart" });', "/api/cart"],
  ['jQuery.ajax("/api/orders", { method: "DELETE" });', "/api/orders"],
  ['api.request({ url: "/old", ...{}, url: "/api/new" });', "/api/new"],
])("reads the request target of %s", (source, target) => {
  expect(candidates(source)).toEqual([target]);
});

it.each([
  "api.request({ url: target });",
  'api.request({ url: "/old", ...overrides });',
  'api.request({ [key]: 1, method: "GET" });',
  'permissions.request({ origins: ["https://example.test/"] });',
  'router.push({ url: "/settings" });',
  "axios(config);",
])("does not invent a request target for %s", (source) => {
  expect(candidates(source)).toEqual([]);
});
