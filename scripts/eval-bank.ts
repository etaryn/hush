// Phrase-bank reader comparison: current pipeline (two-model vote, 24 frames) vs the fast single-call reader.
// Uses saved bank-mode clips (bank: true, or legacy clips whose live answer was a bank phrase).
// Accuracy is reported only on clips with a bank label (intended is a bank phrase); latency on all.
// Usage: npx tsx --env-file=.env scripts/eval-bank.ts [maxClips]
import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readLips, buildHints } from '../src/pipeline.js';
import { bankRead } from '../src/bankread.js';
import { BANK, BANK_LIPS } from '../src/bank.js';
import { uniformIndices } from '../src/keyframes.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const dir = 'clips-conv';
const all = await Promise.all((await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().map(async (f) => ({ f, ...JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) })));
const clips = all.filter((c: any) => c.bank || BANK.includes(c.live?.candidates?.[0]?.text)).slice(0, Number(process.argv[2]) || 99);
console.log(`${clips.length} bank clips, ${clips.filter((c: any) => BANK.includes(c.intended)).length} labelled`);

const sub = (c: any, k: number) => {
  const idx = uniformIndices(c.frames.length, Math.min(k, c.frames.length));
  return { frames: idx.map((i) => c.frames[i]), fps: Math.round(((c.fps * idx.length) / c.frames.length) * 10) / 10 };
};

type Out = { choice: string; ms: number };
const VARIANTS: { name: string; run: (c: any) => Promise<Out> }[] = [
  {
    name: 'current: Carbon+Hydrogen vote, 24',
    run: async (c) => {
      const s = sub(c, 24);
      const r = await readLips({ ai, ...s, context: '', conversational: false, predictions: [], vote: true, media: 'LOW', closedSet: BANK, closedSetLips: BANK_LIPS, durationS: c.durationS, mouthOpenings: c.mouthOpenings });
      return { choice: r.candidates[0]?.text ?? '', ms: r.latencyMs };
    },
  },
  ...(['gemini-4-hydrogen', 'gemini-4-carbon'] as const).flatMap((model) =>
    [12, 24].map((k) => ({
      name: `fast: ${model.replace('gemini-4-', '')}, ${k}`,
      run: async (c: any) => {
        const s = sub(c, k);
        const r = await bankRead({ ai, model, ...s, media: 'LOW', hints: buildHints(c.durationS, c.mouthOpenings) });
        return { choice: r.choice, ms: r.latencyMs };
      },
    })),
  ),
];

const results: Record<string, Out[]> = {};
for (const v of VARIANTS) {
  results[v.name] = await Promise.all(clips.map((c: any) => v.run(c).catch(() => ({ choice: 'ERR', ms: NaN }))));
}
const base = results[VARIANTS[0].name];
const table = VARIANTS.map((v) => {
  const rs = results[v.name];
  const ms = rs.map((r) => r.ms).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  const lab = clips.map((c: any, i: number) => ({ c, r: rs[i] })).filter(({ c }) => BANK.includes(c.intended));
  return {
    variant: v.name,
    medianS: +(ms[Math.floor(ms.length / 2)] / 1000).toFixed(1),
    maxS: +(ms[ms.length - 1] / 1000).toFixed(1),
    agreesWithCurrent: `${rs.filter((r, i) => r.choice === base[i].choice).length}/${rs.length}`,
    correct: lab.length ? `${lab.filter(({ c, r }) => r.choice === c.intended).length}/${lab.length}` : 'n/a',
    errors: rs.filter((r) => r.choice === 'ERR').length,
  };
});
clips.forEach((c: any, i: number) => console.log(`${String(c.id ?? c.f).slice(-6)} intended=${BANK.includes(c.intended) ? c.intended : '?'} | ${VARIANTS.map((v) => results[v.name][i].choice).join(' | ')}`));
console.table(table);
await fs.mkdir('data', { recursive: true });
await fs.writeFile('data/eval-bank.json', JSON.stringify(table, null, 2));
