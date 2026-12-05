import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { writeFileSync, mkdirSync } from 'node:fs';
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, apiVersion: 'v1beta' });
const model = process.argv[2] ?? 'gemini-3.8-flash-tts';
const mime = process.argv[3] ?? 'audio/wav';
const t = performance.now();
try {
  const res: any = await (ai as any).interactions.create({
    model, input: 'Say calmly: Can you hear me okay?', store: false,
    ...(mime === 'none' ? { response_modalities: ['audio'] } : mime === 'bare' ? { response_format: { type: 'audio' } } : { response_format: { type: 'audio', mime_type: mime } }),
    generation_config: { speech_config: [{ voice: 'Kore' }] },
  });
  const redact = (o: any): any => JSON.parse(JSON.stringify(o, (k, v) => (k === 'data' && typeof v === 'string' ? `<${v.length} b64 chars>` : v)));
  console.log(model, Math.round(performance.now() - t), 'ms');
  console.log(JSON.stringify(redact(res), null, 1).slice(0, 2500));
  const audio = res.output_audio ?? res.steps?.flatMap((s: any) => s.content ?? []).find((c: any) => c.type === 'audio');
  if (audio?.data) { mkdirSync('data', { recursive: true }); const b = Buffer.from(audio.data, 'base64'); writeFileSync('data/tts-probe.bin', b); console.log('header', b.subarray(0, 16).toString('latin1').replace(/[^\x20-\x7e]/g, '.'), b.length); }
} catch (e: any) { console.log(model, 'ERR', String(e?.message ?? e).slice(0, 500)); }
