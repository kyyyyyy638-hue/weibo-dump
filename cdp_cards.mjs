// cdp_cards.mjs — 统计每页 cards 里 card_type 分布，找出被漏掉的卡片形态
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9339;
const ROOT = resolve(process.cwd());
const uid = process.argv[2] || '3540583402';
const pages = (process.argv[3] || '1,2,3,50,150,259,260,261,262').split(',').map(Number);

const profile = join(ROOT, '.chrome-profile');   // 复用已登录 profile
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled',
  '--headless=new', 'about:blank',
], { stdio: 'ignore', windowsHide: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(p) {
  for (let i = 0; i < 80; i++) {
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
  const browser = await CDP.connect(v.webSocketDebuggerUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: true });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => browser.send(m, p, sessionId);
  await S('Page.enable'); await S('Runtime.enable');
  await S('Page.navigate', { url: `https://m.weibo.cn/u/${uid}` });
  await sleep(4000);

  const ev = async expr => {
    const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result.value;
  };

  let diffTotal = 0;
  for (const p of pages) {
    const res = await ev(`(async () => {
      const r = await fetch('/api/container/getIndex?type=uid&value=${uid}&containerid=107603${uid}&page=${p}',
        { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
      const js = await r.json();
      const cards = js?.data?.cards || [];
      const types = {};
      let withMblog = 0, groupMblog = 0;
      for (const c of cards) {
        types[c.card_type] = (types[c.card_type] || 0) + 1;
        if (c.mblog) withMblog++;
        if (c.card_group) groupMblog += (c.card_group || []).filter(x => x.mblog).length;
      }
      return { page: ${p}, ok: js?.ok, total: js?.data?.cardlistInfo?.total, nCards: cards.length, types, withMblog, groupMblog,
               sample: cards.filter(c => !c.mblog && c.card_type !== 9).slice(0,2).map(c => ({ t: c.card_type, title: c.title || c.name || '' })) };
    })()`);
    console.log(JSON.stringify(res));
    await sleep(600);
  }
} catch (e) {
  console.error('[fatal]', e.message);
} finally {
  try { await new Promise(r => setTimeout(r, 200)); chrome.kill(); } catch {}
}
