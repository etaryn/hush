// Conversation-context eval: does knowing what the other person just said narrow lip reading?
// For each clip, a simulated meeting line from the other participant precedes the user's silent reply.
// Conditions:
//   prior    — text only: predict 6 likely replies from the conversation (no video). Measures pure guessing.
//   convo    — lip read with the conversation + those predictions as context.
//   mismatch — lip read with a WRONG conversation (another clip's line + its predictions). Control: can the
//              video override bad context, or is the model just echoing predictions?
// Usage: npx tsx --env-file=.env scripts/eval-convo.ts [--media=MEDIUM]
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { lipread, subsample } from '../src/lipread.js';

const MODEL = 'gemini-4-hydrogen';
const MEDIA = process.argv.find((a) => a.startsWith('--media='))?.slice(8) ?? 'MEDIUM';
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

// What the other participant said just before the user's reply. Written to be natural, not to quote the answer.
const THEM: Record<string, string> = {
  p01: "Hi, looks like you just joined. Is your audio working?",
  p02: 'I think we should cut onboarding down to two screens. What do you think?',
  p03: 'QA signed off on the build this morning. When do you want to release it?',
  p04: "We can't hear you at all. Can you unmute and walk us through it?",
  p05: 'I have the dashboard open on my side, I could show you the numbers.',
  p06: 'Will someone write up what we decided today?',
  p07: 'How about we meet again Thursday at three?',
  p08: 'So the plan is to migrate billing before the freeze, unless the, uh, the latency thing... anyway.',
  p09: 'Before we move on, does anyone have anything else?',
  p10: 'This pricing debate could honestly take the rest of the hour.',
  p11: "Okay, I think that's everything for today.",
  p12: 'We still need the final designs from your team.',
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();
const hit = (list: string[], ref: string, k: number) => list.slice(0, k).some((t) => norm(t) === norm(ref));

async function predict(them: string): Promise<{ replies: string[]; tokens: [number, number] }> {
  const r = await ai.models.generateContent({
    model: MODEL,
    contents: `Online work meeting. The other participant just said: "${them}". Predict the 6 most likely short replies (under 8 words) the user might say next, most likely first. Include natural, common meeting phrasings.`,
    config: {
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object', properties: { replies: { type: 'array', items: { type: 'string' } } }, required: ['replies'] },
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });
  const u = r.usageMetadata;
  return { replies: (JSON.parse(r.text ?? '{}').replies ?? []).slice(0, 6), tokens: [u?.promptTokenCount ?? 0, (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0)] };
}

const files = (await fs.readdir('clips')).filter((f) => f.endsWith('.json')).sort();
const clips = await Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join('clips', f), 'utf8'))));
let inTok = 0, outTok = 0;
const preds: Record<string, string[]> = {};
await Promise.all(clips.map(async (c) => { const p = await predict(THEM[c.phraseId]); preds[c.phraseId] = p.replies; inTok += p.tokens[0]; outTok += p.tokens[1]; }));

const ctx = (id: string) =>
  `Online work meeting, live conversation. The other person just said: "${THEM[id]}". Likely replies predicted from the conversation (may be wrong): ${preds[id].join(' | ')}. Use the lip movements to choose among these, or read freely if none fit the lips`;

const rows: any[] = [];
const ids = clips.map((c) => c.phraseId);
const run = async (c: any, cond: string, ctxId: string) => {
  const frames = subsample(c.frames as string[], 24);
  const fps = Math.round(((c.fps * frames.length) / c.frames.length) * 10) / 10;
  const r = await lipread({ ai, model: MODEL, frames, fps, context: ctx(ctxId), mediaResolution: MEDIA });
  inTok += r.inputTokens; outTok += r.outputTokens;
  const cands = r.candidates.map((x) => x.text);
  rows.push({ id: c.phraseId, cond, ref: c.phrase, top1: cands[0], top1ok: hit(cands, c.phrase, 1), top3ok: hit(cands, c.phrase, 3), ms: Math.round(r.latencyMs) });
};
await Promise.all(clips.map(async (c, i) => {
  rows.push({ id: c.phraseId, cond: 'prior', ref: c.phrase, top1: preds[c.phraseId][0], top1ok: hit(preds[c.phraseId], c.phrase, 1), top3ok: hit(preds[c.phraseId], c.phrase, 3), top6ok: hit(preds[c.phraseId], c.phrase, 6) });
  await run(c, 'convo', c.phraseId);
  await run(c, 'mismatch', ids[(i + 6) % ids.length]);
}));

rows.sort((a, b) => (a.cond + a.id).localeCompare(b.cond + b.id));
for (const r of rows) console.log(`${r.cond.padEnd(8)} ${r.id} ${r.top1ok ? 'T1' : r.top3ok ? 'T3' : r.top6ok ? 'T6' : '--'}  ref="${r.ref}"  got="${r.top1}"`);
const summary = ['prior', 'convo', 'mismatch'].map((cond) => {
  const rs = rows.filter((r) => r.cond === cond);
  return { cond, n: rs.length, top1: rs.filter((r) => r.top1ok).length, top3: rs.filter((r) => r.top3ok).length, top6: cond === 'prior' ? rs.filter((r) => r.top6ok).length : undefined };
});
console.table(summary);
const usd = (inTok * 1.5 + outTok * 7.5) / 1e6;
console.log(`cost ~$${usd.toFixed(3)} (in ${inTok}, out ${outTok}); media ${MEDIA}`);
await fs.mkdir('data', { recursive: true });
await fs.writeFile('data/eval-convo.json', JSON.stringify({ media: MEDIA, preds, rows, summary, usd }, null, 2));
