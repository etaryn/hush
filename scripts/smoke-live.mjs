import puppeteer from 'puppeteer-core';
const base = process.argv[3] ?? 'http://localhost:8091';
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], defaultViewport: { width: 1280, height: 800 } });
const p = await b.newPage();
const errs = []; p.on('pageerror', e => errs.push('pageerror ' + e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
p.on('requestfailed', r => errs.push('reqfail ' + r.url()));
await p.goto(base + '/', { waitUntil: 'networkidle0' });
await new Promise(r => setTimeout(r, 3500));
await p.evaluate(() => window.__hushLive.startCapture());
await new Promise(r => setTimeout(r, 2000));
await p.evaluate(() => window.__hushLive.stopCapture());
let st;
for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 500)); st = await p.evaluate(() => window.__hushLive.state()); if (st.candidates?.length) break; }
console.log('after read:', JSON.stringify(st).slice(0, 500));
await p.screenshot({ path: process.argv[2] + '-cands.png' });
await p.evaluate(() => window.__hushLive.confirm(0));
await new Promise(r => setTimeout(r, 800));
st = await p.evaluate(() => window.__hushLive.state());
console.log('after confirm:', JSON.stringify(st).slice(0, 500));
await p.screenshot({ path: process.argv[2] + '-conf.png' });
console.log('errors:', errs);
await b.close();
