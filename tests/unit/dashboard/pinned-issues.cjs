const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {JSDOM}=require("jsdom");
const {MAX_ISSUES,parseIssueUrl,normalizePinnedIssues,displayTitle}=require("../../../js/dashboard/pinned-issues-model.js");
test("GitHub issue and pull request URLs are canonicalized",()=>{
  assert.deepEqual(parseIssueUrl("https://github.com/pony-factor/flawless-GPT/issues/12?x=y#c"),
    {url:"https://github.com/pony-factor/flawless-GPT/issues/12",owner:"pony-factor",repository:"flawless-GPT",number:12,type:"issues"});
  assert.equal(parseIssueUrl("github.com/o/r/issues/1/").url,"https://github.com/o/r/issues/1");
  assert.deepEqual(parseIssueUrl("https://github.com/pony-factor/flawless-GPT/pull/12?x=y#discussion"),
    {url:"https://github.com/pony-factor/flawless-GPT/pull/12",owner:"pony-factor",repository:"flawless-GPT",number:12,type:"pull"});
  assert.equal(parseIssueUrl("github.com/o/r/PULL/1/").url,"https://github.com/o/r/pull/1");
  for(const url of ["https://evil.example/o/r/issues/1","http://github.com/o/r/issues/1",
    "https://github.com/o/r/pull/0","https://github.com/o/r/issues/0",
    "https://github.com/o/r/pull/1/files","https://github.com/o/r/pulls/1",
    "https://github.com/o/r/issues/1/extra","javascript:alert(1)",
    "https://user:pass@github.com/o/r/issues/1",
    "https://github.com/o/r/issues/9007199254740992"])assert.throws(()=>parseIssueUrl(url));
});
test("normalizer deduplicates, rejects untrusted links and limits labels",()=>{
  const many=Array.from({length:MAX_ISSUES+4},(_,index)=>({
    url:`https://github.com/o/r/issues/${index+1}`,label:"x".repeat(140)}));
  const pins=normalizePinnedIssues([null,{url:"https://github.com/O/R/issues/1",label:"<img onerror=alert(1)>"},
    ...many,{url:"https://evil.example/o/r/issues/8"}]);
  assert.equal(pins.length,MAX_ISSUES);
  assert.equal(pins[0].label,"<img onerror=alert(1)>");
  assert.equal(pins[1].number,2);
  assert.equal(pins[1].label.length,120);
});
test("mixed pins retain types, titles, labels, order and the shared limit",()=>{
  const issue={url:"https://github.com/o/r/issues/1",label:"Issue",title:"Issue title"};
  const pr={url:"https://github.com/o/r/pull/2",label:"",title:"PR title"};
  const pins=normalizePinnedIssues([pr,issue,{url:"https://github.com/O/R/PULL/2?x=y"}]);
  assert.deepEqual(pins.map(({url,label,title,type})=>({url,label,title,type})),[
    {...pr,type:"pull"},{...issue,type:"issues"}]);
  assert.equal(displayTitle(pins[0]),"PR title");
  assert.equal(displayTitle({...pins[0],title:""}),"r PR #2");
  assert.equal(displayTitle(pins[1]),"Issue");
  assert.equal(normalizePinnedIssues([pr,...Array.from({length:MAX_ISSUES},(_,i)=>({
    url:`https://github.com/o/r/issues/${i+1}`
  }))]).length,MAX_ISSUES);
});
test("settings panels and content scripts load pinned issues before Highlights",()=>{
  for(const name of ["options.html","popup.html"]){
    const html=fs.readFileSync(path.join(__dirname,"../../..",name),"utf8");
    assert.ok(html.indexOf('id="pinned-issues-settings"')<html.indexOf('id="highlighted-pages-settings"'));
    assert.ok(html.includes('id="pinned-issue-template"'));
    assert.ok(html.includes("Pinned issues &amp; PRs"));
    assert.ok(html.includes('aria-label="GitHub issue or pull request URL"'));
    assert.ok(html.indexOf("js/dashboard/pinned-issues-model.js")<html.indexOf("js/settings/pinned-issues-options.js"));
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,"../../..","manifest.json"),"utf8"));
  const scripts=manifest.content_scripts.find(x=>x.js.includes("js/dashboard/highlighted-pages.js")).js;
  assert.ok(scripts.indexOf("js/dashboard/pinned-issues-model.js")<scripts.indexOf("js/dashboard/pinned-issues.js"));
  assert.ok(scripts.indexOf("js/dashboard/pinned-issues.js")<scripts.indexOf("js/dashboard/highlighted-pages.js"));
});

test("pinning an issue saves its GitHub title and preserves an explicit label",async()=>{
  const read=file=>fs.readFileSync(path.join(__dirname,"../../..",file),"utf8");
  const dom=new JSDOM(read("options.html"),{runScripts:"outside-only"});
  const {window}=dom;
  const writes=[], requests=[];
  window.chrome={
    storage:{local:{get:async defaults=>defaults,set:async value=>writes.push(value)},onChanged:{addListener(){}}},
    runtime:{sendMessage:async message=>{
      requests.push(message);
      return {ok:true,title:"Keep the conversation in place"};
    }},
  };
  try {
    window.eval(read("js/dashboard/pinned-issues-model.js"));
    window.eval(read("js/settings/pinned-issues-options.js"));
    await new Promise(setImmediate);
    const url=window.document.getElementById("pinned-issue-url");
    const label=window.document.getElementById("pinned-issue-label");
    const pin=window.document.getElementById("add-pinned-issue");
    url.value="https://github.com/owner/repo/issues/42";
    pin.click();
    await new Promise(setImmediate);
    assert.equal(writes.at(-1).pinnedIssues[0].title,"Keep the conversation in place");
    assert.equal(window.document.querySelector(".pinned-issue-name").textContent,"Keep the conversation in place");
    url.value="https://github.com/owner/repo/issues/43";
    label.value="Custom label";
    pin.click();
    await new Promise(setImmediate);
    assert.equal(writes.at(-1).pinnedIssues[1].label,"Custom label");
    assert.equal(requests.length,1);
    url.value="https://github.com/owner/repo/pull/44";
    pin.click();
    await new Promise(setImmediate);
    assert.equal(writes.at(-1).pinnedIssues[2].title,"Keep the conversation in place");
    assert.equal(requests[1].url,"https://github.com/owner/repo/pull/44");
  } finally {
    window.close();
  }
});


test("pinned issue cards open in the current tab", async () => {
  const dom = new JSDOM(
    "<!doctype html><base target=\"_blank\"><div id=\"github-repositories-for-chatgpt\"></div>",
    { runScripts: "outside-only", pretendToBeVisual: true }
  );
  const { window } = dom;
  const issueUrl = "https://github.com/owner/repo/issues/42";
  window.__ghrcExtensionContext = {
    active: () => true,
    onStop() {},
  };
  window.__ghrcPinnedIssues = {
    normalizePinnedIssues,
    displayTitle: issue => issue.label || issue.title || issue.repository + " #" + issue.number,
    fetchTitle: async () => "",
  };
  window.chrome = {
    storage: {
      local: {
        get: async () => ({
          pinnedIssues: [{ url: issueUrl, title: "Keep the conversation in place" }],
        }),
      },
      onChanged: { addListener() {} },
    },
  };
  try {
    window.eval(fs.readFileSync(path.join(__dirname, "../../..", "js/dashboard/pinned-issues.js"), "utf8"));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    await new Promise(setImmediate);
    const link = window.document.querySelector("#ghrc-pinned-issues a");
    assert.ok(link, "pinned issue link should be rendered");
    assert.equal(link.href, issueUrl);
    assert.equal(link.getAttribute("target"), "_self");
    assert.equal(link.getAttribute("rel"), null);
  } finally {
    window.close();
  }
});
