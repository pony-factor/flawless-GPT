const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { monthName, conversationId, eligibleConversation, privateDefaultProject, findMonthlyProject, organize } = require("../../../js/composer/monthly-chat-projects.js");

const id = "01234567-89ab-cdef-0123-456789abcdef";
const projectId = "g-p-0123456789abcdef0123456789abcdef";
const at = new Date(2026, 11, 6, 12).getTime();
const candidate = { id, at, text: "An ordinary question" };
const name = monthName(new Date(at));
const project = { id: projectId, display: { name }, memory_scope: "global" };
const data = () => ({
  conversation_id: id, gizmo_id: null, create_time: at / 1000,
  mapping: {
    user: { message: { author: { role: "user" }, content: { parts: [candidate.text] } } },
    assistant: { message: { author: { role: "assistant" }, status: "finished_successfully" } },
  },
});
function harness({ projects = [], record, conversation = data(), failCreate = false, valid = () => true } = {}) {
  const calls = [];
  const state = record ? { month: record } : {};
  const storage = {
    async get(key) { return { [key]: state[key] }; },
    async set(value) { Object.assign(state, value); },
    async remove(key) { delete state[key]; },
  };
  const request = async (url, method = "GET", body) => {
    calls.push({ url, method, body });
    if (url.startsWith("/backend-api/gizmos/snorlax/sidebar?")) {
      return { items: projects.map(gizmo => ({ gizmo: { gizmo } })), cursor: null };
    }
    if (url === "/backend-api/projects" && method === "POST") {
      if (failCreate) throw new Error("Network interrupted");
      projects.push(project);
      return { id: projectId };
    }
    if (url === "/backend-api/conversation/" + id) {
      if (method === "PATCH") conversation.gizmo_id = body.gizmo_id;
      return structuredClone(conversation);
    }
    throw new Error("Unexpected request");
  };
  return { calls, state, run: () => organize({ request, storage, key: "month", candidate, valid }) };
}

test("ordinary conversation route and local calendar month only", () => {
  assert.equal(name, "December 2026");
  assert.equal(monthName(new Date(2027, 0, 1)), "January 2027");
  assert.equal(conversationId("/c/" + id), id);
  assert.equal(conversationId("/"), null);
  assert.equal(conversationId("/g/" + projectId + "/c/" + id), null);
  assert.equal(conversationId("/share/" + id), null);
});

test("rejects old, unrelated, temporary, custom GPT, or previously assigned chats", () => {
  assert.equal(eligibleConversation(data(), candidate), true);
  for (const override of [
    { create_time: at / 1000 - 3600 }, { conversation_id: "other" },
    { gizmo_id: projectId }, { gizmo_type: "gpt" }, { is_temporary: true },
    { is_do_not_remember: true }, { conversation_template_id: projectId },
    { is_archived: true }, { is_visible: false }, { mapping: {} },
  ]) assert.equal(eligibleConversation({ ...data(), ...override }, candidate), false);
  assert.equal(eligibleConversation(data(), { ...candidate, text: "Different message" }), false);
});

test("creates a default-memory project, verifies it, and patches only the new conversation", async () => {
  const h = harness();
  assert.equal(await h.run(), true);
  assert.deepEqual(h.calls.filter(call => call.method !== "GET"), [
    { url: "/backend-api/projects", method: "POST", body: { name, instructions: "", memory_scope: "unset" } },
    { url: "/backend-api/conversation/" + id, method: "PATCH", body: { gizmo_id: projectId } },
  ]);
  assert.equal(h.state.month.id, projectId);
  assert.equal(h.calls.at(-1).method, "GET");
});

test("reuses the confirmed monthly project without creating another", async () => {
  const h = harness({ projects: [project] });
  assert.equal(await h.run(), true);
  assert.equal(h.calls.filter(call => call.method === "POST").length, 0);
});

test("does not move into an ambiguous or shared project", async () => {
  assert.equal(privateDefaultProject({ ...project, memory_scope: "project_v2" }), false);
  assert.equal(privateDefaultProject({ ...project, is_shared: true }), false);
  assert.equal(privateDefaultProject({ ...project, memory_scope: undefined }), false);
  for (const projects of [[{ ...project, memory_scope: "project_v2" }], [project, { ...project, id: "g-p-ffffffffffffffffffffffffffffffff" }]]) {
    const h = harness({ projects });
    await assert.rejects(h.run());
    assert.equal(h.calls.some(call => call.method !== "GET"), false);
  }
});

test("searches all project pages before deciding to create", async () => {
  let page = 0;
  const found = await findMonthlyProject(async url => {
    if (++page === 1) return { items: [], cursor: "next" };
    assert.match(url, /cursor=next/);
    return { items: [{ gizmo: { gizmo: project } }], cursor: null };
  }, name);
  assert.deepEqual(found, project);
});

test("uncertain project creation is not replayed", async () => {
  const h = harness({ failCreate: true });
  await assert.rejects(h.run(), /Network interrupted/);
  assert.equal(h.state.month.pending, true);
  await assert.rejects(h.run(), /pending/);
  assert.equal(h.calls.filter(call => call.method === "POST").length, 1);
  assert.equal(h.calls.some(call => call.method === "PATCH"), false);
});

test("cancels if the route or composer changes during the read phase", async () => {
  let checks = 0;
  const h = harness({ projects: [project], valid: () => ++checks < 3 });
  assert.equal(await h.run(), false);
  assert.equal(h.calls.some(call => call.method !== "GET"), false);
});

test("opt-in setting is available in both settings views and script does not navigate", () => {
  const read = file => fs.readFileSync(path.join(__dirname, "../../..", file), "utf8");
  for (const file of ["popup.html", "options.html"]) {
    assert.match(read(file), /id="monthly-chat-projects" type="checkbox"/);
    assert.doesNotMatch(read(file), /id="monthly-chat-projects"[^>]*checked/);
  }
  const scripts = JSON.parse(read("manifest.json")).content_scripts;
  assert.ok(scripts.some(entry => entry.js?.includes("js/composer/monthly-chat-projects.js")));
  const source = read("js/composer/monthly-chat-projects.js");
  assert.doesNotMatch(source, /location\.(?:assign|replace|reload)\s*\(|history\.(?:pushState|replaceState)\s*\(|location\.href\s*=/);
  assert.match(source, /event\.isTrusted/);
  assert.match(source, /Dispatch reference:/);
});
