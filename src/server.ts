import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { PHRASES, DISTRACTORS } from './phrases.js';
import { lipread, subsample } from './lipread.js';

const app = express();
const port = Number(process.env.PORT) || 8090;
const publicDir = path.resolve('public');
const clipsDir = path.resolve('clips');
const validPhraseIds = new Set(PHRASES.map((p) => p.id));

// Live app at /, Phase 0 recorder at /recorder.
app.get('/', (_req: Request, res: Response) => res.sendFile(path.join(publicDir, 'live.html')));
app.get('/recorder', (_req: Request, res: Response) => res.sendFile(path.join(publicDir, 'index.html')));
app.use(express.static(publicDir, { index: false }));

app.get('/api/phrases', (_req: Request, res: Response) => {
  res.json(PHRASES);
});

app.get('/api/clips', async (_req: Request, res: Response) => {
  try {
    const entries = await readdir(clipsDir);
    const ids = entries
      .filter((name) => /^p\d{2}\.json$/.test(name))
      .map((name) => name.slice(0, -5))
      .sort();
    res.json(ids);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      res.json([]);
      return;
    }
    res.status(500).json({ error: 'Failed to list clips' });
  }
});

interface ClipBody {
  phraseId?: unknown;
  phrase?: unknown;
  fps?: unknown;
  frames?: unknown;
  width?: unknown;
  height?: unknown;
}

app.post('/api/clips', express.json({ limit: '50mb' }), async (req: Request, res: Response) => {
  if (process.env.ENABLE_RECORDER === '0') {
    res.status(404).json({ error: 'Recorder disabled' });
    return;
  }
  const body = (req.body ?? {}) as ClipBody;
  const { phraseId, phrase, fps, frames, width, height } = body;

  if (typeof phraseId !== 'string' || !/^p\d{2}$/.test(phraseId) || !validPhraseIds.has(phraseId)) {
    res.status(400).json({ error: 'Invalid phraseId' });
    return;
  }

  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    res.status(400).json({ error: 'Invalid fps' });
    return;
  }

  if (
    !Array.isArray(frames) ||
    frames.length === 0 ||
    frames.length > 600 ||
    !frames.every((f): f is string => typeof f === 'string')
  ) {
    res.status(400).json({ error: 'Invalid frames' });
    return;
  }

  const clipPayload: Record<string, unknown> = {
    phraseId,
    phrase: typeof phrase === 'string' ? phrase : PHRASES.find((p) => p.id === phraseId)?.text ?? '',
    fps,
    ...(typeof width === 'number' && Number.isFinite(width) ? { width } : {}),
    ...(typeof height === 'number' && Number.isFinite(height) ? { height } : {}),
    savedAt: new Date().toISOString(),
    frames,
  };

  try {
    await mkdir(clipsDir, { recursive: true });
    await writeFile(path.join(clipsDir, `${phraseId}.json`), JSON.stringify(clipPayload), 'utf8');
    console.log(`Saved ${phraseId} (${frames.length} frames)`);
    res.json({ ok: true, frames: frames.length });
  } catch {
    res.status(500).json({ error: 'Failed to save clip' });
  }
});

// ---- Live MVP: lip-read an utterance ----
const LIPREAD_MODEL = process.env.HUSH_MODEL || 'gemini-4-hydrogen';
const PRICE = { in: 1.5 / 1e6, out: 7.5 / 1e6 }; // gemini-4-hydrogen USD per token
let ai: GoogleGenAI | null = null;
let sessionCostUSD = 0;
let calls = 0;
const MAX_CALLS = Number(process.env.HUSH_MAX_CALLS) || 1000; // per-instance spend guard

app.get('/healthz', (_req: Request, res: Response) => {
  res.json({ ok: true, model: LIPREAD_MODEL, hasKey: Boolean(process.env.GEMINI_API_KEY) });
});

app.post('/api/lipread', express.json({ limit: '12mb' }), async (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { frames?: unknown; fps?: unknown; topic?: unknown; history?: unknown; phrasebook?: unknown };
  if (!Array.isArray(b.frames) || b.frames.length < 4 || b.frames.length > 240 || !b.frames.every((f) => typeof f === 'string' && f.length < 400_000)) {
    res.status(400).json({ error: 'Need 4-240 base64 JPEG frames' });
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({ error: 'GEMINI_API_KEY not configured' });
    return;
  }
  if (++calls > MAX_CALLS) {
    res.status(429).json({ error: 'Demo call limit reached on this server' });
    return;
  }
  ai ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const fps = typeof b.fps === 'number' && b.fps > 0 && b.fps <= 60 ? b.fps : 12;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max).replace(/\s+/g, ' ').trim() : '');
  const list = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(-n) : []);
  const topic = str(b.topic, 200);
  const history = list(b.history, 5, 200);
  const phrasebook = [...new Set([...list(b.phrasebook, 40, 120), ...PHRASES.map((p) => p.text), ...DISTRACTORS])];
  const frames = subsample(b.frames as string[], 24);
  // Effective fps after subsampling keeps the timing information honest.
  const effFps = Math.round((fps * frames.length) / (b.frames as string[]).length * 10) / 10;
  const context = [
    'Online work meeting' + (topic ? ` about: ${topic}` : ''),
    history.length ? `Lines the speaker said most recently: ${history.map((h) => `"${h}"`).join(' ')}` : '',
    `Candidate phrasebook: ${phrasebook.join(' | ')}`,
  ].filter(Boolean).join('. ');
  try {
    const r = await lipread({ ai, model: LIPREAD_MODEL, frames, fps: effFps, context, mediaResolution: process.env.HUSH_MEDIA_RES || 'MEDIUM' });
    const costUSD = r.inputTokens * PRICE.in + r.outputTokens * PRICE.out;
    sessionCostUSD += costUSD;
    console.log(`lipread ${frames.length} frames in=${r.inputTokens} out=${r.outputTokens} ${Math.round(r.latencyMs)} ms ${costUSD.toFixed(4)} (session ${sessionCostUSD.toFixed(3)})`);
    const candidates = r.candidates
      .filter((c) => c && typeof c.text === 'string' && c.text.trim())
      .slice(0, 3)
      .map((c) => ({ text: c.text.trim(), confidence: Math.max(0, Math.min(1, Number(c.confidence) || 0)) }));
    res.json({ candidates, latencyMs: Math.round(r.latencyMs), frames: frames.length, costUSD, sessionCostUSD, model: LIPREAD_MODEL });
  } catch (err: unknown) {
    console.error('lipread failed:', String((err as Error)?.message ?? err).slice(0, 300));
    res.status(502).json({ error: 'Lip-reading request failed' });
  }
});

app.listen(port, () => {
  console.log(`Hush listening at http://localhost:${port}`);
});
