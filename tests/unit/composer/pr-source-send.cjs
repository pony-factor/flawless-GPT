"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validShareUrl, copiedShareUrl, buildSuffix } = require("../../../js/composer/pr-source-send.js");
const share = "https://chatgpt.com/share/12345678-abcd-1234-abcd-123456789abc";
const other = "https://chatgpt.com/s/cx_123ABC";

test("accept only native HTTPS share URLs", () => {
  assert.equal(validShareUrl(share), share);
  assert.equal(validShareUrl(other), other);
  for (const bad of ["https://chatgpt.com/c/123", "http://chatgpt.com/share/123",
    "https://chatgpt.com.evil.example/share/123", share + "?x=1", share + "#x",
    "https://user@chatgpt.com/share/123", "https://chatgpt.com/share/123/extra"]) {
    assert.equal(validShareUrl(bad), "", bad);
  }
});

test("require a changed clipboard or a matching native dialog link", () => {
  assert.equal(copiedShareUrl(share, share, ""), "");
  assert.equal(copiedShareUrl(null, share, ""), "");
  assert.equal(copiedShareUrl(other, share, ""), share);
  assert.equal(copiedShareUrl(share, share, share), share);
  assert.equal(copiedShareUrl(null, share, other), "");
  assert.equal(copiedShareUrl(other, null, share), "");
});

test("use the exact Sweetiebot footer, web-only source and Starlight identity", () => {
  const prompt = buildSuffix(share);
  assert.ok(prompt.endsWith("<details>\n<summary>🔗 Source</summary>\n\n[Web](" + share + ")\n\ncc author @JFWooten4\n\n</details>"));
  assert.match(prompt, /starlight-pony connection for PR creation/);
  assert.match(prompt, /never edit the PR title or description/i);
  assert.match(prompt, /Place every GitHub|place every GitHub/);
  assert.doesNotMatch(prompt, /\[(?:Local|Desktop)\]\(/);
  assert.throws(() => buildSuffix("https://chatgpt.com/c/123"));
  assert.throws(() => buildSuffix(share, "starlight-pony"));
});

test("request a sourced branch pony profile only after confirmed publication", () => {
  const prompt = buildSuffix(share);
  assert.match(prompt, /After GitHub confirms the PR was opened/);
  assert.match(prompt, /return its URL first/);
  assert.match(prompt, /actual PR head branch name/);
  assert.match(prompt, /recognizable appearance, naming history, speaking status, and notable appearances/);
  assert.match(prompt, /original artist or production attribution/);
  assert.match(prompt, /native, swipeable inline image gallery or carousel/);
  assert.match(prompt, /see the actual images immediately without opening individual links/);
  assert.match(prompt, /Do not substitute a list of links, image placeholders, or a Markdown-linked thumbnail grid/);
  assert.match(prompt, /If the native gallery is unavailable, embed each verified direct HTTPS image inline/);
  assert.match(prompt, /only as a fallback/);
  assert.match(prompt, /do not use the post-page URL as the image source/);
  assert.match(prompt, /never add the profile to its title, description, comments, or repository files/);
  assert.match(prompt, /Do not delay publication for the profile/);
  assert.ok(prompt.indexOf("After GitHub confirms") < prompt.indexOf("<details>"));
});
