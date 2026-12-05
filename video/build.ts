// Hush demo video builder. Re-runnable: npx tsx video/build.ts   (from the hush folder)
// Drop live screen recordings in video/clips/demo1.mp4, demo2.mp4, demo3.mp4 (any of .mp4/.mov/.webm/.mkv), then rebuild.
// Narration audio is cached in video/out/audio by text hash, so rebuilding costs nothing unless the narration changes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname);
const HUSH = path.resolve(ROOT, '..');
const OUT = path.join(ROOT, 'out');
const req = createRequire(path.join(ROOT, 'package.json'));
const FFMPEG: string = req('ffmpeg-static');
const puppeteer = createRequire('C:/Users/ethan/projects/just-build-lah/package.json')('puppeteer-core');
for (const d of ['audio', 'slides', 'parts']) fs.mkdirSync(path.join(OUT, d), { recursive: true });

const script = JSON.parse(fs.readFileSync(path.join(ROOT, 'script.json'), 'utf8')) as { scenes: { id: string; narration?: string; layout?: string; clip?: string }[] };

// Phrase bank straight from the app (read-only), so the slide matches whatever ships.
const bankMod: any = await import(new URL('../src/bank.ts', import.meta.url).href);
const BANK: string[] = bankMod.BANK ?? [];
const BANK_LIPS: Record<string, string> = bankMod.BANK_LIPS ?? {};

function apiKey(): string {
  const env = fs.readFileSync(path.join(HUSH, '.env'), 'utf8');
  const m = env.match(/^GEMINI_API_KEY\s*=\s*(.+)$/m);
  if (!m) throw new Error('GEMINI_API_KEY missing in .env');
  return m[1].trim().replace(/^["']|["']$/g, '');
}

function wavFromPcm(pcm: Buffer, rate = 24000, ch = 1): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * ch * 2, 28); h.writeUInt16LE(ch * 2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function tts(text: string): Promise<string> {
  const file = path.join(OUT, 'audio', crypto.createHash('sha1').update('Charon|' + text).digest('hex').slice(0, 16) + '.wav');
  if (fs.existsSync(file)) return file;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey() },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } } } },
      }),
    });
    if (!r.ok) { console.error(`tts ${r.status} (attempt ${attempt})`); await new Promise((s) => setTimeout(s, 1500)); continue; }
    const j: any = await r.json();
    const part = j.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData);
    if (!part) { console.error('tts: no audio part'); continue; }
    const buf = Buffer.from(part.inlineData.data, 'base64');
    const mime: string = part.inlineData.mimeType ?? '';
    const rate = Number(mime.match(/rate=(\d+)/)?.[1] ?? 24000);
    fs.writeFileSync(file, buf.subarray(0, 4).toString() === 'RIFF' ? buf : wavFromPcm(buf, rate));
    return file;
  }
  throw new Error('TTS failed for: ' + text.slice(0, 40));
}

function wavSeconds(file: string): number {
  const b = fs.readFileSync(file);
  const rate = b.readUInt32LE(24), bps = b.readUInt16LE(34), ch = b.readUInt16LE(22);
  let off = 12;
  while (off < b.length - 8) {
    const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'data') return Math.min(size, b.length - off - 8) / (rate * ch * (bps / 8));
    off += 8 + size;
  }
  return 0;
}

function img64(p: string): string {
  return fs.existsSync(p) ? `data:image/png;base64,${fs.readFileSync(p).toString('base64')}` : '';
}
const SHOT_CLOUD = img64(path.join(ROOT, 'assets', 'cloud.png'));
const SHOT_BANK = img64(path.join(ROOT, 'assets', 'bank.png'));

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@500;700;800&family=Gochi+Hand&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
body{width:1920px;height:1080px;overflow:hidden;font-family:'Bricolage Grotesque',system-ui,sans-serif;color:#2a1d6b;
 background:radial-gradient(circle at 12% 15%,#ffd6ec 0,transparent 38%),radial-gradient(circle at 88% 85%,#d8ccff 0,transparent 40%),linear-gradient(135deg,#f3eefe,#fde2f1)}
.wrap{position:absolute;inset:80px 120px;display:flex;flex-direction:column;justify-content:center}
.kicker{font-family:'Gochi Hand',cursive;color:#ff4fa3;font-size:46px;margin-bottom:10px}
h1{font-size:96px;line-height:1.02;font-weight:800;letter-spacing:-.02em}
h2{font-size:76px;line-height:1.05;font-weight:800;letter-spacing:-.02em;margin-bottom:40px}
.card{background:#fffdf7;border:3px solid #2a1d6b;border-radius:26px;box-shadow:8px 10px 0 #2a1d6b;padding:34px 40px}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:40px}
.card h3{font-size:40px;font-weight:800;margin-bottom:14px}
.card p{font-size:30px;line-height:1.35;font-weight:500}
.big{font-size:44px;font-weight:700;line-height:1.3}
.pink{color:#ff4fa3}
.chip{display:inline-block;padding:14px 30px;margin:0 18px 22px 0;border-radius:999px;background:#fff;border:3px solid #2a1d6b;box-shadow:5px 6px 0 #2a1d6b;font-size:42px;font-weight:800}
.logo{font-size:220px;font-weight:800;color:#fff;-webkit-text-stroke:6px #ff4fa3;paint-order:stroke fill;text-shadow:10px 12px 0 #2a1d6b;letter-spacing:-.03em;line-height:1}
.shot{border:3px solid #2a1d6b;border-radius:22px;box-shadow:8px 10px 0 #2a1d6b;display:block}
.hand{font-family:'Gochi Hand',cursive}
.foot{position:absolute;left:120px;right:120px;bottom:60px;font-size:28px;opacity:.75}
`;

function slideHtml(layout: string, extra: { n?: number } = {}): string {
  const bankChips = `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:26px">${BANK.map((b) => {
    const [syl, shape] = (BANK_LIPS[b] ?? '').split(';');
    return `<div class="card" style="padding:22px 26px"><div style="font-size:40px;font-weight:800">${b}</div><div class="hand pink" style="font-size:30px">${syl ?? ''}</div><div style="font-size:21px;line-height:1.3;margin-top:6px">${(shape ?? '').trim()}</div></div>`;
  }).join('')}</div>`;
  const body: Record<string, string> = {
    title: `<div class="wrap" style="display:flex;flex-direction:column;justify-content:center;height:900px">
      <div class="logo">Hush</div>
      <div class="kicker" style="font-size:64px;margin-top:20px">mouth it. Hush says it.</div>
      <p class="big" style="margin-top:40px;max-width:1300px">A silent voice for meetings: Gemini reads your lips and speaks for you.</p>
      <p style="font-size:30px;margin-top:50px;opacity:.8">Gemini 4 Carbon + Hydrogen lip reading &middot; Gemini text-to-speech &middot; Cloud Run</p></div>`,
    who: `<div class="wrap"><div class="kicker">who it's for</div><h2>Almost everyone can still move their lips.</h2>
      <div class="grid3">
        <div class="card"><h3>Lost their voice</h3><p>After throat surgery, on voice rest, with a breathing tube. Often with hands that can't type easily.</p></div>
        <div class="card"><h3>Hands &amp; eyes busy</h3><p>Holding a rail on a train, carrying a baby, cooking, walking.</p></div>
        <div class="card"><h3>Silent but present</h3><p>Library, open office, a sleeping child. Stay in the call, eyes up.</p></div>
      </div>
      <p class="big" style="margin-top:56px">Why not just type? <span class="pink">Typing needs your hands and your eyes. Mouthing needs neither.</span></p></div>`,
    idea: `<div class="wrap"><div class="kicker">the idea</div><h2>Lip-read like a person does.</h2>
      <div style="display:flex;gap:60px;align-items:center">
        <div style="flex:1">
          <div class="card" style="margin-bottom:34px"><h3>1 &middot; Hear the conversation</h3><p>Hush listens to the other side of the call, so it knows what replies make sense.</p></div>
          <div class="card"><h3>2 &middot; Your lips decide</h3><p>The mouth movements pick what you actually said. Then a Gemini voice says it.</p></div>
        </div>
        ${SHOT_CLOUD ? `<img class="shot" src="${SHOT_CLOUD}" style="width:820px">` : ''}
      </div></div>`,
    limits: `<div class="wrap"><div class="kicker">the honest part</div><h2>Lip reading is hard.</h2>
      <div class="grid3">
        <div class="card"><h3 style="font-size:64px">p = b = m</h3><p>Many sounds look identical on the lips (f/v, t/d/n too).</p></div>
        <div class="card"><h3 style="font-size:64px">~1 in 5</h3><p>words wrong, even for trained lip-reading models.</p></div>
        <div class="card"><h3 style="font-size:64px">~1 in 3</h3><p>meaning right in our open-vocabulary tests. Each read takes 8&ndash;11 s.</p></div>
      </div>
      <p class="big" style="margin-top:56px">So the MVP narrows the problem, <span class="pink">honestly.</span></p></div>`,
    bank: `<div class="wrap"><div class="kicker">proof of concept</div><h2 style="margin-bottom:30px">${BANK.length} replies, each one looks different on the lips.</h2>
      ${bankChips}
      <p class="big" style="margin-top:34px">The reader decides from <span class="pink">your lips alone</span>; it never sees the predicted likelihoods.</p></div>`,
    demointro: `<div class="wrap" style="display:flex;flex-direction:column;justify-content:center;height:900px">
      <div class="kicker" style="font-size:64px">live</div><h1>Every meeting is freshly<br>written by Gemini.</h1>
      <p class="big" style="margin-top:40px">Nothing rehearsed. Mouth a reply, and the scoreboard keeps it honest.</p></div>`,
    creative: `<div class="wrap"><div class="kicker">creative decisions</div><h2>Make the thinking visible.</h2>
      <div style="display:flex;gap:50px;align-items:flex-start">
        <div style="flex:1;display:grid;grid-template-columns:1fr 1fr;gap:30px">
          <div class="card"><h3>Thought cloud</h3><p>The conversation's guesses float around your face.</p></div>
          <div class="card"><h3>Decode caption</h3><p>Guesses dissolve; your words decode out of the noise.</p></div>
          <div class="card"><h3>A voice each</h3><p>Gemini TTS: one voice for you, another for them.</p></div>
          <div class="card"><h3>Live scoreboard</h3><p>Every read counted, right or wrong.</p></div>
        </div>
        ${SHOT_BANK ? `<img class="shot" src="${SHOT_BANK}" style="width:700px">` : ''}
      </div></div>`,
    close: `<div class="wrap" style="display:flex;flex-direction:column;justify-content:center;height:900px">
      <div class="logo" style="font-size:170px">Hush</div>
      <p class="big" style="margin-top:36px">Almost everyone can still move their lips. <span class="pink">Hush gives them a voice.</span></p>
      <p style="font-size:38px;margin-top:50px;font-weight:700">hush-phgxhbxeta-as.a.run.app<br>github.com/etaryn/hush</p>
      <p style="font-size:28px;margin-top:30px;opacity:.75">Hackathon prototype &middot; not a medical device &middot; Just Build Lah! 2026</p></div>`,
    placeholder: `<div class="wrap" style="display:flex;flex-direction:column;justify-content:center;align-items:center;height:900px">
      <div class="card" style="padding:80px 120px;text-align:center"><div class="kicker">placeholder</div><h1>Live demo clip ${extra.n} goes here</h1>
      <p style="font-size:30px;margin-top:24px">video/clips/demo${extra.n}.mp4</p></div></div>`,
  };
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${body[layout] ?? ''}</body></html>`;
}

function ff(args: string[]) {
  execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
}
function probe(file: string): string {
  try { execFileSync(FFMPEG, ['-hide_banner', '-i', file], { stdio: 'pipe' }); return ''; } catch (e: any) { return String(e.stderr ?? ''); }
}
function findClip(name: string): string | null {
  for (const ext of ['mp4', 'mov', 'webm', 'mkv']) {
    const p = path.join(ROOT, 'clips', `${name}.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const VENC = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30'];
const AENC = ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, defaultViewport: { width: 1920, height: 1080 } });
const page = await browser.newPage();
async function renderSlide(layout: string, out: string, extra = {}) {
  await page.setContent(slideHtml(layout, extra), { waitUntil: 'load', timeout: 60000 });
  await page.evaluate(() => Promise.race([(document as any).fonts.ready, new Promise((r) => setTimeout(r, 6000))]));
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: out });
}

const parts: string[] = [];
const timeline: string[] = [];
let t = 0;
let clipN = 0;
for (const s of script.scenes) {
  const part = path.join(OUT, 'parts', `${s.id}.mp4`);
  if (s.clip) {
    clipN++;
    const src = findClip(s.clip);
    if (src) {
      const hasAudio = /Audio:/.test(probe(src));
      const vf = 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0xf3eefe,setsar=1';
      ff(hasAudio
        ? ['-i', src, '-vf', vf, ...VENC, ...AENC, '-shortest', part]
        : ['-i', src, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-vf', vf, ...VENC, ...AENC, '-shortest', part]);
    } else {
      const png = path.join(OUT, 'slides', `${s.id}.png`);
      await renderSlide('placeholder', png, { n: clipN });
      ff(['-loop', '1', '-i', png, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '6', ...VENC, ...AENC, part]);
    }
  } else {
    const wav = await tts(s.narration!);
    const dur = wavSeconds(wav) + 0.6;
    const png = path.join(OUT, 'slides', `${s.id}.png`);
    await renderSlide(s.layout!, png);
    // Slow push-in so stills don't feel frozen.
    const frames = Math.ceil(dur * 30);
    const zoom = `zoompan=z='1+0.04*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    ff(['-i', png, '-i', wav, '-filter_complex', `[0:v]scale=3840:2160,${zoom}[v];[1:a]adelay=200|200,apad[a]`, '-map', '[v]', '-map', '[a]', '-t', dur.toFixed(2), ...VENC, ...AENC, part]);
  }
  const d = Number((probe(part).match(/Duration: (\d+):(\d+):([\d.]+)/) ?? []).slice(1).reduce((a, x, i) => a + Number(x) * [3600, 60, 1][i], 0));
  timeline.push(`${String(Math.floor(t / 60))}:${(t % 60).toFixed(1).padStart(4, '0')}  ${s.id.padEnd(10)} ${d.toFixed(1)} s${s.clip && !findClip(s.clip) ? '  (placeholder)' : ''}`);
  t += d;
  parts.push(part);
}
await browser.close();

const list = path.join(OUT, 'parts', 'list.txt');
fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n'));
const final = path.join(OUT, 'hush-demo.mp4');
ff(['-f', 'concat', '-safe', '0', '-i', list, ...VENC, ...AENC, '-movflags', '+faststart', final]);
console.log(timeline.join('\n'));
console.log(`TOTAL ${t.toFixed(1)} s -> ${final}`);
