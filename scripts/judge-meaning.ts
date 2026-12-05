// Rescore eval outputs by MEANING (would a listener get the same message?), using a text-only LLM judge.
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import fs from 'node:fs/promises';
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const convo = JSON.parse(await fs.readFile('data/eval-convo.json', 'utf8'));
const base = JSON.parse(await fs.readFile('data/eval-report.json', 'utf8'));
const pairs: { cond: string; id: string; ref: string; got: string }[] = [
  ...convo.rows.map((r: any) => ({ cond: r.cond, id: r.id, ref: r.ref, got: r.top1 ?? '' })),
  ...base.perCall.map((r: any) => ({ cond: 'phrasebook-only(hi-res)', id: r.phraseId, ref: r.reference, got: r.candidates?.[0]?.text ?? '' })),
];
const list = pairs.map((p, i) => `${i}. intended="${p.ref}" heard="${p.got}"`).join('\n');
const r = await ai.models.generateContent({
  model: 'gemini-4-hydrogen',
  contents: `A silent-speech voice proxy speaks "heard" on behalf of a user who intended "intended", in a work meeting. For each pair, would the other participants receive essentially the same message/intent (paraphrase OK, different intent NOT OK)? Be strict.\n${list}`,
  config: { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    responseJsonSchema: { type: 'object', properties: { same: { type: 'array', items: { type: 'boolean' } } }, required: ['same'] } },
});
const same: boolean[] = JSON.parse(r.text ?? '{}').same;
const by: Record<string, string[]> = {};
pairs.forEach((p, i) => { (by[p.cond] ??= []).push(same[i] ? p.id : ''); });
for (const [c, v] of Object.entries(by)) console.log(`${c.padEnd(24)} meaning-match ${v.filter(Boolean).length}/${v.length}  [${v.filter(Boolean).join(' ')}]`);
await fs.writeFile('data/judge-meaning.json', JSON.stringify({ pairs, same }, null, 2));
