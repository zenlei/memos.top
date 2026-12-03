// Artalk 相关逻辑：评论、点赞与暗色模式同步

var artalkInstances = {};
var pendingMemoLikes = new Set();
var boundMemoLikes = new WeakSet();
var memoLikeObserver;

function getIsDarkTheme() {
  return document.body.classList.contains('dark-theme') ||
    (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches &&
     !document.body.classList.contains('light-theme'));
}

function getArtalkInstance(memoId, container) {
  if (typeof Artalk === 'undefined' || !container) return;
  var target = container.firstElementChild;
  var instance = artalkInstances[memoId];
  if (instance && instance.getEl() === target) return instance;
  if (instance) instance.destroy();

  artalkInstances[memoId] = Artalk.init({
    el: target,
    pageKey: '/memos/' + memoId,
    pageTitle: 'Memo ' + memoId,
    server: siteConfig.artalk.server,
    site: siteConfig.artalk.site,
    darkMode: getIsDarkTheme(),
  });
  return artalkInstances[memoId];
}

function toggleArtalk(memoId, options) {
  var opts = options || {};
  if (!siteConfig.artalk || !siteConfig.artalk.enabled) return;
  if (typeof Artalk === 'undefined') {
    console.warn('Artalk not loaded');
    return;
  }

  var container = document.querySelector('.artalk-container-' + memoId);
  if (!container) return;

  var isHidden = container.style.display === 'none' || container.style.display === '';

  // 隐藏其他评论容器
  document.querySelectorAll('.memo-comment').forEach(function (el) {
    el.style.display = 'none';
  });

  if (isHidden) {
    container.style.display = 'block';
    getArtalkInstance(memoId, container);

    if (!opts.preventScroll) {
      setTimeout(function () {
        container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 100);
    }
  }
}

function updateArtalkDarkMode() {
  var isDark = getIsDarkTheme();
  Object.values(artalkInstances).forEach(function (instance) {
    if (instance && typeof instance.setDarkMode === 'function') {
      instance.setDarkMode(isDark);
    }
  });
}

async function artalkLikeRequest(path, body) {
  var options = { cache: 'no-store', signal: AbortSignal.timeout(15000) };
  if (body) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  var server = siteConfig.artalk.server.replace(/\/+$/, '').replace(/\/api$/, '');
  var response = await fetch(server + '/api/v2' + path, options);
  if (response.ok) return response.json();
  var data = await response.json().catch(function () { return null; });
  var error = new Error('Artalk HTTP ' + response.status);
  error.rateLimited = response.status === 429 || (response.status === 403 && data?.need_captcha === true);
  throw error;
}

async function getMemoLikePage(pageKey) {
  var query = new URLSearchParams({ page_key: pageKey, site_name: siteConfig.artalk.site, limit: 1 });
  var result = await artalkLikeRequest('/comments?' + query);
  if (result.page?.key !== pageKey || result.page.site_name !== siteConfig.artalk.site ||
      !Number.isSafeInteger(result.page.id) || result.page.id < 0 ||
      !Number.isSafeInteger(result.page.vote_up) || result.page.vote_up < 0) {
    throw new Error('Invalid Artalk page');
  }
  return result.page;
}

function memoLikeStorageKey(pageKey) {
  return 'artalk-like:' + JSON.stringify([siteConfig.artalk.server, siteConfig.artalk.site, pageKey]);
}

function getSavedMemoLike(pageKey) {
  try {
    return localStorage.getItem(memoLikeStorageKey(pageKey)) === '1';
  } catch (_) {
    return false;
  }
}

function showMemoLike(button, liked, count) {
  button.setAttribute('aria-pressed', String(liked));
  button.title = liked ? '取消点赞' : '点赞';
  if (count !== undefined) {
    button.querySelector('.like-count').textContent = count > 999 ? '999+' : String(count);
    button.setAttribute('aria-label', '点赞，' + count + ' 个赞');
  }
}

async function refreshMemoLike(button) {
  var pageKey = button.dataset.pageKey;
  try {
    var page = await getMemoLikePage(pageKey);
    if (!pendingMemoLikes.has(pageKey) && button.dataset.likeUpdated !== 'true') {
      showMemoLike(button, page.vote_up > 0 && getSavedMemoLike(pageKey), page.vote_up);
    }
  } catch (_) {
    // The button can still retry on demand.
  }
}

function loadMemoLikes(container) {
  if (!memoLikeObserver && typeof IntersectionObserver === 'function') {
    memoLikeObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting && entry.target.isConnected) return;
        memoLikeObserver.unobserve(entry.target);
        if (entry.isIntersecting) refreshMemoLike(entry.target);
      });
    }, { rootMargin: '240px' });
  }

  container.querySelectorAll('.memo-like-btn').forEach(function (button) {
    if (boundMemoLikes.has(button)) return;
    boundMemoLikes.add(button);
    showMemoLike(button, getSavedMemoLike(button.dataset.pageKey));
    button.addEventListener('click', function () { voteMemoLike(button); });
    if (memoLikeObserver) memoLikeObserver.observe(button);
    else refreshMemoLike(button);
  });
}

async function voteMemoLike(button) {
  var pageKey = button.dataset.pageKey;
  if (pendingMemoLikes.has(pageKey)) return;
  pendingMemoLikes.add(pageKey);
  button.setAttribute('aria-disabled', 'true');

  var card = button.closest('.memo-item');
  var status = card.querySelector('.memo-like-status');
  status.textContent = '';
  try {
    var page = await getMemoLikePage(pageKey);
    if (!page.id) {
      await artalkLikeRequest('/pages/pv', {
        page_key: pageKey, site_name: siteConfig.artalk.site, page_title: 'Memo ' + card.dataset.memoId,
      });
      page = await getMemoLikePage(pageKey);
      if (!page.id) throw new Error('Artalk page was not created');
    }

    var result = await artalkLikeRequest('/votes/page_up/' + page.id, {});
    if (!Number.isSafeInteger(result.up) || result.up < 0) throw new Error('Invalid Artalk vote count');

    // shortcut: Artalk only returns totals, so infer the toggle when no other vote changes concurrently.
    var liked = result.up > page.vote_up ||
      (result.up > 0 && result.up === page.vote_up && button.getAttribute('aria-pressed') !== 'true');
    try {
      localStorage.setItem(memoLikeStorageKey(pageKey), liked ? '1' : '0');
    } catch (_) {
      // The server still deduplicates votes when browser storage is unavailable.
    }
    button.dataset.likeUpdated = 'true';
    showMemoLike(button, liked, result.up);
  } catch (error) {
    status.textContent = error.rateLimited
      ? '操作太频繁，请稍后再试。'
      : '点赞操作未确认，请稍后再试。';
  } finally {
    pendingMemoLikes.delete(pageKey);
    button.removeAttribute('aria-disabled');
  }
}
