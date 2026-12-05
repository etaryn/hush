import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { PHRASES, DISTRACTORS } from '../src/phrases.js';
import { lipread, subsample, type LipreadCandidate } from '../src/lipread.js';

interface Clip {
  phraseId: string;
  phrase: string;
  fps: number;
  frames: string[];
}

type ConditionId = 'a' | 'b' | 'c' | 'd';

interface ConditionSpec {
  id: ConditionId;
  model: string;
  useContext: boolean;
  inputCostPerM: number;
  outputCostPerM: number;
}

const CONDITIONS: Record<ConditionId, ConditionSpec> = {
  a: {
    id: 'a',
    model: 'gemini-4-hydrogen',
    useContext: false,
    inputCostPerM: 1.5,
    outputCostPerM: 7.5,
  },
  b: {
    id: 'b',
    model: 'gemini-4-hydrogen',
    useContext: true,
    inputCostPerM: 1.5,
    outputCostPerM: 7.5,
  },
  c: {
    id: 'c',
    model: 'gemini-4-neon',
    useContext: false,
    inputCostPerM: 3.0,
    outputCostPerM: 15.0,
  },
  d: {
    id: 'd',
    model: 'gemini-4-neon',
    useContext: true,
    inputCostPerM: 3.0,
    outputCostPerM: 15.0,
  },
};

interface PerCallRecord {
  phraseId: string;
  condition: ConditionId;
  model: string;
  context: boolean;
  reference: string;
  candidates: LipreadCandidate[];
  wer: number;
  top1Exact: boolean;
  top3Hit: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
  error?: string;
}

interface ConditionSummary {
  condition: ConditionId;
  model: string;
  context: boolean;
  n: number;
  meanWER: number;
  top1ExactRate: number;
  top3HitRate: number;
  meanLatencyMs: number;
  totalCostUSD: number;
  errors: number;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9' ]/g, ' ')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordLevenshtein(a: string[], b: string[]): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array<number>(n + 1).fill(0),
  );

  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost,
      );
    }
  }

  return dp[m]![n]!;
}

function computeWER(reference: string, hypothesis: string): number {
  const refNorm = normalise(reference);
  const hypNorm = normalise(hypothesis);
  const refWords = refNorm ? refNorm.split(' ') : [];
  const hypWords = hypNorm ? hypNorm.split(' ') : [];

  if (refWords.length === 0) {
    return hypWords.length === 0 ? 0 : 1;
  }
  return wordLevenshtein(refWords, hypWords) / refWords.length;
}

function parseArgs(argv: string[]): {
  dry: boolean;
  conditions: ConditionId[];
} {
  const dry = argv.includes('--dry');
  const condArg = argv.find((a) => a.startsWith('--conditions='));
  let conditions: ConditionId[] = ['a', 'b', 'c', 'd'];

  if (condArg) {
    const raw = condArg.slice('--conditions='.length).split(',').filter(Boolean);
    const valid = raw.filter((c): c is ConditionId => c in CONDITIONS);
    if (valid.length === 0) {
      console.error(`No valid conditions in "${condArg}". Expected a,b,c,d.`);
      process.exit(1);
    }
    conditions = valid;
  }

  return { dry, conditions };
}

async function main(): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('Error: GEMINI_API_KEY is missing from environment.');
    process.exit(1);
  }

  const { dry, conditions } = parseArgs(process.argv.slice(2));
  const MEDIA = process.argv.find((a) => a.startsWith('--media='))?.slice(8) ?? 'MEDIUM';
  console.log(`media resolution: ${MEDIA}`);
  const ai = new GoogleGenAI({ apiKey });

  const clipsDir = path.resolve('clips');
  const entries = await fs.readdir(clipsDir);
  const clipFiles = entries.filter((f) => f.endsWith('.json')).sort();

  if (clipFiles.length === 0) {
    console.error('No clip JSON files found in clips/.');
    process.exit(1);
  }

  const selectedFiles = dry ? clipFiles.slice(0, 1) : clipFiles;
  const perCall: PerCallRecord[] = [];
  const allPhrasebook = [...PHRASES.map((p) => p.text), ...DISTRACTORS];

  console.log(
    `Running eval on ${selectedFiles.length} clip(s) x ${conditions.length} condition(s) [${conditions.join(', ')}]${dry ? ' (dry run)' : ''}`,
  );

  for (const file of selectedFiles) {
    const raw = await fs.readFile(path.join(clipsDir, file), 'utf8');
    const clip = JSON.parse(raw) as Clip;
    const frames = subsample(clip.frames, 24);
    const contextStr = `Online work meeting. Candidate phrasebook: ${shuffle(allPhrasebook).join(' | ')}`;
    const refNorm = normalise(clip.phrase);

    for (const condId of conditions) {
      const spec = CONDITIONS[condId];
      try {
        const res = await lipread({
          ai,
          model: spec.model,
          frames,
          fps: Math.round(((clip.fps * frames.length) / clip.frames.length) * 10) / 10,
          context: spec.useContext ? contextStr : undefined,
          mediaResolution: MEDIA,
        });

        const top1Text = res.candidates[0]?.text ?? '';
        const wer = computeWER(clip.phrase, top1Text);
        const top1Exact = normalise(top1Text) === refNorm;
        const top3Hit = res.candidates
          .slice(0, 3)
          .some((c) => normalise(c.text) === refNorm);
        const costUSD =
          (res.inputTokens / 1_000_000) * spec.inputCostPerM +
          (res.outputTokens / 1_000_000) * spec.outputCostPerM;

        perCall.push({
          phraseId: clip.phraseId,
          condition: condId,
          model: spec.model,
          context: spec.useContext,
          reference: clip.phrase,
          candidates: res.candidates,
          wer,
          top1Exact,
          top3Hit,
          latencyMs: res.latencyMs,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          costUSD,
        });

        console.log(
          `[${clip.phraseId}] cond=${condId} (${spec.model}, ctx=${spec.useContext}) WER=${wer.toFixed(2)} top1=${top1Exact} top3=${top3Hit} ${Math.round(res.latencyMs)}ms $${costUSD.toFixed(5)} -> "${top1Text}"`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        perCall.push({
          phraseId: clip.phraseId,
          condition: condId,
          model: spec.model,
          context: spec.useContext,
          reference: clip.phrase,
          candidates: [],
          wer: 1,
          top1Exact: false,
          top3Hit: false,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUSD: 0,
          error: message,
        });
        console.error(`[${clip.phraseId}] cond=${condId} ERROR: ${message}`);
      }
    }
  }

  const summary: ConditionSummary[] = conditions.map((condId) => {
    const spec = CONDITIONS[condId];
    const rows = perCall.filter((r) => r.condition === condId);
    const ok = rows.filter((r) => !r.error);
    const n = rows.length;
    const denom = ok.length || 1;

    return {
      condition: condId,
      model: spec.model,
      context: spec.useContext,
      n,
      meanWER: Number(
        (ok.reduce((s, r) => s + r.wer, 0) / denom).toFixed(4),
      ),
      top1ExactRate: Number(
        (ok.filter((r) => r.top1Exact).length / denom).toFixed(4),
      ),
      top3HitRate: Number(
        (ok.filter((r) => r.top3Hit).length / denom).toFixed(4),
      ),
      meanLatencyMs: Math.round(
        ok.reduce((s, r) => s + r.latencyMs, 0) / denom,
      ),
      totalCostUSD: Number(
        rows.reduce((s, r) => s + r.costUSD, 0).toFixed(6),
      ),
      errors: rows.length - ok.length,
    };
  });

  const totalCostUSD = perCall.reduce((s, r) => s + r.costUSD, 0);
  const report = {
    runAt: new Date().toISOString(),
    perCall,
    summary,
  };

  await fs.mkdir(path.resolve('data'), { recursive: true });
  await fs.writeFile(
    path.resolve('data', 'eval-report.json'),
    JSON.stringify(report, null, 2),
    'utf8',
  );

  console.log('\nSummary:');
  console.table(summary);
  console.log(`Total cost: $${totalCostUSD.toFixed(6)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
