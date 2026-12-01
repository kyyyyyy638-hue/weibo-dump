// cdp_dump.mjs — 微博博主全量抓取（真 Chrome headful + CDP，在页面上下文里 fetch）
//
// 为什么这样做：2026 年的微博对 m.weibo.cn 容器接口加了登录墙——
//   匿名/访客态只给第 1 页（10 条），第 2 页起返回 {"ok":-100}；
//   headless 指纹同样被降级，所以必须用 headful 真浏览器。
// 好处：cookie 完全不出浏览器，不用管 v20 加密、不用管同名 cookie 冲突。
//
// 用法:
//   node cdp_dump.mjs --uid 1669879400                 # 已登录则直接抓，未登录先扫码
//   node cdp_dump.mjs --uid 1669879400 --out data --since 2020-01-01
//   node cdp_dump.mjs --uid 1669879400 --max-pages 5 --expand-long false
//
// 产出: <out>/posts.jsonl（一行一条）、<out>/posts.csv、<out>/state.json（断点）
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9338;
const ROOT = resolve(process.cwd());
const PROFILE = join(ROOT, '.chrome-profile');

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const flag = n => process.argv.includes(n);
const UID = arg('--uid', '1669879400');
const OUT = resolve(arg('--out', 'data'));
const SINCE = arg('--since', '');
const MAX_PAGES = Number(arg('--max-pages', 0));
const EXPAND_LONG = arg('--expand-long', 'true') !== 'false';
const DELAY = Number(arg('--delay', 900));
const LOGIN_TIMEOUT = Number(arg('--login-timeout', 420));

mkdirSync(OUT, { recursive: true });
if (!existsSync(PROFILE)) mkdirSync(PROFILE, { recursive: true });
const JSONL = join(OUT, 'posts.jsonl');
const STATE = join(OUT, 'state.json');

const log = (...a) => console.error(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function loadState() {
  if (existsSync(STATE)) { try { return JSON.parse(readFileSync(STATE, 'utf-8')); } catch {} }
  return { uid: UID, next_page: 1, done: false, ids: [], count: 0, total: null, updated: '' };
}
const st = loadState();
if (st.uid !== UID) Object.assign(st, { uid: UID, next_page: 1, done: false, ids: [], count: 0 });
// jsonl 已存在但 state 里的 ids 为空（上次被别的抓法写过 / state 被重置）→ 从 jsonl 重建去重集合，避免重复落盘
if (existsSync(JSONL) && (st.ids || []).length === 0) {
  for (const line of readFileSync(JSONL, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.id) st.ids.push(r.id); } catch {}
  }
  st.count = st.ids.length;
}
const seen = new Set(st.ids);
// --rescan：从第 1 页重扫一遍，靠已有 id 去重，只补漂移漏掉的那几条
if (flag('--rescan')) {
  log(`[rescan] 从第 1 页重扫，已有 ${seen.size} 条作去重基线`);
  st.next_page = 1;
  st.done = false;
}

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-blink-features=AutomationControlled', '--disable-features=Translate',
  '--window-size=480,940', '--window-position=200,60',
  'about:blank',
], { stdio: 'ignore', windowsHide: false });

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(u) {
    const ws = new WebSocket(u);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); });
    const c = new CDP(ws);
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && c.pending.has(m.id)) { const { res, rej } = c.pending.get(m.id); c.pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 90000);
    });
  }
}
async function getJSON(p) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}${p}`); if (r.ok) return await r.json(); } catch {}
    await sleep(300);
  }
  throw new Error('devtools 未就绪');
}

// ---- 页面内执行体：分页取首页卡片 + 长文展开，全部在浏览器里完成 ----
const PAGE_JS = (uid, page, expandLong) => `(async () => {
  const strip = s => (s || '').replace(/<br\\s*\\/?>/g, '\\n').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>')
      .replace(/&quot;/g,'"').replace(/&#39;/g,"'").trim();
  const u = '/api/container/getIndex?type=uid&value=${uid}&containerid=107603${uid}&page=${page}';
  const r = await fetch(u, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
  const t = await r.text();
  let js = null; try { js = JSON.parse(t); } catch {}
  if (!js) return { page: ${page}, status: r.status, ok: null, raw: t.slice(0, 120), items: [] };
  if (js.ok !== 1) return { page: ${page}, status: r.status, ok: js.ok, url: js.url || '', items: [] };
  const ci = js.data?.cardlistInfo || {};
  const list = [];
  for (const c of (js.data?.cards || [])) {
    const mb = c.card_type === 9 ? c.mblog : (c.card_type === 11 ? null : null);
    if (mb) list.push(mb);
  }
  const out = [];
  for (const mb of list) {
    let text = strip(mb.text);
    let isLong = !!mb.isLongText;
    if (${expandLong} && (isLong || /(\\.\\.\\.|…)$/.test(text))) {
      try {
        const er = await fetch('/statuses/extend?id=' + mb.id, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
        const ej = await er.json();
        const lt = strip(ej?.data?.longTextContent || '');
        if (lt && lt.length > text.length) { text = lt; isLong = true; }
      } catch (e) {}
      await new Promise(r => setTimeout(r, 220));
    }
    const imgs = (mb.pics || []).map(p => (p.large || {}).url || p.url).filter(Boolean);
    const pi = mb.page_info || {};
    const vids = [];
    if (pi.type === 'video' && pi.media_info) {
      const mi = pi.media_info;
      const v = mi.mp4_720p_mp4 || mi.mp4_hd_url || mi.mp4_sd_url || mi.stream_url_hd || mi.stream_url;
      if (v) vids.push(v);
    }
    out.push({
      id: String(mb.id), bid: mb.bid, created_at: mb.created_at,
      text, is_long: isLong, source: strip(mb.source), region: mb.region_name || '',
      reposts_count: mb.reposts_count, comments_count: mb.comments_count, attitudes_count: mb.attitudes_count,
      images: imgs, videos: vids,
      retweet_id: mb.retweeted_status ? String(mb.retweeted_status.id) : '',
      retweet_text: mb.retweeted_status ? strip(mb.retweeted_status.text) : '',
      url: 'https://m.weibo.cn/detail/' + mb.id,
    });
  }
  return { page: ${page}, status: r.status, ok: js.ok, total: ci.total, items: out };
})()`;

function writeCsv() {
  const rows = [];
  const seenId = new Set();
  for (const line of readFileSync(JSONL, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.id && seenId.has(r.id)) continue;   // jsonl 里可能有历史重复，导出时按 id 去重
      if (r.id) seenId.add(r.id);
      rows.push(r);
    } catch {}
  }
  const cols = ['created_at', 'id', 'bid', 'text', 'reposts_count', 'comments_count', 'attitudes_count', 'source', 'region', 'is_long', 'images', 'videos', 'retweet_id', 'retweet_text', 'url'];
  const esc = v => {
    if (v === null || v === undefined) return '';
    const s = Array.isArray(v) ? v.join(' ') : String(v);
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const csv = [cols.join(',')].concat(rows.map(r => cols.map(c => esc(r[c])).join(','))).join('\r\n');
  writeFileSync(join(OUT, 'posts.csv'), '\uFEFF' + csv, 'utf-8');
  return rows.length;
}

let browser;
try {
  const v = await getJSON('/json/version');
  log('[cdp]', v.Browser);
  browser = await CDP.connect(v.webSocketDebuggerUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: false });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => browser.send(m, p, sessionId);
  await S('Page.enable'); await S('Runtime.enable');
  await S('Page.navigate', { url: `https://m.weibo.cn/u/${UID}` });
  await sleep(4000);

  const ev = async (expr) => {
    const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('JS: ' + JSON.stringify(r.exceptionDetails).slice(0, 240));
    return r.result.value;
  };

  // 登录态探测：第 1 页 ok=1 且 cookie 里 MLOGIN=1 才算真登录
  const checkLogin = async () => {
    const { cookies } = await S('Storage.getCookies', {});
    const mlogin = cookies.find(c => c.name === 'MLOGIN' && /weibo\.cn$/.test(c.domain))?.value;
    return mlogin === '1';
  };

  if (!(await checkLogin())) {
    log('');
    log('════════════════════════════════════════════════════');
    log('  需要登录：浏览器窗口已打开，请扫码登录微博');
    log(`  登录后自动开始抓取（最多等 ${LOGIN_TIMEOUT}s）`);
    log('════════════════════════════════════════════════════');
    log('');
    await S('Page.navigate', { url: `https://passport.weibo.com/sso/signin?entry=wapsso&source=wapssowb&url=${encodeURIComponent('https://m.weibo.cn/u/' + UID)}` });
    const deadline = Date.now() + LOGIN_TIMEOUT * 1000;
    let last = 0;
    while (Date.now() < deadline) {
      await sleep(2000);
      if (await checkLogin()) { log('[login] 已登录 ✓'); break; }
      if (Date.now() - last > 15000) { last = Date.now(); log('[wait] 等待扫码…'); }
    }
    if (!(await checkLogin())) { log('[fatal] 等待登录超时'); process.exit(2); }
    await S('Page.navigate', { url: `https://m.weibo.cn/u/${UID}` });
    await sleep(3500);
  } else {
    log('[login] 复用已保存的登录态 ✓');
  }

  let page = Math.max(1, st.next_page);
  log(`[start] uid=${UID} 起始页=${page} 已抓=${st.count} 已有 total=${st.total ?? '?'}`);

  let emptyStreak = 0;
  while (true) {
    if (MAX_PAGES && page > MAX_PAGES) { log(`[stop] 到 --max-pages ${MAX_PAGES}`); break; }
    let res;
    for (let attempt = 1; attempt <= 3; attempt++) {
      res = await ev(PAGE_JS(UID, page, EXPAND_LONG));
      if (res.ok === 1 || res.ok === -100) break;
      log(`  ! 第 ${page} 页异常 attempt=${attempt} ok=${res.ok} raw=${res.raw || ''}`);
      await sleep(2500 * attempt);
    }
    if (!res || res.ok !== 1) {
      log(`[stop] 第 ${page} 页被拦（ok=${res?.ok}）${res?.ok === -100 ? ' → 登录态失效' : ''}`);
      st.next_page = page; writeFileSync(STATE, JSON.stringify(st, null, 2)); break;
    }
    if (res.total != null) st.total = res.total;

    const items = res.items || [];
    if (!items.length) {
      emptyStreak++;
      log(`[page ${page}] 空页 (${emptyStreak})`);
      if (emptyStreak >= 2) { log('[done] 连续空页，抓到底'); st.done = true; break; }
    } else {
      emptyStreak = 0;
      let added = 0;
      for (const it of items) {
        if (seen.has(it.id)) continue;
        if (SINCE && it.created_at) {
          const m = /(\d{4})-(\d{2})-(\d{2})/.exec(it.created_at);
          if (m && `${m[1]}-${m[2]}-${m[3]}` < SINCE) continue;
        }
        appendFileSync(JSONL, JSON.stringify(it) + '\n', 'utf-8');
        seen.add(it.id); st.count++; added++;
      }
      st.ids = [...seen];
      log(`[page ${page}] +${added} (累计 ${st.count}${st.total ? '/' + st.total : ''}) 首条 ${items[0]?.created_at?.slice(0, 16)}`);
    }
    st.next_page = page + 1;
    writeFileSync(STATE, JSON.stringify(st, null, 2));
    page++;
    await sleep(DELAY);
  }

  const n = writeCsv();
  log(`[csv] ${join(OUT, 'posts.csv')} (${n} 行)`);
  log(`[end] 累计 ${st.count} 条 / 主页显示 ${st.total ?? '?'} 条`);
} catch (e) {
  log('[fatal]', e.message);
  process.exitCode = 1;
} finally {
  try { if (browser) await browser.send('Browser.close', {}); } catch {}
  await sleep(1200);
  try { chrome.kill(); } catch {}
}
