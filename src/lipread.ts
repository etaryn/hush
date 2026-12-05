import { GoogleGenAI, MediaResolution, ThinkingLevel } from '@google/genai';

export interface LipreadCandidate {
  text: string;
  confidence: number;
}

export interface LipreadResult {
  candidates: LipreadCandidate[];
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  raw: string;
}

export async function lipread(opts: {
  ai: GoogleGenAI;
  model: string;
  frames: string[];
  fps: number;
  context?: string;
  /** LOW | MEDIUM | HIGH; omitted = model default. */
  mediaResolution?: string;
  /** Context contains predicted replies from the conversation (live app). */
  conversational?: boolean;
}): Promise<LipreadResult> {
  const { ai, model, frames, fps, context } = opts;
  const mr = opts.mediaResolution?.toUpperCase();
  const mediaResolution = mr === 'LOW' ? MediaResolution.MEDIA_RESOLUTION_LOW : mr === 'MEDIUM' ? MediaResolution.MEDIA_RESOLUTION_MEDIUM : mr === 'HIGH' ? MediaResolution.MEDIA_RESOLUTION_HIGH : undefined;

  let prompt = `These are ${frames.length} consecutive frames (at ${fps} fps) of the lower face of a person silently mouthing a short English sentence (no audio). Read their lips. Return the 3 most likely sentences, most likely first, with confidence 0-1. Always return plausible spoken sentences (never describe the images or refuse); if unsure, give low confidence.`;
  if (context && opts.conversational) {
    prompt += ` ${context}\nUse the lip movements to pick among the likely replies, or read freely if none fit. If a likely reply matches the lip movements (syllable count, lip closures for p/b/m, rounding for o/w, teeth for f/v), rank it first with high confidence and return its exact wording. The generic phrasebook is a secondary list.`;
  } else if (context) {
    prompt += ` Context: ${context}. The sentence is likely, but not guaranteed, to be from the phrasebook.`;
  }

  const t0 = performance.now();
  const res = await ai.models.generateContent({
    model,
    contents: [
      {
        role: 'user',
        parts: [
          ...frames.map((data) => ({
            inlineData: { mimeType: 'image/jpeg', data },
          })),
          { text: prompt },
        ],
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseJsonSchema: {
        type: 'object',
        properties: {
          candidates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string' },
                confidence: { type: 'number' },
              },
              required: ['text', 'confidence'],
            },
          },
        },
        required: ['candidates'],
      },
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      ...(mediaResolution ? { mediaResolution } : {}),
    },
  });
  const latencyMs = performance.now() - t0;

  const raw = res.text ?? '';
  const parsed = JSON.parse(raw) as { candidates?: LipreadCandidate[] };
  const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];

  const inputTokens = res.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens =
    (res.usageMetadata?.candidatesTokenCount ?? 0) +
    (res.usageMetadata?.thoughtsTokenCount ?? 0);

  return {
    candidates,
    latencyMs,
    inputTokens,
    outputTokens,
    raw,
  };
}

export function subsample<T>(arr: T[], max: number): T[] {
  if (max <= 0) return [];
  if (arr.length <= max) return [...arr];
  if (max === 1) return [arr[0]!];

  const result: T[] = [];
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * (arr.length - 1)) / (max - 1));
    result.push(arr[idx]!);
  }
  return result;
}
