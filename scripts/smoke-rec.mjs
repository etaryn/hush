import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const p = await b.newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type()==='error' && errs.push(m.text()));
await p.goto('http://localhost:8090/', { waitUntil: 'networkidle0' });
await new Promise(r => setTimeout(r, 1500));
await p.evaluate(() => window.__hush.selectPhrase('p12'));
await p.evaluate(() => window.__hush.startCapture());
await new Promise(r => setTimeout(r, 1200));
await p.evaluate(() => window.__hush.stopCapture());
await new Promise(r => setTimeout(r, 1500));
await p.screenshot({ path: process.argv[2] });
console.log('text:', (await p.evaluate(() => document.body.innerText)).slice(0, 400).replace(/\n+/g, ' | '));
console.log('errors:', errs);
await b.close();
