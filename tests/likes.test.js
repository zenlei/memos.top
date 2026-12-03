const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../assets/js/artalk.js'), 'utf8');
const pageKey = '/memos/example';
const site = 'Test Site';

function setup(serverRequest) {
  const storage = new Map();
  const requests = [];
  const context = vm.createContext({
    siteConfig: { artalk: { server: 'https://artalk.example/', site } },
    URLSearchParams, AbortSignal,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async (input, options) => {
      const url = new URL(input);
      requests.push(url.pathname);
      if (url.pathname.endsWith('/comments')) {
        assert.equal(url.searchParams.get('page_key'), pageKey);
        assert.equal(url.searchParams.get('site_name'), site);
      }
      const [status, data] = await serverRequest(url.pathname, options);
      return { ok: status === 200, status, json: async () => data };
    },
  });
  vm.runInContext(source, context);

  const attributes = new Map();
  const count = { textContent: '' };
  const status = { textContent: '' };
  const button = {
    dataset: { pageKey },
    getAttribute: key => attributes.get(key),
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: key => attributes.delete(key),
    querySelector: () => count,
    closest: () => ({ dataset: { memoId: 'example' }, querySelector: () => status }),
  };
  return { context, button, count, status, requests, attributes };
}

function artalkPage(id, count) {
  return { page: { key: pageKey, site_name: site, id, vote_up: count } };
}

test('registers an unseen memo once, ignores overlapping clicks, and uses server totals for toggle', async () => {
  let id = 0;
  let up = 0;
  const { context, button, count, attributes, requests } = setup(async (path, options) => {
    switch (path) {
      case '/api/v2/comments': return [200, artalkPage(id, up)];
      case '/api/v2/pages/pv':
        assert.equal(JSON.parse(options.body).page_key, pageKey);
        id = 7;
        return [200, { pv: 1 }];
      case '/api/v2/votes/page_up/7':
        assert.equal(options.body, '{}');
        up = 1 - up;
        return [200, { up, down: 0 }];
      default: assert.fail(path);
    }
  });
  await Promise.all([context.voteMemoLike(button), context.voteMemoLike(button)]);
  assert.equal(attributes.get('aria-pressed'), 'true');
  assert.equal(count.textContent, '1');
  assert.equal(context.getSavedMemoLike(pageKey), true);
  await context.voteMemoLike(button);
  assert.equal(attributes.get('aria-pressed'), 'false');
  assert.equal(count.textContent, '0');
  assert.deepEqual(requests, [
    '/api/v2/comments', '/api/v2/pages/pv', '/api/v2/comments', '/api/v2/votes/page_up/7',
    '/api/v2/comments', '/api/v2/votes/page_up/7',
  ]);
});

test('shows rate limit feedback without opening a captcha or retrying a vote', async () => {
  for (const rejection of [[403, { need_captcha: true }], [429, null]]) {
    let blocked = true;
    let up = 10;
    const { context, button, count, status, attributes, requests } = setup(async path => {
      if (path.endsWith('/comments')) return [200, artalkPage(7, up)];
      return blocked ? rejection : [200, { up: ++up, down: 0 }];
    });
    let captchaOpened = false;
    context.getArtalkInstance = () => { captchaOpened = true; };
    await context.refreshMemoLike(button);
    await context.voteMemoLike(button);
    assert.equal(captchaOpened, false);
    assert.equal(requests.filter(path => path.includes('/votes/')).length, 1);
    assert.equal(count.textContent, '10');
    assert.equal(attributes.get('aria-pressed'), 'false');
    assert.equal(attributes.has('aria-disabled'), false);
    assert.match(status.textContent, /操作太频繁/);

    blocked = false;
    await context.voteMemoLike(button);
    assert.equal(count.textContent, '11');
    assert.equal(status.textContent, '');
  }
});

test('an ambiguous write failure leaves the count alone and does not auto-retry a toggle', async () => {
  const { context, button, count, status, attributes, requests } = setup(async (path) => {
    if (path.endsWith('/comments')) return [200, artalkPage(7, 2)];
    throw new Error('connection dropped');
  });
  await context.refreshMemoLike(button);
  await context.voteMemoLike(button);
  assert.equal(count.textContent, '2');
  assert.equal(attributes.has('aria-disabled'), false);
  assert.match(status.textContent, /未确认/);
  assert.equal(requests.filter(path => path.includes('/votes/')).length, 1);
});
