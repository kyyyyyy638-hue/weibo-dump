// cdp_pages.mjs — 在浏览器上下文里连续翻页，判断「未登录能翻到第几页」
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9335;
const uid = process.argv[2] && /^\d+$/.test(process.argv[2]) ? process.argv[2] : '1669879400';
const pages = (process.argv[3] || '1,2,3,5,10').split(',').map(Number);
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const profile = mkdtempSync(join(tmpdir(), 'wb-pg-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled',
  '--headless=new', 'about:blank',
], { stdio: 'ignore', windowsHide: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(p) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}${p}`); if (r.ok) return await r.json(); } catch {}
    await sleep(300);
  }
  throw new Error('devtools 未就绪');
}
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 40000);
    });
  }
}

try {
  const v = await getJSON('/json/version');
  console.error('[cdp]', v.Browser);
  const browser = await CDP.connect(v.webSocketDebuggerUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: true });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => browser.send(m, p, sessionId);
  await S('Page.enable'); await S('Runtime.enable');
  await S('Emulation.setUserAgentOverride', { userAgent: UA_IPHONE, platform: 'iPhone', acceptLanguage: 'zh-CN,zh;q=0.9' });
  await S('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 3, mobile: true });
  await S('Page.navigate', { url: `https://m.weibo.cn/u/${uid}` });
  await sleep(4500);

  const ev = async (expr) => {
    const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return { err: JSON.stringify(r.exceptionDetails).slice(0, 200) };
    return r.result.value;
  };

  for (const p of pages) {
    const res = await ev(`(async () => {
      const u = '/api/container/getIndex?type=uid&value=${uid}&containerid=107603${uid}&page=${p}';
      const r = await fetch(u, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
      const t = await r.text();
      let js = null; try { js = JSON.parse(t); } catch {}
      const cards = js?.data?.cards || [];
      const n = cards.filter(c => c.card_type === 9 && c.mblog).length;
      return { page: ${p}, status: r.status, len: t.length, ok: js?.ok, n, total: js?.data?.cardlistInfo?.total, url: js?.url || '' };
    })()`);
    console.log(JSON.stringify(res));
    await sleep(900);
  }
} catch (e) {
  console.error('[fatal]', e.message);
} finally {
  await sleep(200);
  try { chrome.kill(); } catch {}
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
