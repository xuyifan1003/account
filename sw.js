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
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* ===== 更新检测：对比新旧缓存内容，有变化就通知页面 ===== */
function notifyUpdate() {
  updateAvailable = true;
  self.clients.matchAll({ type: 'window' }).then(cs =>
    cs.forEach(c => c.postMessage({ type: 'update-available' }))
  ).catch(() => {});
}

async function updateCacheIfChanged(cache, req, res) {
  try {
    const old = await cache.match(req);
    if (old) {
      const [a, b] = await Promise.all([old.clone().text(), res.clone().text()]);
      if (a !== b) notifyUpdate();
    }
    await cache.put(req, res);
  } catch (err) {
    // 对比失败也要把新内容写进缓存
    try { await cache.put(req, res); } catch (e2) { /* ignore */ }
  }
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

  // App shell: stale-while-revalidate — 命中缓存立即返回（秒开），
  // 后台用 no-store 绕过浏览器 HTTP 缓存拉真文件，内容有变化就通知页面
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(r);
      const network = fetch(r, { cache: 'no-store' }).then(res => {
        if (res && res.ok) updateCacheIfChanged(cache, r, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
