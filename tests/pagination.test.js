const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../assets/js/main.js'), 'utf8');
const settlePrefetch = () => new Promise(resolve => setImmediate(resolve));

function section(start, end) {
  return source.slice(source.indexOf(start), source.indexOf(end));
}

function setup(fetchList, APIVersion = 'v0.30') {
  const rendered = [];
  const button = { disabled: false, removed: false, remove() { this.removed = true; } };
  const context = vm.createContext({
    memo: { APIVersion, host: 'https://memos.example', limit: 2 },
    document: { querySelector: () => button.removed ? null : button },
    window: { memoApi: { fetchList } },
    updateHTMl: data => rendered.push(...(data.memos || data)),
    clearFetchError() {},
  });
  vm.runInContext([
    section('var limit = memo.limit;', 'var memoDom ='),
    section('function setLoadButtonText(', 'function handleFetchError('),
    section('function onLoadMoreClick(', '// ========== Set User Avatar'),
    section('async function getNextList(', '// ========== Tag Selection'),
  ].join('\n'), context);
  return { context, button, rendered };
}

test('consumes a prefetched full final page once and never requests the first page again', async () => {
  const tokens = [];
  let resolveLast;
  const { context, button, rendered } = setup((_, { pageToken }) => {
    tokens.push(pageToken);
    if (tokens.length === 1) {
      return Promise.resolve({ memos: ['latest', 'newer'], nextPageToken: 'last' });
    }
    return new Promise(resolve => { resolveLast = resolve; });
  });

  await context.getNextList();
  assert.equal(button.disabled, true);
  context.onLoadMoreClick();
  assert.deepEqual(rendered, ['latest', 'newer']);
  resolveLast({ memos: ['older', 'oldest'], nextPageToken: '' });
  await settlePrefetch();

  assert.equal(button.removed, false);
  assert.equal(button.disabled, false);
  context.onLoadMoreClick();
  context.onLoadMoreClick();
  assert.equal(button.removed, true);
  assert.deepEqual(rendered, ['latest', 'newer', 'older', 'oldest']);
  assert.deepEqual(tokens, [null, 'last']);
});

test('stops on a full first page without a cursor and continues through a short page with one', async () => {
  for (const APIVersion of ['v0.30', 'v0.25']) {
    const final = setup(async () => ({ memos: ['latest', 'oldest'] }), APIVersion);
    await final.context.getNextList();
    assert.equal(final.button.removed, true);
    assert.equal(final.context.listRequest, null);
    assert.deepEqual(final.rendered, ['latest', 'oldest']);

    const short = setup(async (_, { pageToken }) => pageToken
      ? { memos: ['oldest'] }
      : { memos: ['latest'], nextPageToken: 'last' }, APIVersion);
    await short.context.getNextList();
    await settlePrefetch();
    assert.equal(short.button.removed, false);
    short.context.onLoadMoreClick();
    assert.deepEqual(short.rendered, ['latest', 'oldest']);
    assert.equal(short.button.removed, true);
  }
});

test('keeps legacy offset pagination working until the last nonempty page', async () => {
  const offsets = [];
  const { context, button, rendered } = setup(async (_, { offset }) => {
    offsets.push(offset);
    return offset ? ['oldest'] : ['latest', 'newer'];
  }, 'legacy');
  await context.getNextList();
  await settlePrefetch();
  context.onLoadMoreClick();
  assert.deepEqual(rendered, ['latest', 'newer', 'oldest']);
  assert.deepEqual(offsets, [0, 2]);
  assert.equal(button.removed, true);
});
