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
  /** Extra measured hints (duration, rough mouth-opening count). */
  hints?: string;
  /** Replaces "N consecutive frames (at F fps)" e.g. for keyframes. */
  frameDesc?: string;
  /** Phrase-bank mode: the reply is exactly one phrase of this list. */
  closedSet?: string[];
  closedSetLips?: Record<string, string>;
}): Promise<LipreadResult> {
  const { ai, model, frames, fps, context } = opts;
  const mr = opts.mediaResolution?.toUpperCase();
  const mediaResolution = mr === 'LOW' ? MediaResolution.MEDIA_RESOLUTION_LOW : mr === 'MEDIUM' ? MediaResolution.MEDIA_RESOLUTION_MEDIUM : mr === 'HIGH' ? MediaResolution.MEDIA_RESOLUTION_HIGH : undefined;

  let prompt = `These are ${opts.frameDesc ?? `${frames.length} consecutive frames (at ${fps} fps)`} of the lower face of a person silently mouthing a short English sentence (no audio). Your job is to transcribe EXACTLY what they mouthed. Return the 3 most likely sentences, most likely first, with confidence 0-1 that reflects how well the LIP MOVEMENTS support it. Always return plausible spoken sentences (never describe the images or refuse); if unsure, give low confidence.`;
  if (opts.hints) prompt += ` ${opts.hints}`;
  if (opts.closedSet?.length) {
    prompt += `\nThe person mouthed EXACTLY ONE phrase from this list. Each phrase has a different lip signature:\n${opts.closedSet.map((b) => `- "${b}": ${opts.closedSetLips?.[b] ?? ''}`).join('\n')}\nYou have NO information about the conversation: decide ONLY from the lips. Count the syllables / mouth openings, look for lip closures (p/b/m), rounding (o/oo), teeth on lip (f/v), tongue between teeth (th), wide spread (ee/y). Compare with each signature. Candidates must be copied verbatim from the list; confidence = how well the lips match that signature.`;
  } else if (context && opts.conversational) {
    prompt += `
${context}
The lips are the evidence; the conversation is only a prior. Use it to choose between words that look alike on the lips (e.g. p/b/m, f/v, t/d/n) and to fill gaps, never to override clear lip evidence. Do not output a likely reply merely because it fits the conversation: only rank it first if its syllable count and mouth shapes (lip closures for p/b/m, rounding for o/w/oo, teeth on lip for f/v, wide spread for ee) match the frames. If the lips say something unexpected, transcribe that.`;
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

/** Second pass: score a short list of sentences against the lip frames only (no conversation). */
export async function rerank(opts: {
  ai: GoogleGenAI;
  model: string;
  frames: string[];
  fps: number;
  options: string[];
  mediaResolution?: string;
  hints?: string;
}): Promise<{ scores: number[]; latencyMs: number; inputTokens: number; outputTokens: number }> {
  const mr = opts.mediaResolution?.toUpperCase();
  const mediaResolution = mr === 'LOW' ? MediaResolution.MEDIA_RESOLUTION_LOW : mr === 'MEDIUM' ? MediaResolution.MEDIA_RESOLUTION_MEDIUM : mr === 'HIGH' ? MediaResolution.MEDIA_RESOLUTION_HIGH : undefined;
  const list = opts.options.map((o, i) => `${i + 1}. "${o}"`).join('\n');
  const prompt = `These ${opts.frames.length} frames (${opts.fps} fps) show a person silently mouthing ONE sentence. ${opts.hints ?? ''}
Candidate sentences:
${list}
Judge ONLY by the lip movements: go through each candidate syllable by syllable and check the mouth shapes (closures for p/b/m, rounding for o/w/oo, teeth on lip for f/v, wide spread for ee, open jaw for a) and the overall number of mouth openings against the frames. Return a score 0-1 for each candidate (same order) for how well the lips match it.`;
  const t0 = performance.now();
  const res = await opts.ai.models.generateContent({
    model: opts.model,
    contents: [{ role: 'user', parts: [...opts.frames.map((data) => ({ inlineData: { mimeType: 'image/jpeg', data } })), { text: prompt }] }],
    config: {
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object', properties: { scores: { type: 'array', items: { type: 'number' } } }, required: ['scores'] },
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      ...(mediaResolution ? { mediaResolution } : {}),
    },
  });
  const parsed = JSON.parse(res.text ?? '{}') as { scores?: unknown };
  const scores = Array.isArray(parsed.scores) ? parsed.scores.map((x) => Math.max(0, Math.min(1, Number(x) || 0))) : [];
  return {
    scores,
    latencyMs: performance.now() - t0,
    inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0),
  };
}
