// Speed/accuracy sweep for lip reading: media resolution x frame count x thinking level, on the recorded clips
// with the phrasebook context (same as eval condition b). Usage: npx tsx --env-file=.env scripts/eval-speed.ts
import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { lipread, subsample } from '../src/lipread.js';
import { PHRASES, DISTRACTORS } from '../src/phrases.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();
const VARIANTS = [
  { name: 'carbon LOW-res 16f', model: 'gemini-4-carbon', media: 'LOW', n: 16, thinking: 'LOW' },
  { name: 'carbon LOW-res 24f (repeat)', model: 'gemini-4-carbon', media: 'LOW', n: 24, thinking: 'LOW' },
];
const files = (await fs.readdir('clips')).filter((f) => f.endsWith('.json')).sort();
const clips = await Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join('clips', f), 'utf8'))));
const book = [...PHRASES.map((p) => p.text), ...DISTRACTORS];
const context = `Online work meeting. Candidate phrasebook: ${book.join(' | ')}`;
const out: any[] = [];
for (const v of VARIANTS) {
  const rows: { ms: number; t1: boolean; t3: boolean; usd: number }[] = [];
  for (let i = 0; i < clips.length; i += 4) {
    await Promise.all(clips.slice(i, i + 4).map(async (c) => {
      const frames = subsample(c.frames as string[], v.n);
      const fps = Math.round(((c.fps * frames.length) / c.frames.length) * 10) / 10;
      let r;
      try { r = await lipread({ ai, model: v.model, frames, fps, context, mediaResolution: v.media }); } catch (e) { console.log(v.name, 'error', String((e as Error).message).slice(0, 160)); return; }
      const cands = r.candidates.map((x) => norm(x.text));
      rows.push({ ms: r.latencyMs, t1: cands[0] === norm(c.phrase), t3: cands.slice(0, 3).includes(norm(c.phrase)), usd: (r.inputTokens * 1.5 + r.outputTokens * 7.5) / 1e6 });
    }));
  }
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  if (!rows.length) continue;
  const s = { variant: v.name, n: rows.length, allMs: ms.map((x) => Math.round(x / 100) / 10).join(' '), medianMs: Math.round(ms[Math.floor(ms.length / 2)]), maxMs: Math.round(ms[ms.length - 1]), top1: rows.filter((r) => r.t1).length, top3: rows.filter((r) => r.t3).length, usdPerRead: +(rows.reduce((a, r) => a + r.usd, 0) / rows.length).toFixed(4) };
  console.log(JSON.stringify(s)); out.push(s);
}
await fs.writeFile('data/eval-speed.json', JSON.stringify(out, null, 2));
