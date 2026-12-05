import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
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
const LIPREAD_MODEL = process.env.HUSH_MODEL || 'gemini-4-carbon';
const BACKUP_MODEL = process.env.HUSH_BACKUP_MODEL || 'gemini-4-hydrogen';
const CARBON_GRACE_MS = Number(process.env.HUSH_GRACE_MS) || 9000;
const PRICE = { in: 1.5 / 1e6, out: 7.5 / 1e6 }; // gemini-4-hydrogen USD per token
let ai: GoogleGenAI | null = null;
let sessionCostUSD = 0;
let calls = 0;
const MAX_CALLS = Number(process.env.HUSH_MAX_CALLS) || 1000; // per-instance spend guard

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max).replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(-n) : []);
interface Turn { who: 'them' | 'me'; text: string }
const turns = (v: unknown, n: number): Turn[] =>
  Array.isArray(v)
    ? v
        .map((t) => ({ who: (t as Turn)?.who === 'me' ? 'me' : 'them', text: str((t as Turn)?.text, 300) }) as Turn)
        .filter((t) => t.text)
        .slice(-n)
    : [];
const fmtTurns = (ts: Turn[]) => ts.map((t) => `${t.who === 'me' ? 'User' : 'Them'}: "${t.text}"`).join(' ');
function guard(res: Response): GoogleGenAI | null {
  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({ error: 'GEMINI_API_KEY not configured' });
    return null;
  }
  if (++calls > MAX_CALLS) {
    res.status(429).json({ error: 'Demo call limit reached on this server' });
    return null;
  }
  ai ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return ai;
}

app.get('/healthz', (_req: Request, res: Response) => {
  res.json({ ok: true, model: LIPREAD_MODEL, hasKey: Boolean(process.env.GEMINI_API_KEY) });
});

app.post('/api/lipread', express.json({ limit: '12mb' }), async (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { frames?: unknown; fps?: unknown; topic?: unknown; history?: unknown; phrasebook?: unknown; conversation?: unknown; predictions?: unknown };
  if (!Array.isArray(b.frames) || b.frames.length < 4 || b.frames.length > 240 || !b.frames.every((f) => typeof f === 'string' && f.length < 400_000)) {
    res.status(400).json({ error: 'Need 4-240 base64 JPEG frames' });
    return;
  }
  const client = guard(res);
  if (!client) return;
  const fps = typeof b.fps === 'number' && b.fps > 0 && b.fps <= 60 ? b.fps : 12;
  const topic = str(b.topic, 200);
  const history = list(b.history, 5, 200);
  const phrasebook = [...new Set([...list(b.phrasebook, 40, 120), ...PHRASES.map((p) => p.text), ...DISTRACTORS])];
  const frames = subsample(b.frames as string[], 24);
  // Effective fps after subsampling keeps the timing information honest.
  const effFps = Math.round((fps * frames.length) / (b.frames as string[]).length * 10) / 10;
  const conversation = turns(b.conversation, 10);
  const predictions = list(b.predictions, 8, 160);
  const lastThem = [...conversation].reverse().find((t) => t.who === 'them');
  const conversational = Boolean(lastThem || predictions.length);
  const context = conversational
    ? [
        'Setting: online work meeting' + (topic ? ` about: ${topic}` : '') + '.',
        lastThem ? `The other person just said: "${lastThem.text}".` : '',
        conversation.length > 1 ? `Earlier conversation: ${fmtTurns(conversation.slice(0, -1))}.` : '',
        predictions.length ? `Likely replies (predicted from the conversation, may be wrong): ${predictions.map((p) => `"${p}"`).join(' | ')}.` : '',
        `Generic meeting phrasebook (secondary): ${phrasebook.join(' | ')}.`,
      ].filter(Boolean).join('\n')
    : [
        'Online work meeting' + (topic ? ` about: ${topic}` : ''),
        history.length ? `Lines the speaker said most recently: ${history.map((h) => `"${h}"`).join(' ')}` : '',
        `Candidate phrasebook: ${phrasebook.join(' | ')}`,
      ].filter(Boolean).join('. ');
  try {
    // Race: Gemini 4 Carbon is the most accurate reader (offline: 8/12 top-3 vs Hydrogen 2/12) but has a slow tail,
    // so Hydrogen runs in parallel as a backstop. Carbon wins if it answers within CARBON_GRACE_MS; after that,
    // whichever model answers first is used.
    const media = process.env.HUSH_MEDIA_RES || 'LOW';
    const t0 = Date.now();
    const primary = lipread({ ai: client, conversational, model: LIPREAD_MODEL, frames, fps: effFps, context, mediaResolution: media }).then((r) => ({ r, model: LIPREAD_MODEL }));
    const backup = lipread({ ai: client, conversational, model: BACKUP_MODEL, frames, fps: effFps, context, mediaResolution: media }).then((r) => ({ r, model: BACKUP_MODEL }));
    primary.catch(() => {});
    backup.catch(() => {});
    const grace = new Promise<null>((resolve) => setTimeout(() => resolve(null), CARBON_GRACE_MS));
    let winner = await Promise.race([primary, grace]).catch(() => null);
    if (!winner) winner = await Promise.any([primary, backup]);
    const r = winner.r;
    const usedModel = winner.model;
    console.log(`lipread winner=${usedModel} after ${Date.now() - t0} ms`);
    const costUSD = r.inputTokens * PRICE.in + r.outputTokens * PRICE.out;
    sessionCostUSD += costUSD;
    console.log(`lipread ${frames.length} frames in=${r.inputTokens} out=${r.outputTokens} ${Math.round(r.latencyMs)} ms ${costUSD.toFixed(4)} (session ${sessionCostUSD.toFixed(3)})`);
    const candidates = r.candidates
      .filter((c) => c && typeof c.text === 'string' && c.text.trim())
      .slice(0, 3)
      .map((c) => ({ text: c.text.trim(), confidence: Math.max(0, Math.min(1, Number(c.confidence) || 0)) }));
    res.json({ candidates, latencyMs: Date.now() - t0, frames: frames.length, costUSD, sessionCostUSD, model: usedModel });
  } catch (err: unknown) {
    console.error('lipread failed:', String((err as Error)?.message ?? err).slice(0, 300));
    res.status(502).json({ error: 'Lip-reading request failed' });
  }
});

// ---- Predict the user's likely next replies from the conversation ----
const PREDICT_SCHEMA = {
  type: 'object',
  properties: { predictions: { type: 'array', items: { type: 'string' } } },
  required: ['predictions'],
};

app.post('/api/predict', express.json({ limit: '64kb' }), async (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { conversation?: unknown; topic?: unknown };
  const conversation = turns(b.conversation, 10);
  if (!conversation.length) {
    res.status(400).json({ error: 'conversation is empty' });
    return;
  }
  const client = guard(res);
  if (!client) return;
  const topic = str(b.topic, 200);
  const prompt = [
    'You help a person in an online work meeting who cannot speak aloud (they are in a quiet place) and will silently mouth their reply.',
    topic ? `Meeting topic: ${topic}.` : '',
    `Conversation so far (oldest first): ${fmtTurns(conversation)}`,
    'Predict the 6 most likely things the User will say next, in their own voice: short (2-10 words), natural spoken English, diverse in intent (agree, disagree, ask, answer with a plausible specific, defer, acknowledge). Most likely first. No quotes, no speaker labels.',
  ].filter(Boolean).join('\n');
  const t0 = performance.now();
  try {
    const r = await client.models.generateContent({
      model: LIPREAD_MODEL,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: { responseMimeType: 'application/json', responseJsonSchema: PREDICT_SCHEMA, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
    });
    const latencyMs = Math.round(performance.now() - t0);
    const u = r.usageMetadata;
    const costUSD = (u?.promptTokenCount ?? 0) * PRICE.in + ((u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0)) * PRICE.out;
    sessionCostUSD += costUSD;
    const parsed = JSON.parse(r.text ?? '{}') as { predictions?: unknown };
    const predictions = [...new Set(list(parsed.predictions, 6, 160))];
    console.log(`predict ${conversation.length} turns -> ${predictions.length} in ${latencyMs} ms ${costUSD.toFixed(4)}`);
    res.json({ predictions, latencyMs, costUSD, sessionCostUSD });
  } catch (err: unknown) {
    console.error('predict failed:', String((err as Error)?.message ?? err).slice(0, 300));
    res.status(502).json({ error: 'Prediction request failed' });
  }
});

// Gemini text-to-speech: speaks what Hush read from your lips (and the demo colleague) in a natural voice.
// Returns audio/wav (verified: RIFF, 24 kHz mono 16-bit). The client falls back to the browser voice on any error.
const TTS_MODEL = process.env.HUSH_TTS_MODEL || 'gemini-3.8-flash-tts';
const TTS_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Aoede', 'Fenrir', 'Zephyr', 'Leda', 'Orus']);
app.post('/api/speak', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
  const b = (req.body ?? {}) as { text?: unknown; voice?: unknown };
  const text = typeof b.text === 'string' ? b.text.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 300) : '';
  const voice = typeof b.voice === 'string' && TTS_VOICES.has(b.voice) ? b.voice : 'Kore';
  if (!text) {
    res.status(400).json({ error: 'text required' });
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
  const t0 = Date.now();
  try {
    // Direct v1beta REST call (verified by probe): the SDK's default API version rejects speechConfig.
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`TTS HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[] };
    const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (!part?.inlineData?.data) throw new Error('no audio returned');
    const audio = Buffer.from(part.inlineData.data, 'base64');
    res.set('Content-Type', part.inlineData.mimeType || 'audio/wav');
    res.set('X-Hush-Tts-Ms', String(Date.now() - t0));
    res.send(audio);
  } catch (err) {
    console.error('[speak] failed:', (err as Error)?.message);
    res.status(502).json({ error: 'TTS failed' });
  }
});

app.listen(port, () => {
  console.log(`Hush listening at http://localhost:${port}`);
});
