// Evaluate pipeline variants on in-conversation clips saved from the demo meeting (dev view → "save clips for eval").
// Each clip has the real conversation, the predictions shown at the time, and the reply the speaker intended.
// Usage: npx tsx --env-file=.env scripts/eval-conv-clips.ts
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { subsample } from '../src/lipread.js';
import { readLips, norm } from '../src/pipeline.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const dir = 'clips-conv';
const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort();
const clips = await Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'))));
console.log(`${clips.length} in-conversation clips`);

const VARIANTS = [
  { name: 'default (lips-first, hints)', vote: false, rerank: false, hints: true },
  { name: 'no hints', vote: false, rerank: false, hints: false },
  { name: '+vote', vote: true, rerank: false, hints: true },
  { name: '+rerank', vote: false, rerank: true, hints: true },
];

function contextFor(c: any) {
  const conv = (c.conversation ?? []) as { who: string; text: string }[];
  const lastThem = [...conv].reverse().find((t) => t.who === 'them');
  return [
    'Setting: online work meeting' + (c.topic ? ` about: ${c.topic}` : '') + '.',
    lastThem ? `The other person just said: "${lastThem.text}".` : '',
    conv.length > 1 ? `Earlier conversation: ${conv.slice(0, -1).map((t) => `${t.who === 'me' ? 'User' : 'Them'}: "${t.text}"`).join(' ')}.` : '',
    c.predictions?.length ? `Likely replies (predicted from the conversation, may be wrong): ${c.predictions.map((p: string) => `"${p}"`).join(' | ')}.` : '',
  ].filter(Boolean).join('\n');
}

async function sameMeaning(pairs: { ref: string; got: string }[]): Promise<boolean[]> {
  if (!pairs.length) return [];
  const r = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `For each pair, would meeting participants receive essentially the same message if "heard" were spoken instead of "intended"? Paraphrase OK, different intent NOT OK. Be strict.\n${pairs.map((p, i) => `${i}. intended="${p.ref}" heard="${p.got}"`).join('\n')}`,
    config: { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }, responseJsonSchema: { type: 'object', properties: { same: { type: 'array', items: { type: 'boolean' } } }, required: ['same'] } },
  });
  return JSON.parse(r.text ?? '{}').same ?? [];
}

const summary: any[] = [];
for (const v of VARIANTS) {
  const rows = await Promise.all(clips.map(async (c) => {
    const frames = subsample(c.frames as string[], 24);
    const fps = Math.round(((c.fps * frames.length) / c.frames.length) * 10) / 10;
    const r = await readLips({ ai, frames, fps, context: contextFor(c), conversational: true, predictions: c.predictions ?? [], vote: v.vote, rerank: v.rerank, durationS: v.hints ? c.durationS : undefined, mouthOpenings: v.hints ? c.mouthOpenings : undefined });
    const cands = r.candidates.map((x) => x.text);
    return { ref: c.intended as string, got: cands[0] ?? '', top1: norm(cands[0] ?? '') === norm(c.intended), top3: cands.some((t) => norm(t) === norm(c.intended)), inPreds: (c.predictions ?? []).some((p: string) => norm(p) === norm(c.intended)), ms: r.latencyMs, usd: r.costUSD, conf: r.candidates[0]?.confidence ?? 0 };
  }));
  const same = await sameMeaning(rows.map((r) => ({ ref: r.ref, got: r.got })));
  rows.forEach((r, i) => console.log(`${v.name.padEnd(28)} ${r.top1 ? 'T1' : r.top3 ? 'T3' : same[i] ? 'MEAN' : '--'} conf=${r.conf.toFixed(2)} ref="${r.ref}" got="${r.got}"${r.inPreds ? ' (ref was predicted)' : ''}`));
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  summary.push({ variant: v.name, n: rows.length, top1Exact: rows.filter((r) => r.top1).length, top3Exact: rows.filter((r) => r.top3).length, top1Meaning: same.filter(Boolean).length, refInPredictions: rows.filter((r) => r.inPreds).length, medianMs: ms[Math.floor(ms.length / 2)], usdPerRead: +(rows.reduce((a, r) => a + r.usd, 0) / rows.length).toFixed(4) });
}
console.table(summary);
await fs.writeFile('data/eval-conv-clips.json', JSON.stringify(summary, null, 2));
