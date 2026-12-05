// Keyframes vs uniform frames on hi-res in-conversation clips (dev view: "hi-res keyframes" + "save clips for eval").
// Same clips, same pipeline (vote on), only the frame selection and media resolution change.
// Usage: npx tsx --env-file=.env scripts/eval-keyframes.ts
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readLips, norm } from '../src/pipeline.js';
import { selectKeyframes, uniformIndices } from '../src/keyframes.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const dir = 'clips-conv';
const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort();
const clips = (await Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'))))).filter((c) => c.hiRes);
console.log(`${clips.length} hi-res in-conversation clips`);

type Pick = (c: any) => { idx: number[]; media: string; keyframes: boolean };
const VARIANTS: { name: string; pick: Pick }[] = [
  { name: 'uniform 24 @ LOW (current)', pick: (c) => ({ idx: uniformIndices(c.frames.length, 24), media: 'LOW', keyframes: false }) },
  { name: 'keyframes 12 @ HIGH', pick: (c) => ({ idx: selectKeyframes(c.frames.length, c.energy ?? [], 12), media: 'HIGH', keyframes: true }) },
  { name: 'uniform 12 @ HIGH', pick: (c) => ({ idx: uniformIndices(c.frames.length, 12), media: 'HIGH', keyframes: false }) },
  { name: 'keyframes 12 @ MEDIUM', pick: (c) => ({ idx: selectKeyframes(c.frames.length, c.energy ?? [], 12), media: 'MEDIUM', keyframes: true }) },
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
    const p = v.pick(c);
    const frames = p.idx.map((i) => c.frames[i]);
    const fps = p.keyframes ? 30 : Math.round(((c.fps * frames.length) / c.frames.length) * 10) / 10;
    const frameDesc = p.keyframes ? `${frames.length} keyframes (in time order, chosen at the moments the mouth shape changes most) from a ${c.durationS} s high-resolution capture` : undefined;
    const r = await readLips({ ai, frames, fps, context: contextFor(c), conversational: true, predictions: c.predictions ?? [], vote: true, media: p.media, frameDesc });
    const cands = r.candidates.map((x) => x.text);
    return { ref: c.intended as string, got: cands[0] ?? '', top1: norm(cands[0] ?? '') === norm(c.intended), top3: cands.some((t) => norm(t) === norm(c.intended)), ms: r.latencyMs, usd: r.costUSD };
  }));
  const same = await sameMeaning(rows.map((r) => ({ ref: r.ref, got: r.got })));
  rows.forEach((r, i) => console.log(`${v.name.padEnd(28)} ${r.top1 ? 'T1' : r.top3 ? 'T3' : same[i] ? 'MEAN' : '--'} ref="${r.ref}" got="${r.got}" ${(r.ms / 1000).toFixed(1)}s`));
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  summary.push({ variant: v.name, n: rows.length, top1Exact: rows.filter((r) => r.top1).length, top3Exact: rows.filter((r) => r.top3).length, top1Meaning: same.filter(Boolean).length, medianMs: ms[Math.floor(ms.length / 2)], usdPerRead: +(rows.reduce((a, r) => a + r.usd, 0) / rows.length).toFixed(4) });
}
console.table(summary);
await fs.writeFile('data/eval-keyframes.json', JSON.stringify(summary, null, 2));
