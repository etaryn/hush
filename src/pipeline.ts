// The full lip-reading pipeline, shared by the live server and the offline evals so both measure the same thing.
//   1. Carbon (primary) and Hydrogen (backstop) read the lips in parallel with the conversation as a prior.
//   2. Optional VOTE: merge both models' candidates (confidence-weighted) when both answer in time.
//   3. Optional RERANK: a second, lips-only pass scores the top candidates syllable by syllable.
import type { GoogleGenAI } from '@google/genai';
import { lipread, rerank, type LipreadCandidate } from './lipread.js';

export const PRICE = { in: 1.5 / 1e6, out: 7.5 / 1e6 }; // Hydrogen list price; Carbon is unpublished, treated the same (estimate)

export interface PipelineOptions {
  ai: GoogleGenAI;
  frames: string[];
  fps: number;
  context: string;
  conversational: boolean;
  predictions: string[];
  media?: string;
  primary?: string;
  backup?: string;
  graceMs?: number;
  vote?: boolean;
  rerank?: boolean;
  /** Measured hints: utterance duration and rough count of mouth openings. */
  durationS?: number;
  mouthOpenings?: number;
  frameDesc?: string;
  closedSet?: string[];
  closedSetLips?: Record<string, string>;
}

export interface ScoredCandidate extends LipreadCandidate {
  predicted: boolean;
  rerankScore?: number;
}

export interface PipelineResult {
  candidates: ScoredCandidate[];
  model: string;
  latencyMs: number;
  costUSD: number;
  debug: {
    primary?: { candidates: LipreadCandidate[]; ms: number } | { error: string };
    backup?: { candidates: LipreadCandidate[]; ms: number } | { error: string };
    voted: boolean;
    reranked: boolean;
    rerankMs?: number;
    hints: string;
  };
}

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();

export function buildHints(durationS?: number, mouthOpenings?: number): string {
  const parts: string[] = [];
  if (durationS && durationS > 0) parts.push(`The utterance lasted about ${durationS.toFixed(1)} s.`);
  if (mouthOpenings && mouthOpenings > 0) parts.push(`A motion detector counted roughly ${mouthOpenings} mouth-opening movements (a noisy syllable estimate).`);
  return parts.join(' ');
}

const clean = (cs: LipreadCandidate[]) =>
  cs
    .filter((c) => c && typeof c.text === 'string' && c.text.trim())
    .map((c) => ({ text: c.text.trim(), confidence: Math.max(0, Math.min(1, Number(c.confidence) || 0)) }));

export async function readLips(o: PipelineOptions): Promise<PipelineResult> {
  const primaryModel = o.primary ?? 'gemini-4-carbon';
  const backupModel = o.backup ?? 'gemini-4-hydrogen';
  const graceMs = o.graceMs ?? 9000;
  const media = o.media ?? 'LOW';
  const hints = buildHints(o.durationS, o.mouthOpenings);
  const t0 = Date.now();
  let cost = 0;
  const debug: PipelineResult['debug'] = { voted: false, reranked: false, hints };

  const run = (model: string) =>
    lipread({ ai: o.ai, model, frames: o.frames, fps: o.fps, context: o.context, conversational: o.conversational, mediaResolution: media, hints, frameDesc: o.frameDesc, closedSet: o.closedSet, closedSetLips: o.closedSetLips }).then((r) => {
      cost += r.inputTokens * PRICE.in + r.outputTokens * PRICE.out;
      return { model, candidates: clean(r.candidates), ms: Date.now() - t0 };
    });
  const primary = run(primaryModel);
  const backup = run(backupModel);
  primary.then((p) => (debug.primary = { candidates: p.candidates, ms: p.ms }), (e) => (debug.primary = { error: String(e?.message ?? e).slice(0, 120) }));
  backup.then((p) => (debug.backup = { candidates: p.candidates, ms: p.ms }), (e) => (debug.backup = { error: String(e?.message ?? e).slice(0, 120) }));

  const timeout = <T>(ms: number) => new Promise<T | null>((r) => setTimeout(() => r(null), ms));
  let winner = await Promise.race([primary, timeout<Awaited<typeof primary>>(graceMs)]).catch(() => null);
  if (!winner) winner = await Promise.any([primary, backup]);
  let candidates: LipreadCandidate[] = winner.candidates;
  let model = winner.model;

  if (o.vote) {
    // Give the other model a short window, then merge by summed confidence (primary weighted higher).
    const other = winner.model === primaryModel ? backup : primary;
    const extra = await Promise.race([other, timeout<Awaited<typeof other>>(1500)]).catch(() => null);
    if (extra && extra.candidates.length) {
      const score = new Map<string, { text: string; s: number }>();
      const add = (cs: LipreadCandidate[], w: number) =>
        cs.forEach((c, i) => {
          const k = norm(c.text);
          const cur = score.get(k) ?? { text: c.text, s: 0 };
          cur.s += w * c.confidence * (1 - i * 0.15);
          score.set(k, cur);
        });
      add(winner.candidates, winner.model === primaryModel ? 1 : 0.6);
      add(extra.candidates, extra.model === primaryModel ? 1 : 0.6);
      const merged = [...score.values()].sort((a, b) => b.s - a.s).slice(0, 3);
      // Normalise by the maximum possible score (both models, rank 0, confidence 1).
      candidates = merged.map((m) => ({ text: m.text, confidence: Math.min(1, m.s / 1.6) }));
      model = `${primaryModel}+${backupModel} vote`;
      debug.voted = true;
    }
  }

  let scored: ScoredCandidate[] = candidates.slice(0, 3).map((c) => ({ ...c, predicted: o.predictions.some((p) => norm(p) === norm(c.text)) }));

  if (o.rerank && scored.length > 1) {
    try {
      const rr = await rerank({ ai: o.ai, model: primaryModel, frames: o.frames, fps: o.fps, options: scored.map((c) => c.text), mediaResolution: media, hints });
      cost += rr.inputTokens * PRICE.in + rr.outputTokens * PRICE.out;
      if (rr.scores.length === scored.length) {
        scored = scored.map((c, i) => ({ ...c, rerankScore: rr.scores[i] }));
        // Combine first-pass confidence with the lips-only score; the lips-only score dominates.
        scored.sort((a, b) => 0.7 * (b.rerankScore ?? 0) + 0.3 * b.confidence - (0.7 * (a.rerankScore ?? 0) + 0.3 * a.confidence));
        debug.reranked = true;
        debug.rerankMs = Math.round(rr.latencyMs);
      }
    } catch {
      /* keep first-pass order */
    }
  }

  return { candidates: scored, model, latencyMs: Date.now() - t0, costUSD: cost, debug };
}
