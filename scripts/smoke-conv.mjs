import puppeteer from 'puppeteer-core';
const base = process.argv[3] ?? 'http://localhost:8091';
const out = process.argv[2];
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], defaultViewport: { width: 1280, height: 800 } });
const p = await b.newPage();
const errs = []; p.on('pageerror', e => errs.push('pageerror ' + e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
const posts = []; p.on('request', r => { if (r.method() === 'POST') { const d = JSON.parse(r.postData() || '{}'); posts.push({ url: r.url(), conversation: d.conversation, predictions: d.predictions, frames: d.frames?.length }); } });
const wait = ms => new Promise(r => setTimeout(r, ms));
await p.goto(base + '/', { waitUntil: 'networkidle0' });
await wait(3500);
// type "them" line via the text box
const input = await p.$('input[placeholder^="What did they say"]');
await input.type('Did you get a chance to look at the budget?'); await p.keyboard.press('Enter');
let preds = [];
for (let i = 0; i < 30 && !preds.length; i++) { await wait(500); preds = await p.evaluate(() => window.__hushLive.predictions()); }
console.log('predictions:', preds);
await p.screenshot({ path: out + '-preds.png' });
// click first chip
const clicked = await p.evaluate((t) => { const el = [...document.querySelectorAll('button, .chip, [role=button]')].find(e => e.textContent.trim() === t); el?.click(); return !!el; }, preds[0]);
await wait(600);
console.log('chip clicked:', clicked, 'conversation:', JSON.stringify(await p.evaluate(() => window.__hushLive.conversation())));
// second them line then a lip-read capture
await p.evaluate(() => window.__hushLive.addThem('Great, can you send me the revised numbers by Friday?'));
preds = [];
for (let i = 0; i < 30; i++) { await wait(500); const s = await p.evaluate(() => window.__hushLive.state()); if (posts.filter(x => x.url.includes('predict')).length >= 2 && s.predictions?.length) break; }
await p.evaluate(() => document.activeElement?.blur());
await p.evaluate(() => window.__hushLive.startCapture()); await wait(2000); await p.evaluate(() => window.__hushLive.stopCapture());
let st;
for (let i = 0; i < 40; i++) { await wait(500); st = await p.evaluate(() => window.__hushLive.state()); if (st.candidates?.length) break; }
console.log('candidates:', JSON.stringify(st.candidates));
await p.screenshot({ path: out + '-cands.png' });
console.log('posts:', JSON.stringify(posts.map(x => ({ url: x.url.replace(base, ''), conv: x.conversation?.length, preds: x.predictions?.length, frames: x.frames }))));
console.log('errors:', errs);
await b.close();
