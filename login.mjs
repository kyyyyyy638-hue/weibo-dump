// login.mjs — 扫码登录微博，把登录态 cookie 导出成 curl/python 可用的 Cookie 头
//
// 一次扫码，长期复用：profile 落在 weibo-dump\.chrome-profile，第二次跑直接用已登录状态。
//
// 用法:
//   node login.mjs                 # 弹窗，扫码登录，成功后写 cookie.txt
//   node login.mjs --timeout 600   # 给更多时间
//   node login.mjs --headless      # 已有登录态时静默跑一遍刷新 cookie
//   node login.mjs --check         # 只检查登录态是否还有效，不弹窗
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9336;
const ROOT = resolve(process.cwd());
const PROFILE = join(ROOT, '.chrome-profile');
const COOKIE_OUT = join(ROOT, 'cookie.txt');

const argVal = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const timeoutSec = Number(argVal('--timeout', 300));
const headless = process.argv.includes('--headless') || process.argv.includes('--check');
const checkOnly = process.argv.includes('--check');

if (!existsSync(PROFILE)) mkdirSync(PROFILE, { recursive: true });

const args = [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-blink-features=AutomationControlled',
  '--disable-features=Translate',
  '--window-size=460,900', '--window-position=200,80',
  ...(headless ? ['--headless=new'] : []),
  'about:blank',
];
console.error('[chrome]', headless ? 'headless' : 'headful', ' profile =', PROFILE);
const chrome = spawn(CHROME, args, { stdio: 'ignore', windowsHide: headless });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(p) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}${p}`); if (r.ok) return await r.json(); } catch {}
    await sleep(300);
  }
  throw new Error('devtools 未就绪: ' + p);
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(u) {
    const ws = new WebSocket(u);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws connect fail')); });
    const c = new CDP(ws);
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && c.pending.has(m.id)) {
        const { res, rej } = c.pending.get(m.id); c.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 30000);
    });
  }
}

function loginState(cookies) {
  const get = n => cookies.find(c => c.name === n)?.value;
  const mlogin = get('MLOGIN');
  const alf = get('ALF') || get('SSOLoginState') || get('SUBP');
  return {
    loggedIn: mlogin === '1',
    mlogin,
    hasSUB: !!get('SUB'),
    alfLen: (alf || '').length,
  };
}

// m.weibo.cn 只认 .weibo.cn / .m.weibo.cn 这套 cookie。
// 把 .weibo.com / passport 的同名 cookie 一起塞进 Cookie 头，会让服务器取到访客态那份 → ok:-100。
function pickCookies(all) {
  const allow = d => /^\.?(m\.)?weibo\.cn$/.test(d);
  const byName = new Map();
  for (const c of all) {
    if (!allow(c.domain)) continue;
    if (!c.value) continue;
    const prev = byName.get(c.name);
    if (!prev || c.domain.length > prev.domain.length) byName.set(c.name, c);
  }
  return [...byName.values()];
}

try {
  const v = await getJSON('/json/version');
  console.error('[cdp]', v.Browser);
  const browser = await CDP.connect(v.webSocketDebuggerUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: false });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => browser.send(m, p, sessionId);
  await S('Page.enable'); await S('Runtime.enable');

  // 校验登录态的探针：登录后第 2 页应该能开
  const probePage2 = async () => {
    const r = await S('Runtime.evaluate', {
      expression: `(async () => {
        const r = await fetch('/api/container/getIndex?type=uid&value=1669879400&containerid=1076031669879400&page=2',
          { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
        const t = await r.text();
        let js = null; try { js = JSON.parse(t); } catch {}
        return { status: r.status, ok: js?.ok, n: (js?.data?.cards || []).filter(c => c.card_type === 9).length };
      })()`, awaitPromise: true, returnByValue: true,
    });
    return r.result.value;
  };

  await S('Page.navigate', { url: 'https://m.weibo.cn/' });
  await sleep(3000);

  let { cookies } = await S('Storage.getCookies', {});
  let st = loginState(cookies);
  console.error('[state]', JSON.stringify(st));

  if (checkOnly) {
    const p2 = await probePage2();
    console.error('[probe page2]', JSON.stringify(p2));
    const ok = st.loggedIn && p2 && p2.ok === 1;
    if (st.loggedIn) {
      const picked = pickCookies(cookies);
      writeFileSync(COOKIE_OUT, picked.map(c => `${c.name}=${c.value}`).join('; ') + '\n', 'utf-8');
      console.error(`[cookie] ${picked.length} 条 → ${COOKIE_OUT}（只留 .weibo.cn 域）`);
    }
    console.error(ok ? '[OK] 登录态有效，可全量抓取' : '[NO] 登录态无效或只能看第 1 页');
    process.exitCode = ok ? 0 : 3;
  } else {
    if (!st.loggedIn) {
      console.error('');
      console.error('══════════════════════════════════════════════════');
      console.error('  浏览器窗口已打开，请在窗口里扫码登录微博');
      console.error('  登录成功后脚本会自动导出 cookie 并关闭浏览器');
      console.error(`  等待上限 ${timeoutSec}s`);
      console.error('══════════════════════════════════════════════════');
      console.error('');
      // 把页面切到登录入口，省一次点击
      await S('Page.navigate', { url: 'https://passport.weibo.com/sso/signin?entry=wapsso&source=wapssowb&url=https%3A%2F%2Fm.weibo.cn%2F' });
    }

    const deadline = Date.now() + timeoutSec * 1000;
    let lastLog = 0;
    while (Date.now() < deadline) {
      await sleep(2000);
      ({ cookies } = await S('Storage.getCookies', {}));
      st = loginState(cookies);
      if (st.loggedIn) break;
      if (Date.now() - lastLog > 15000) {
        lastLog = Date.now();
        console.error(`[wait] 还没登录… 已等 ${Math.round((timeoutSec * 1000 - (deadline - Date.now())) / 1000)}s  (MLOGIN=${st.mlogin ?? '无'})`);
      }
    }

    if (!st.loggedIn) {
      console.error('[timeout] 没检测到登录态，未导出 cookie');
      process.exitCode = 2;
    } else {
      console.error('[login] 检测到 MLOGIN=1 ✓  正在验证第 2 页…');
      await S('Page.navigate', { url: 'https://m.weibo.cn/' });
      await sleep(2500);
      const p2 = await probePage2();
      console.error('[probe page2]', JSON.stringify(p2));
      const weibo = pickCookies(cookies);
      const header = weibo.map(c => `${c.name}=${c.value}`).join('; ');
      writeFileSync(COOKIE_OUT, header + '\n', 'utf-8');
      console.error(`[cookie] ${weibo.length} 条 → ${COOKIE_OUT}`);
      for (const c of weibo) console.error(`   ${c.domain.padEnd(18)} ${c.name}`);
      console.log(header);
      if (p2 && p2.ok === 1) console.error('[OK] 第 2 页可访问，登录态可全量抓取');
      else console.error('[WARN] 第 2 页仍被拦，可能需要在该窗口再点一次「登录」或等几秒重跑');
    }
  }
} catch (e) {
  console.error('[fatal]', e.message);
  process.exitCode = 1;
} finally {
  await sleep(300);
  try { chrome.kill(); } catch {}
}
