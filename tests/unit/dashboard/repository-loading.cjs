const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");

function tokenSignature(tokens) {
  return createHash("sha256")
    .update(JSON.stringify(tokens.map(({ label, token, cacheKey }) => [
      label || "",
      cacheKey || token,
    ])))
    .digest("hex");
}

function jsonResponse(payload) {
  return { ok: true, status: 200, json: async () => payload };
}

function makeRepository(index) {
  return {
    id: index + 1,
    name: `repo-${index + 1}`,
    full_name: `octo/repo-${index + 1}`,
    html_url: `https://github.com/octo/repo-${index + 1}`,
    description: "",
    private: false,
    fork: false,
    archived: false,
    pushed_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
    language: "JavaScript",
    stargazers_count: 0,
    owner: {
      login: "octo",
      avatar_url: "https://avatars.githubusercontent.com/u/1",
      type: "User",
    },
  };
}

function createWorker({ storage = {}, loadTokens, fetchImpl }) {
  const source = fs.readFileSync(require.resolve("../../../js/core/service-worker.js"), "utf8");
  const local = { ...storage };
  const tokenCalls = [];
  const tabCalls = [];
  const { promise: completeCacheWrite, resolve: resolveCompleteCacheWrite } = Promise.withResolvers();
  let messageListener = null;
  const chrome = {
    storage: {
      local: {
        get: async (defaults = {}) => {
          const values = { ...defaults };
          for (const key of Object.keys(defaults)) {
            if (Object.prototype.hasOwnProperty.call(local, key)) values[key] = local[key];
          }
          return values;
        },
        set: async (values) => {
          Object.assign(local, values);
          if (values.repositoryPayloadCacheV3?.complete) {
            resolveCompleteCacheWrite(values.repositoryPayloadCacheV3);
          }
        },
      },
      session: {
        get: async (defaults = {}) => ({ ...defaults }),
        set: async () => {},
        remove: async () => {},
      },
    },
    runtime: {
      onMessage: { addListener(listener) { messageListener = listener; } },
      onInstalled: { addListener() {} },
      openOptionsPage: async () => {},
      getURL: (path) => `chrome-extension://test/${path}`,
    },
    tabs: {
      query: async () => [],
      sendMessage: async () => {},
      create: async (options) => { tabCalls.push(["create", options]); return { id: 1 }; },
      update: async (id, options) => { tabCalls.push(["update", id, options]); return {}; },
    },
  };
  const context = {
    chrome,
    console,
    crypto: webcrypto,
    fetch: fetchImpl,
    importScripts() {},
    TextEncoder,
    URL,
    TokenVault: {
      async loadTokens(options = {}) {
        tokenCalls.push(options);
        return loadTokens(options);
      },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  // Ignore the service worker's intentional startup token-migration read.
  tokenCalls.length = 0;

  async function send(message, sender = {}) {
    return new Promise((resolve, reject) => {
      if (!messageListener) {
        reject(new Error("service worker message listener was not registered"));
        return;
      }
      const handled = messageListener(message, sender, resolve);
      if (!handled) resolve(undefined);
    });
  }

  return { local, send, tokenCalls, tabCalls, completeCacheWrite };
}

test("bulk merge navigates only its originating ChatGPT tab", async () => {
  const worker = createWorker({ loadTokens: async () => [], fetchImpl: async () => assert.fail("Unexpected network request") });
  const message = { type: "open-chat-dispatcher", sameTab: true };
  const sender = { url: "https://chatgpt.com/", frameId: 0, tab: { id: 42 } };
  assert.equal((await worker.send(message, sender)).ok, true);
  assert.equal(JSON.stringify(worker.tabCalls), JSON.stringify([
    ["update", 42, { url: "chrome-extension://test/chat-dispatcher.html" }],
  ]));
  for (const invalid of [{}, { ...sender, frameId: 1 }, { ...sender, url: "https://example.com/" }, { ...sender, tab: { id: -1 } }]) {
    assert.equal((await worker.send(message, invalid)).ok, false);
  }
  assert.equal(worker.tabCalls.length, 1, "invalid senders do not navigate or create tabs");
  assert.equal((await worker.send({ type: "open-chat-dispatcher" })).ok, true);
  assert.equal(JSON.stringify(worker.tabCalls[1]), JSON.stringify([
    "create", { url: "chrome-extension://test/chat-dispatcher.html" },
  ]));
});

test("repository cache hits do not refresh GitHub App credentials or depend on the access token", async () => {
  const cacheKey = "github-app:stable-session";
  const oldToken = {
    label: "GitHub App",
    token: "old-access-token",
    cacheKey,
    refreshable: true,
  };
  let networkCalls = 0;
  const worker = createWorker({
    storage: {
      ownerOrder: [],
      repositoryPayloadCacheV3: {
        fetchedAt: Date.now(),
        tokenSignature: tokenSignature([oldToken]),
        ownerOrder: [],
        complete: true,
        payload: {
          mode: "authenticated",
          ownerOrder: [],
          repositories: [{
            id: 1,
            name: "cached",
            fullName: "octo/cached",
            url: "https://github.com/octo/cached",
            description: "",
            isPrivate: false,
            isFork: false,
            isArchived: false,
            pushedAt: "2026-10-01T00:00:00Z",
            updatedAt: "2026-10-01T00:00:00Z",
            language: "JavaScript",
            stars: 0,
            owner: {
              login: "octo",
              displayName: "Octo",
              avatarUrl: "",
              type: "User",
            },
          }],
        },
      },
    },
    loadTokens: ({ refresh }) => [{
      ...oldToken,
      token: refresh === false ? "rotated-access-token" : "refreshed-access-token",
    }],
    fetchImpl: async () => {
      networkCalls += 1;
      throw new Error("cache hit should not fetch GitHub");
    },
  });

  const payload = await worker.send({ type: "load-repositories" });
  assert.equal(payload.ok, true);
  assert.equal(payload.cached, true);
  assert.equal(payload.repositories[0].fullName, "octo/cached");
  assert.deepEqual(worker.tokenCalls.map(({ refresh }) => refresh), [false]);
  assert.equal(networkCalls, 0);
});

test("cold repository loads return a first-page payload while the complete refresh is still paging", { timeout: 5000 }, async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => makeRepository(index));
  let releaseSecondPage;
  const secondPageGate = new Promise((resolve) => {
    releaseSecondPage = resolve;
  });
  let repoPageCalls = 0;

  const worker = createWorker({
    storage: { ownerOrder: [] },
    loadTokens: async () => [{
      label: "GitHub App",
      token: "access-token",
      cacheKey: "github-app:stable-session",
      refreshable: true,
    }],
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/user/repos") {
        repoPageCalls += 1;
        const page = Number(parsed.searchParams.get("page"));
        if (repoPageCalls === 1) return jsonResponse(firstPage);
        if (page === 1) return jsonResponse(firstPage);
        await secondPageGate;
        return jsonResponse([]);
      }
      if (parsed.pathname === "/users/octo") {
        return jsonResponse({ login: "octo", name: "Octo" });
      }
      if (parsed.pathname === "/user") {
        return jsonResponse({ login: "octo" });
      }
      if (parsed.pathname === "/search/issues") {
        return jsonResponse({ total_count: 0, items: [] });
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    },
  });

  const payload = await worker.send({ type: "load-repositories" });
  assert.equal(payload.ok, true);
  assert.equal(payload.cached, false);
  assert.equal(payload.partial, true);
  assert.equal(payload.refreshing, true);
  assert.equal(payload.repositories.length, 100);
  assert.equal(payload.repositories[0].owner.displayName, "octo");
  assert.equal(payload.ownerOrder.length, 0);

  const cachedPartial = await worker.send({ type: "load-repositories" });
  assert.equal(cachedPartial.cached, true);
  assert.equal(cachedPartial.partial, true);

  releaseSecondPage();
  const refreshed = await worker.completeCacheWrite;
  assert.equal(refreshed.payload.repositories[0].owner.displayName, "Octo");
});


test("GitHub App interaction searches use explicit issue types and replace the old cache", { timeout: 5000 }, async () => {
  const interactionQueries = [];
  const localRepository = makeRepository(0);
  const upstreamRepository = {
    ...makeRepository(1),
    id: 500,
    name: "stellar-docs",
    full_name: "stellar/stellar-docs",
    html_url: "https://github.com/stellar/stellar-docs",
    owner: {
      login: "stellar",
      avatar_url: "https://avatars.githubusercontent.com/u/14994003",
      type: "Organization",
    },
  };

  const worker = createWorker({
    storage: {
      ownerOrder: [],
      repositoryPayloadCacheV2: {
        fetchedAt: Date.now(),
        tokenSignature: tokenSignature([{
          label: "GitHub App",
          token: "access-token",
          cacheKey: "github-app:stable-session",
        }]),
        ownerOrder: [],
        complete: true,
        payload: {
          mode: "authenticated",
          ownerOrder: [],
          repositories: [localRepository],
          searchRepositories: [localRepository],
        },
      },
    },
    loadTokens: async () => [{
      label: "GitHub App",
      token: "access-token",
      cacheKey: "github-app:stable-session",
      refreshable: true,
    }],
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/user/repos") {
        return jsonResponse([localRepository]);
      }
      if (parsed.pathname === "/user") {
        return jsonResponse({ login: "octo" });
      }
      if (parsed.pathname === "/search/issues") {
        const query = parsed.searchParams.get("q");
        interactionQueries.push(query);
        assert.match(query, / is:(issue|pull-request)$/);
        if (query.endsWith("is:issue")) {
          return jsonResponse({ total_count: 0, items: [] });
        }
        return jsonResponse({
          total_count: 1,
          items: [{
            repository_url: "https://api.github.com/repos/stellar/stellar-docs",
          }],
        });
      }
      if (parsed.pathname === "/repos/stellar/stellar-docs") {
        return jsonResponse(upstreamRepository);
      }
      if (parsed.pathname === "/users/octo") {
        return jsonResponse({ login: "octo", name: "Octo" });
      }
      throw new Error(`Unexpected GitHub request: ${url}`);
    },
  });

  const initial = await worker.send({ type: "load-repositories" });
  assert.deepEqual(
    Array.from(initial.repositories, ({ fullName }) => fullName),
    ["octo/repo-1"],
  );
  assert.deepEqual(
    Array.from(initial.searchRepositories, ({ fullName }) => fullName),
    ["octo/repo-1"],
  );

  const refreshed = await worker.completeCacheWrite;
  assert.deepEqual(interactionQueries, ["involves:octo is:issue", "involves:octo is:pull-request"]);
  assert.deepEqual(
    Array.from(refreshed.payload.repositories, ({ fullName }) => fullName),
    ["octo/repo-1"],
  );
  assert.deepEqual(
    Array.from(refreshed.payload.searchRepositories, ({ fullName }) => fullName).sort(),
    ["octo/repo-1", "stellar/stellar-docs"],
  );
});

test("wide repository search results are anchored below the search field", () => {
  const stylesheet = fs.readFileSync(
    require.resolve("../../../css/dashboard/inline-toolbar-search.css"),
    "utf8",
  );
  const wideRule = stylesheet.match(
    /@container \(min-width: 821px\) \{([\s\S]*?)\n\}/,
  )?.[1] || "";

  assert.doesNotMatch(wideRule, /^\s*bottom:\s*0;/m);
  assert.match(stylesheet, /\.ghrc-search-results \{[\s\S]*?top: calc\(100% \+ 6px\)/);
});


test("manual search override verifies a repository using any configured GitHub token", async () => {
  const requests = [];
  const upstream = {
    ...makeRepository(0),
    name: "stellar-docs",
    full_name: "stellar/stellar-docs",
    html_url: "https://github.com/stellar/stellar-docs",
    owner: { login: "stellar", avatar_url: "", type: "Organization" },
  };
  const worker = createWorker({
    loadTokens: async () => [
      { label: "limited", token: "limited-token" },
      { label: "allowed", token: "allowed-token" },
    ],
    fetchImpl: async (url, options = {}) => {
      requests.push({ url, auth: options.headers.Authorization });
      if (options.headers.Authorization === "Bearer allowed-token") {
        return jsonResponse(upstream);
      }
      return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) };
    },
  });

  const result = await worker.send({
    type: "lookup-custom-search-repository",
    fullName: "stellar/stellar-docs",
  });
  assert.equal(result.ok, true);
  assert.equal(result.repository.fullName, "stellar/stellar-docs");
  assert.equal(result.repository.owner.login, "stellar");
  assert.deepEqual(requests.map(({ auth }) => auth), [
    "Bearer limited-token",
    "Bearer allowed-token",
  ]);
  assert.equal(worker.local.customRepositorySearchOverrides, undefined);
});

test("manual search override rejects invalid names before network access", async () => {
  let calls = 0;
  const worker = createWorker({
    loadTokens: async () => [],
    fetchImpl: async () => { calls += 1; throw new Error("Unexpected request"); },
  });

  for (const name of ["https://github.com/octo/repo", "../../private", "not-a-slug"]) {
    const response = await worker.send({
      type: "lookup-custom-search-repository",
      fullName: name,
    });
    assert.equal(response.ok, false);
    assert.match(response.error, /owner\/name/);
  }
  assert.equal(calls, 0);
});

test("manual search override reports inaccessible repositories without saving them", async () => {
  const worker = createWorker({
    loadTokens: async () => [],
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      json: async () => ({ message: "Not Found" }),
    }),
  });

  const response = await worker.send({
    type: "lookup-custom-search-repository",
    fullName: "octo/missing",
  });
  assert.equal(response.ok, false);
  assert.match(response.error, /not found or inaccessible/i);
  assert.equal(worker.local.customRepositorySearchOverrides, undefined);
});

const dashboardSender = { url: "https://chatgpt.com/", frameId: 0, tab: { id: 42 } };

function makeOrganizationRepository(index, login = "example-org", isPrivate = false) {
  const repository = makeRepository(index);
  return {
    ...repository,
    private: isPrivate,
    full_name: `${login}/${repository.name}`,
    html_url: `https://github.com/${login}/${repository.name}`,
    owner: { login, avatar_url: "", type: "Organization" },
  };
}

test("organization override indexes every page and unions private access across existing credentials", async () => {
  const requests = [];
  const worker = createWorker({
    loadTokens: async () => [{ token: "a" }, { token: "b" }, { token: "b" }],
    fetchImpl: async (value, { headers }) => {
      const url = new URL(value);
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(url.pathname, "/orgs/example-org/repos");
      assert.equal(url.searchParams.get("type"), "all");
      assert.equal(url.searchParams.get("per_page"), "100");
      const page = Number(url.searchParams.get("page"));
      requests.push([headers.Authorization, page]);
      if (headers.Authorization === "Bearer a") {
        return jsonResponse(page === 1
          ? Array.from({ length: 100 }, (_, index) => makeOrganizationRepository(index))
          : [makeOrganizationRepository(100, "example-org", true)]);
      }
      return jsonResponse([
        makeOrganizationRepository(0, "Example-Org"),
        makeOrganizationRepository(101, "example-org", true),
        makeOrganizationRepository(102, "other-owner"),
      ]);
    },
  });
  const result = await worker.send({ type: "lookup-custom-search-organization", login: "example-org" }, dashboardSender);
  assert.equal(result.ok, true);
  assert.equal(result.organization.repositories.length, 102);
  assert.equal(result.organization.repositories.filter(repo => repo.isPrivate).length, 2);
  assert.equal(result.organization.publicOnly, false);
  assert.equal(result.organization.unavailableTokens, 0);
  assert.deepEqual(requests, [["Bearer a", 1], ["Bearer a", 2], ["Bearer b", 1]]);
  assert.equal(worker.local.customRepositorySearchOrganizations, undefined);
});

test("organization override uses public fallback without sending credentials and accepts an empty org", async () => {
  const worker = createWorker({
    loadTokens: async () => [{ token: "expired" }],
    fetchImpl: async (value, { headers }) => {
      const url = new URL(value);
      if (headers.Authorization) {
        return { ok: false, status: 401, json: async () => ({ message: "Expired" }) };
      }
      assert.equal(url.searchParams.get("type"), "public");
      return jsonResponse([]);
    },
  });
  const result = await worker.send({ type: "lookup-custom-search-organization", login: "empty-org" }, dashboardSender);
  assert.equal(result.ok, true);
  assert.equal(result.organization.login, "empty-org");
  assert.equal(result.organization.repositories.length, 0);
  assert.equal(result.organization.publicOnly, true);
  assert.equal(result.organization.unavailableTokens, 1);
});

test("organization override rejects invalid senders, path injection, and an interrupted listing", async () => {
  let requests = 0;
  const worker = createWorker({
    loadTokens: async () => [],
    fetchImpl: async (value) => {
      requests += 1;
      const page = new URL(value).searchParams.get("page");
      return page === "1"
        ? jsonResponse(Array.from({ length: 100 }, (_, index) => makeOrganizationRepository(index)))
        : { ok: false, status: 403, json: async () => ({ message: "Rate limit" }) };
    },
  });
  const message = { type: "lookup-custom-search-organization", login: "example-org" };
  for (const sender of [{}, { ...dashboardSender, frameId: 1 }, { ...dashboardSender, url: "https://chatgpt.com.example.test/" }]) {
    assert.equal((await worker.send(message, sender)).ok, false);
  }
  assert.equal((await worker.send({ ...message, login: "example-org/repos" }, dashboardSender)).ok, false);
  assert.equal(requests, 0);
  const interrupted = await worker.send(message, dashboardSender);
  assert.equal(interrupted.ok, false);
  assert.match(interrupted.error, /No changes were saved/);
  assert.equal(requests, 2);
});
