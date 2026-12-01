// cdp_probe.mjs — 用真实 Chrome + CDP，在页面上下文里直接 fetch 微博接口
// 目的：验证「浏览器自带 cookie/指纹」这条路能不能过 432
// 用法: node cdp_probe.mjs [uid] [--headful]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const uid = process.argv[2] && /^\d+$/.test(process.argv[2]) ? process.argv[2] : '1669879400';
const headful = process.argv.includes('--headful');
const PORT = 9333;

const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const profile = mkdtempSync(join(tmpdir(), 'wb-cdp-'));
const args = [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-blink-features=AutomationControlled',
  '--disable-features=Translate,OptimizationHints',
  '--window-size=430,900',
  ...(headful ? [] : ['--headless=new']),
  'about:blank',
];
console.error('[launch]', headful ? 'headful' : 'headless', profile);
const chrome = spawn(CHROME, args, { stdio: 'ignore', windowsHide: !headful });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(path) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}${path}`);
      if (r.ok) return await r.json();
    } catch { /* retry */ }
    await sleep(300);
  }
  throw new Error('devtools endpoint 未就绪: ' + path);
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = e => rej(new Error('ws error')); });
    const c = new CDP(ws);
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && c.pending.has(msg.id)) {
        const { res, rej } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      } else if (msg.method) c.events.push(msg);
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); }
      }, 40000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

try {
  const version = await getJSON('/json/version');
  console.error('[cdp]', version.Browser);
  const browser = await CDP.connect(version.webSocketDebuggerUrl);

  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: true });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => browser.send(m, p, sessionId);

  await S('Page.enable');
  await S('Network.enable');
  await S('Runtime.enable');
  await S('Emulation.setUserAgentOverride', { userAgent: UA_IPHONE, platform: 'iPhone', acceptLanguage: 'zh-CN,zh;q=0.9' });
  await S('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 3, mobile: true });

  // 先访问移动版首页，让浏览器自己种 cookie
  await S('Page.navigate', { url: 'https://m.weibo.cn/' });
  await sleep(3500);

  const evalJS = async (expr, awaitPromise = true) => {
    const r = await S('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error('JS异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  };

  const cookieCount = await evalJS('document.cookie');
  console.error('[cookies]', String(cookieCount).slice(0, 220));

  const probe = await evalJS(`(async () => {
    const u = '/api/container/getIndex?type=uid&value=${uid}&containerid=107603${uid}&page=1';
    const r = await fetch(u, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' });
    const t = await r.text();
    return { status: r.status, len: t.length, head: t.slice(0, 260) };
  })()`);
  console.log('PROBE_RESULT', JSON.stringify(probe, null, 2));

  browser.close();
} catch (e) {
  console.error('[fatal]', e.message);
  process.exitCode = 1;
} finally {
  await sleep(300);
  try { chrome.kill(); } catch {}
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
