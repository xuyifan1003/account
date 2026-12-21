const CACHE = 'money-book';
const URLS = [
  'index.html',
  'manifest.json',
  'icon.png',
  'css/variables.css',
  'css/layout.css',
  'css/components.css',
  'css/pages.css',
  'js/state.js',
  'js/utils.js',
  'js/tabs.js',
  'js/book.js',
  'js/assets.js',
  'js/report.js',
  'js/db.js',
  'js/chart.js',
  'js/echarts.min.js',
  'js/quote.js',
  'js/quotes.js',
  'js/app.js',
];
const SHELL_URLS = new Set(URLS.map(u => new URL(u, self.location).href));
const INDEX_URL = new URL('index.html', self.location).href;

// 后台拉新发现内容变化时置位；页面询问一次后复位
let updateAvailable = false;

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c =>
      Promise.all(URLS.map(u =>
        fetch(u, { cache: 'no-store' })
          .then(res => { if (res.ok) return c.put(u, res); })
          .catch(() => {})
      ))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      // 清理历史遗留的非清单条目（如以前误缓存过的行情接口响应）
      .then(() => caches.open(CACHE))
      .then(c => c.keys().then(keys => Promise.all(
        keys.map(k => {
          const u = k.url;
          if (!SHELL_URLS.has(u) && !u.includes('supabase.co')) return c.delete(k);
        })
      )))
      .then(() => self.clients.claim())
  );
});

/* ===== 更新检测：只对比清单内的静态资源，内容变化才通知页面 ===== */
function notifyUpdate() {
  updateAvailable = true;
  self.clients.matchAll({ type: 'window' }).then(cs =>
    cs.forEach(c => c.postMessage({ type: 'update-available' }))
  ).catch(() => {});
}

async function sameBytes(resA, resB) {
  const [a, b] = await Promise.all([resA.arrayBuffer(), resB.clone().arrayBuffer()]);
  if (a.byteLength !== b.byteLength) return false;
  const av = new Uint8Array(a), bv = new Uint8Array(b);
  for (let i = 0; i < av.length; i++) if (av[i] !== bv[i]) return false;
  return true;
}

async function updateCacheIfChanged(cache, key, res) {
  let changed = false;
  try {
    const old = await cache.match(key);
    if (old) changed = !(await sameBytes(old, res));
  } catch (err) { changed = false; }
  try { await cache.put(key, res); } catch (err) { return; }   // 写不进缓存就不算更新
  if (changed) notifyUpdate();
}

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'check-update') {
    const has = updateAvailable;
    updateAvailable = false;   // 报告后复位，刷新后的新页面不会再收到
    if (e.source) e.source.postMessage({ type: 'update-available', has });
  }
});

self.addEventListener('fetch', e => {
  const { request: r } = e;
  if (r.method !== 'GET') return;

  // Supabase API: network-first, fallback to cache（跳过 HTTP 缓存，保证拿到真数据）
  if (r.url.includes('supabase.co')) {
    e.respondWith(
      caches.match(r).then(cached =>
        fetch(r, { cache: 'no-store' }).then(res => {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(r, clone));
          return res;
        }).catch(() => cached || new Response('', { status: 503 }))
      )
    );
    return;
  }

  // 只接管页面导航与清单内的静态资源；行情接口等同源/第三方动态请求一律放行
  const isNavigation = r.mode === 'navigate';
  const keyUrl = isNavigation ? INDEX_URL : r.url;
  if (!isNavigation && !SHELL_URLS.has(r.url)) return;

  // App shell: stale-while-revalidate — 命中缓存立即返回（秒开），
  // 后台用 no-store 绕过浏览器 HTTP 缓存拉真文件，内容变化才通知页面
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(keyUrl);
      const network = fetch(r, { cache: 'no-store' }).then(res => {
        if (res && res.ok) updateCacheIfChanged(cache, keyUrl, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
