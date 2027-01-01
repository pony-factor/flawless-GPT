const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function fixture(fetchGitHub, tokens = [], graphqlFetch = null, stored = {}, now = Date.now) {
  let listener;
  const context = vm.createContext({
    URL, atob, TextDecoder, Date: { now }, TokenVault: { loadTokens: async () => tokens }, fetchGitHub,
    fetch: graphqlFetch,
    githubHeaders: token => ({ Authorization: 'Bearer ' + token }),
    chrome: {
      runtime: { id: 'extension', onMessage: { addListener(fn) { listener = fn; } } },
      storage: { local: {
        get: async defaults => structuredClone({ ...defaults, ...stored }),
        set: async values => Object.assign(stored, structuredClone(values)),
      } },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve('../../../js/links/github-link-preview.js'), 'utf8'), context);
  return { context, listener };
}
test('commit preview returns display data and patches', async () => {
  const f = fixture(async (url, token) => {
    assert.equal(url, 'https://api.github.com/repos/owner/repo/commits/abcdef1');
    assert.equal(token, '');
    return { commit: { message: 'Fix preview\n\nDetails', author: { name: 'Author', date: '2026-10-05' } }, stats: { additions: 2, deletions: 1 }, files: [{ filename: 'file.js', additions: 2, deletions: 1, patch: '+change', raw_url: 'excluded' }] };
  });
  const result = await f.context.loadGitHubLinkPreview('https://github.com/owner/repo/commit/abcdef1');
  assert.equal(result.title, 'Fix preview');
  assert.equal(result.body, 'Details');
  assert.equal(result.files[0].patch, '+change');
  assert.equal(result.files[0].raw_url, undefined);
});
test('PR file failure still returns the description', async () => {
  const f = fixture(async url => {
    if (url.includes('/files?')) throw new Error('Unavailable');
    return { title: 'PR title', body: 'Description', state: 'closed', merged_at: 'today', user: { login: 'author' } };
  });
  const result = await f.context.loadGitHubLinkPreview('https://github.com/owner/repo/pull/123/files');
  assert.equal(result.title, 'PR title');
  assert.equal(result.details, 'Merged · author');
  assert.match(result.note, /diffs could not be loaded/);
});
test('private access retries with saved credentials only at the fixed API origin', async () => {
  const f = fixture(async (url, token) => {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    if (!token) throw new Error('Not found');
    return { full_name: 'owner/repo', private: true, description: 'Private description', stargazers_count: 0 };
  }, [{ token: 'fixture-credential' }]);
  const result = await f.context.loadGitHubLinkPreview('https://github.com/owner/repo');
  assert.equal(result.body, 'Private description');
  assert.equal(JSON.stringify(result).includes('fixture-credential'), false);
});
test('rejects foreign origins, credentials, unsupported routes, and encoded separators', () => {
  const f = fixture();
  for (const url of ['https://github.com.evil.test/owner/repo', 'https://user@github.com/owner/repo', 'http://github.com/owner/repo', 'https://github.com/owner/repo/settings', 'https://github.com/owner%2frepo/repo']) {
    assert.throws(() => f.context.githubPreviewRoute(url));
  }
});
test('message listener rejects callers outside the ChatGPT content script', () => {
  const f = fixture();
  let response;
  const accepted = f.listener({ type: 'load-github-link-preview', url: 'https://github.com/owner/repo' }, { id: 'extension', url: 'https://evil.test/' }, value => { response = value; });
  assert.equal(accepted, false);
  assert.equal(response.ok, false);
});

test('settings can request just an issue title without loading preview details', async () => {
  const requests = [];
  const f = fixture(async url => {
    requests.push(url);
    return { title: 'Keep the conversation in place', body: 'Fixture body' };
  });
  const result = await new Promise(resolve => {
    const accepted = f.listener({ type: 'load-github-issue-title', url: 'https://github.com/owner/repo/issues/42' },
      { id: 'extension', url: 'chrome-extension://extension/options.html#dashboard' }, resolve);
    assert.equal(accepted, true);
  });
  assert.deepEqual(Object.keys(result).sort(), ['ok', 'title']);
  assert.equal(result.title, 'Keep the conversation in place');
  assert.deepEqual(requests, ['https://api.github.com/repos/owner/repo/issues/42']);
  const pr = await new Promise(resolve => {
    const accepted = f.listener({ type: 'load-github-issue-title', url: 'https://github.com/owner/repo/pull/42' },
      { id: 'extension', url: 'chrome-extension://extension/options.html#dashboard' }, resolve);
    assert.equal(accepted, true);
  });
  assert.deepEqual(Object.keys(pr).sort(), ['ok', 'title']);
  assert.equal(pr.title, 'Keep the conversation in place');
  assert.deepEqual(requests, ['https://api.github.com/repos/owner/repo/issues/42', 'https://api.github.com/repos/owner/repo/pulls/42']);
  await assert.rejects(f.context.loadGitHubLinkPreview('https://github.com/owner/repo', true), /Expected a GitHub issue or pull request/);
});

test('issue titles are shared across concurrent callers and survive a worker restart', async () => {
  const stored = {};
  let now = 1000;
  let requests = 0;
  const worker = () => fixture(async () => ({ title: `GitHub title ${++requests}` }), [], null, stored, () => now);
  const url = 'https://github.com/owner/repo/issues/42';
  const first = worker().context;
  const titles = await Promise.all([
    first.loadCachedGitHubIssueTitle(url),
    first.loadCachedGitHubIssueTitle('https://github.com/Owner/Repo/issues/42?ignored=true'),
  ]);
  assert.deepEqual(titles.map(result => result.title), ['GitHub title 1', 'GitHub title 1']);
  const restarted = worker().context;
  assert.equal((await restarted.loadCachedGitHubIssueTitle(url)).title, 'GitHub title 1');
  assert.equal(requests, 1);
  now += 24 * 60 * 60 * 1000;
  assert.equal((await restarted.loadCachedGitHubIssueTitle(url)).title, 'GitHub title 2');
});

test('unavailable issue titles are retried after a short pause across reloads', async () => {
  const stored = {};
  let now = 1000;
  let requests = 0;
  const worker = () => fixture(async () => {
    if (++requests === 1) throw new Error('Unavailable');
    return { title: 'Available again' };
  }, [], null, stored, () => now).context;
  const url = 'https://github.com/owner/repo/issues/42';
  assert.equal((await worker().loadCachedGitHubIssueTitle(url)).title, '');
  assert.equal((await worker().loadCachedGitHubIssueTitle(url)).title, '');
  assert.equal(requests, 1);
  now += 5 * 60 * 1000;
  assert.equal((await worker().loadCachedGitHubIssueTitle(url)).title, 'Available again');
});


test('previews source files and navigable directories through the Contents API', async () => {
  const f = fixture(async url => {
    const route = new URL(url);
    if (route.pathname.endsWith('/contents/scripts/branch_name_packs.json')) {
      return { type: 'file', name: 'branch_name_packs.json', size: 13, encoding: 'base64',
        content: Buffer.from('{"version":1}', 'utf8').toString('base64') };
    }
    if (route.pathname.endsWith('/contents/scripts')) {
      return [{ name: 'branch_name_packs.json', path: 'scripts/branch_name_packs.json', type: 'file' }];
    }
    throw new Error('GitHub returned 404');
  });
  const blob = await f.context.loadGitHubLinkPreview(
    'https://github.com/owner/repo/blob/main/scripts/branch_name_packs.json'
  );
  assert.equal(blob.kind, 'file');
  assert.equal(blob.text, '{"version":1}');
  assert.equal(blob.parentUrl, 'https://github.com/owner/repo/tree/main/scripts');
  const directory = await f.context.loadGitHubLinkPreview('https://github.com/owner/repo/tree/main/scripts');
  assert.equal(directory.kind, 'directory');
  assert.equal(directory.entries[0].url,
    'https://github.com/owner/repo/blob/main/scripts/branch_name_packs.json');
});

test('finds references that contain slashes and preserves markdown display', async () => {
  const requests = [];
  const f = fixture(async url => {
    const parsed = new URL(url);
    requests.push(parsed.pathname + parsed.search);
    if (parsed.pathname.endsWith('/contents/docs/guide.md')
        && parsed.searchParams.get('ref') === 'feature/preview') {
      return { type: 'file', name: 'guide.md', size: 6, encoding: 'base64',
        content: Buffer.from('# Test', 'utf8').toString('base64') };
    }
    throw new Error('GitHub returned 404');
  });
  const result = await f.context.loadGitHubLinkPreview(
    'https://github.com/owner/repo/blob/feature/preview/docs/guide.md'
  );
  assert.equal(result.ref, 'feature/preview');
  assert.equal(result.markdown, true);
  assert.equal(result.text, '# Test');
  assert.ok(requests.some(route => route.includes('feature%2Fpreview')));
});

test('lists common GitHub page types with navigable links', async () => {
  const f = fixture(async url => {
    if (url.endsWith('/repos/owner/repo/releases?per_page=50')) {
      return [{ name: 'Version one', tag_name: 'v1', html_url: 'https://github.com/owner/repo/releases/tag/v1' }];
    }
    throw new Error('Unexpected endpoint');
  });
  const result = await f.context.loadGitHubLinkPreview('https://github.com/owner/repo/releases');
  assert.equal(result.entries[0].url, 'https://github.com/owner/repo/releases/tag/v1');
  assert.equal(f.context.githubPreviewRoute('https://github.com/owner/repo/actions').kind, 'actions');
  assert.equal(f.context.githubPreviewRoute('https://github.com/owner/repo/branches').kind, 'branches');
});


test('GitHub Discussions use authenticated GraphQL and preserve comments', async () => {
  const fetchGraphQL = async (url, options) => {
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer discussion-token');
    const body = JSON.parse(options.body);
    assert.equal(body.variables.number, 5);
    return { ok: true, json: async () => ({ data: { repository: { discussion: {
      title: 'Discussion topic', body: 'Details', author: { login: 'writer' },
      comments: { nodes: [{ body: 'Reply', url: 'https://github.com/owner/repo/discussions/5#comment-1',
        author: { login: 'commenter' } }] },
    } } } }) };
  };
  const f = fixture(() => { throw new Error('REST should not be used'); },
    [{ token: 'discussion-token' }], fetchGraphQL);
  const result = await f.context.loadGitHubLinkPreview('https://github.com/owner/repo/discussions/5');
  assert.equal(result.title, 'Discussion topic');
  assert.equal(result.comments[0].author, 'commenter');
  assert.equal(JSON.stringify(result).includes('discussion-token'), false);
});

test('Discussions report the missing access rather than leaking credentials', async () => {
  const f = fixture(() => null);
  await assert.rejects(
    f.context.loadGitHubLinkPreview('https://github.com/owner/repo/discussions'),
    /Connect a GitHub account with Discussions read access/
  );
});
