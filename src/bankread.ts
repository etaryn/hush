// Fast phrase-bank reader: one model call, one forced choice from the bank (enum schema), minimal output.
import { GoogleGenAI, MediaResolution, ThinkingLevel } from '@google/genai';
import { BANK, BANK_LIPS } from './bank.js';

export interface BankReadResult {
  choice: string;
  second: string;
  confidence: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

export async function bankRead(o: {
  ai: GoogleGenAI;
  model: string;
  frames: string[];
  fps: number;
  media?: string;
  hints?: string;
  thinking?: 'LOW' | 'MINIMAL';
}): Promise<BankReadResult> {
  const mr = o.media?.toUpperCase();
  const mediaResolution = mr === 'LOW' ? MediaResolution.MEDIA_RESOLUTION_LOW : mr === 'MEDIUM' ? MediaResolution.MEDIA_RESOLUTION_MEDIUM : mr === 'HIGH' ? MediaResolution.MEDIA_RESOLUTION_HIGH : undefined;
  const prompt = [
    `${o.frames.length} frames (${o.fps} fps) of a person's lower face silently mouthing ONE of these phrases:`,
    ...BANK.map((b) => `- "${b}": ${BANK_LIPS[b]}`),
    o.hints ?? '',
    'Decide from the lips only: count the syllables / mouth openings and match the lip signature. Answer with the best phrase, the runner-up, and your confidence 0-1.',
  ].filter(Boolean).join('\n');
  const t0 = performance.now();
  const res = await o.ai.models.generateContent({
    model: o.model,
    contents: [{ role: 'user', parts: [...o.frames.map((data) => ({ inlineData: { mimeType: 'image/jpeg', data } })), { text: prompt }] }],
    config: {
      responseMimeType: 'application/json',
      responseJsonSchema: {
        type: 'object',
        properties: { choice: { type: 'string', enum: BANK }, second: { type: 'string', enum: BANK }, confidence: { type: 'number' } },
        required: ['choice', 'second', 'confidence'],
      },
      thinkingConfig: { thinkingLevel: o.thinking === 'MINIMAL' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW },
      ...(mediaResolution ? { mediaResolution } : {}),
    },
  });
  const latencyMs = Math.round(performance.now() - t0);
  const p = JSON.parse(res.text ?? '{}') as { choice?: string; second?: string; confidence?: number };
  const choice = BANK.includes(p.choice ?? '') ? p.choice! : BANK[0];
  const second = BANK.includes(p.second ?? '') && p.second !== choice ? p.second! : '';
  const u = res.usageMetadata;
  return {
    choice,
    second,
    confidence: Math.max(0, Math.min(1, Number(p.confidence) || 0)),
    latencyMs,
    inputTokens: u?.promptTokenCount ?? 0,
    outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
  };
}
