const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const source = fs.readFileSync(require.resolve("../../../js/dashboard/content.js"), "utf8");
const stylesheet = fs.readFileSync(require.resolve("../../../css/dashboard/styles.css"), "utf8");
const highlightsStylesheet = fs.readFileSync(require.resolve("../../../css/dashboard/highlighted-pages.css"), "utf8");
const helper = source.match(/  function chooseWootenLinkPlacement\([\s\S]*?\n  }\n/)?.[0];
assert.ok(helper, "WootenLink placement helper is present");
const choosePlacement = new Function(`${helper}\nreturn chooseWootenLinkPlacement;`)();

test("WootenLink search results open below the footer when there is room", () => {
  const placement = choosePlacement({ top: 350, bottom: 390 }, 280, 900);
  assert.deepEqual(placement, { upward: false, maxHeight: 280 });
});

test("WootenLink search results flip upward when the viewport is tight below", () => {
  const placement = choosePlacement({ top: 650, bottom: 690 }, 280, 800);
  assert.deepEqual(placement, { upward: true, maxHeight: 280 });
});

test("WootenLink search results remain scrollable in the roomiest available direction", () => {
  assert.deepEqual(
    choosePlacement({ top: 140, bottom: 180 }, 250, 300),
    { upward: true, maxHeight: 126 },
  );
  assert.deepEqual(
    choosePlacement({ top: 20, bottom: 60 }, 220, 280),
    { upward: false, maxHeight: 126 },
  );
});

test("WootenLink results are absolutely overlaid and default to opening downward", () => {
  const base = stylesheet.match(/\.ghrc-wooten-link-results \{([^}]+)\}/)?.[1];
  const upward = stylesheet.match(/\.ghrc-wooten-link-results\.ghrc-open-upward \{([^}]+)\}/)?.[1];
  assert.ok(base && upward);
  assert.match(base, /top: calc\(100% \+ 6px\)/);
  assert.match(base, /position: absolute/);
  assert.match(base, /z-index: 4/);
  assert.doesNotMatch(base, /bottom:/);
  assert.match(upward, /bottom: calc\(100% \+ 6px\)/);
  assert.match(upward, /top: auto/);
});

test("reference suggestions stack above the separate Highlights shelf", () => {
  const dashboard = stylesheet.split("#github-repositories-for-chatgpt {")[1]?.split("}")[0];
  const highlights = highlightsStylesheet.split("#ghrc-highlighted-pages.ghrc-highlighted-pages {")[1]?.split("}")[0];
  assert.ok(dashboard && highlights, "both surfaces have a stacking context");
  const layer = (rule) => Number(rule.match(/z-index:\s*(\d+)/)?.[1]);
  assert.ok(layer(dashboard) > layer(highlights), "dashboard popovers must paint above Highlights");
});

test("WootenLink logo links to the homepage beside the search field", () => {
  const form = source.match(/  function createWootenLinkSearch\(\) \{[\s\S]*?\n  \}\n\n  function createDashboardFooter/)?.[0];
  assert.ok(form, "WootenLink search form is present");
  assert.match(form, /markLink = document\.createElement\("a"\)/);
  assert.match(form, /markLink\.href = "https:\/\/wooten\.link\/"/);
  assert.match(form, /markLink\.setAttribute\("aria-label", "Open WootenLink homepage"\)/);
  assert.match(form, /markLink\.append\(mark\)/);
  assert.match(form, /mark\.alt = ""/);
  assert.match(form, /field\.append\(input, submit\)/);
  assert.match(form, /form\.append\(markLink, field, results\)/);
  assert.match(form, /form\.addEventListener\("submit", async \(event\) =>/);
  assert.match(stylesheet, /\.ghrc-wooten-link-mark-link:focus-visible\s*\{/);
});

test("WootenLink logo keeps its natural proportions while only Zipp rotates", () => {
  const mark = stylesheet.match(/\.ghrc-wooten-link-mark \{([^}]+)\}/)?.[1];
  const link = stylesheet.match(/\.ghrc-wooten-link-mark-link \{([^}]+)\}/)?.[1];
  const zipp = fs.readFileSync(require.resolve("../../../css/launchers/wooten-link-zipp.css"), "utf8");
  assert.ok(mark && link);
  assert.match(mark, /height: 24px;/);
  assert.match(mark, /width: auto;/);
  assert.doesNotMatch(mark, /(?:transform|rotate):/);
  assert.match(link, /width: auto;/);
  assert.match(zipp, /transform: rotate\(12deg\);/);
});
