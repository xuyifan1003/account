# AGENTS.md — 极简记账

## What this is
Vanilla JS PWA (no build, no npm, no backend). Single-page personal finance tracker in Chinese. Data persists to Supabase (PostgreSQL).

## Run
```
npx serve .
```

## Init flow (js/app.js)
```
DOMContentLoaded → initTabs → initBook → initAssets → initReport
  → if offline: render empty + toast, skip SW
  → if online: initState() (sync load cache + return remote promise)
               → first render (cached data)
               → await remotePromise → second render (fresh data)
               → SW register
```
- `initState()` is **sync** — loads localStorage cache instantly, returns a promise for remote fetch
- Two-phase render eliminates blank-screen wait
- **Category migration**: `initState()` auto-migrates old `digital`/`communication` records → `daily` (both in-memory and via `api('PATCH')` on server)

## 行情页（纳指 / 黄金）
- `js/quote.js`：通用引擎工厂 `createQuote(cfg)`，管数据拉取、缓存、窗口平移/缩放、统计、图表
- `js/quotes.js`：装配两个品种并处理页内切换（纳指100 `100.NDX100` / 黄金9999 `118.AU9999`，东财日线）
- 每个品种各自持有 chart 实例与窗口状态；面板用 `display:none` 隐藏，切换时 `show()` 重新 resize + 渲染
- DOM 用 `data-role` 定位（面板内不依赖 id），新增品种只需在 `quotes.js` 加一条配置 + HTML 加一个 `.quote-panel`

## Data flow
- **DB**: Supabase REST via `js/db.js` (`api()`). Tables: `records`, `assets`, `asset_snapshots`
- **Read**: `initState()` → `api('GET', ...)` from Supabase
- **Cache**: localStorage key `money-book-state-v1` written on every `saveState()` / `saveSnapshot()` and after successful remote fetch
- **Write**: `saveState()` → `api('POST', ...)` upsert with `on_conflict=id`
- **Write**: adds go through `markRecordUpdated(id)` (pending queue + targeted upsert, synced even after early exit); asset balance updates go through `saveSnapshot()` + `markAssetsDirty()` (assetSync flag in pending queue — assets & snapshots re-POSTed, local values win on next init until synced)
- **Delete**: MUST go through `deleteRecordLocally(id)` (state.js) — optimistic local removal + pending queue (`money-book-pending-ops` in localStorage) + background `api('DELETE', 'records', null, 'id=eq.xxx')`. Offline deletes/edits/ADDS/asset-updates are queued and retried by `syncPendingOps()` (on init success, `online` event, `visibilitychange`, 2s self-retry while queue non-empty). `initState()` filters server records by pending deletes (防复活), prefers local versions for pending updates, auto-queues local-only records (未上传的历史新增), and when assetSync is set uses local assets & merged snapshots instead of server values
- **Edit**: click a record → same amount modal in edit mode (prefill amount, date row with `<input type="date">` capped at today, delete button; note row hidden — existing note preserved). Add mode shows optional note input (`#input-note`, maxlength 20); saved to `note`, displayed under category name in records list only when non-empty
- **Export**: 资产页底部"导出数据备份" → JSON download (records + assets + snapshots)
- **RLS**: permissive — `ALL` with `ANON` key

## Key conventions
- **State**: `{ records: [...], assets: [...], snapshots: [...] }`. localStorage + in-memory
- **Records** prepended (`unshift`). All 12 categories are `type: 'expense'` — no income. Category order = display order: 餐饮 food / 日用 daily / 交通 transport / 服饰 clothing / 娱乐 entertainment / 医疗 medical / 住房 housing / 人情 social / 家居 home / 通讯 comm / 学习 study / 杂项 misc (grid 4×3, rows unchanged). Unknown-category fallback lands on 杂项. Historical 通讯/数码 were merged into 日用 by the legacy migration (kept idempotent); new 通讯 records use `comm`
- **IDs**: `Date.now().toString(36) + Math.random().toString(36).slice(2, 5)`
- **Amounts**: raw numbers, display with `.toFixed(2)`. Numpad: ≤10 integer digits, ≤2 decimals
- **Assets**: sorted by balance desc at render time (`assets.js:15`)
- **Records animation**: list entrance animation only on first render (`renderRecords({animateAll:true})`); after add → `renderRecords({newId})` animates only the new item; delete/edit re-render silently (`.record-item.enter` class)
- **Tab switching**: report/assets re-render per switch; book does not (`currentTab` guard in `tabs.js`)
- **Haptic**: `haptic()` on all taps, toggles, confirms
- **Modal close animation**: overlay click / X / phone back → `sheetDown` 0.25s slide-down + `overlayOut` fade-out before `display:none`. Uses `history.pushState({modal:true})` + `popstate` listener. `closeAmountModal(instant)` skips animation (used when switching to delete confirm)
- **Record icons**: use `r.category` class for colored backgrounds (not `r.type`)
- **Touch targets**: nav-btn / modal-close visual 32px but hit area enlarged via `::after inset:-7px`

## Layout: scrolling only where needed
- **Book**: `.book-sticky` fixed top, `.book-scroll` (records list) fills rest
- **Report**: `.report-top` fixed, `.report-scroll` mid, `.report-trend-fixed` bottom (hidden in month view)

## CSS
- All tokens in `variables.css` CSS custom properties. `--primary` = `#4A4A4A`
- Mobile-first, max-width 500px, safe-area-inset

## SW cache (stale-while-revalidate, 无需 bump)
- 缓存名固定 `money-book`（`sw.js:1`），**不要带版本号、每次部署不用 bump**
- **App shell（静态资源）走 stale-while-revalidate**：命中缓存立即返回（秒开），后台用 `fetch(r, {cache:'no-store'})` 绕过浏览器 HTTP 缓存拉真文件并写回缓存 → 部署后改动在**下一次启动**生效；所有后台拉新（含 install 预缓存）都必须带 no-store，否则会拿到 HTTP 缓存的旧文件
- **拦截范围**：SW 只接管页面导航（规范到 `index.html` 缓存键）与 `URLS` 清单内的静态资源；行情接口（eastmoney 等）等非清单 GET **直接放行不拦截**（否则实时数据被 SWR 缓存 + 触发误报更新）
- **更新提示**：SW 按字节对比新旧缓存内容（仅清单内资源），变化且 put 成功后置 `updateAvailable` 并广播 `update-available`；页面启动后发 `check-update` 询问（报告即复位）；有更新时底部弹 `#update-bar`「新版本点击刷新」→ 点击 reload；`activate` 时顺手清理缓存里非清单且非 supabase 的历史条目
- **统一浮层风格 `.glass-tip`**：基准 = 行情页 ECharts tooltip（`quote.js` 的 tooltip 配置：rgba(255,255,255,.5) + blur(10px) + 浅边框 + 8px 圆角 + 深色 12px 字）。资产图表浮层（`#asset-chart-tip`）与更新提示条（`#update-bar`）都复用该类；**以后任何新浮层/提示都必须复用 `.glass-tip`，不许另起一套**
- Supabase API 请求保持 network-first（fetch 也带 no-store），数据实时性由应用自身的两阶段渲染 + localStorage 缓存兜底
- PRECACHE list in `sw.js` must match actual files
- `clients.claim()` on activate → new SW takes over immediately
- `icon.png` 512x512 已压缩（~160KB），不要再放大图

## Git: proxy-aware push
- Global `http.proxy = http://127.0.0.1:7890` — 代理开着时正常推，不通会报错
- 代理不通时用 `git -c http.proxy= push` 临时覆盖（不走代理），全局配置保留
- 推送前先 `git -c http.proxy= push` 不行再 `git status && git diff && git add <files> && git commit`

## No CI, tests, lint, typecheck, formatter, or package.json

## Communication
- AI 助手所有回复默认使用中文输出
