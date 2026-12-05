import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { PHRASES, DISTRACTORS } from './phrases.js';
import { subsample } from './lipread.js';
import { readLips, buildHints } from './pipeline.js';
import { bankRead } from './bankread.js';
import { BANK, BANK_LIPS, snapToBank } from './bank.js';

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
  const phrasebook = [...new Set([...list(b.phrasebook, 60, 120), ...PHRASES.map((p) => p.text), ...DISTRACTORS])];
  const frames = subsample(b.frames as string[], 24);
  // Effective fps after subsampling keeps the timing information honest.
  const effFps = Math.round((fps * frames.length) / (b.frames as string[]).length * 10) / 10;
  const conversation = turns(b.conversation, 10);
  const predictions = list(b.predictions, 10, 160);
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
  const dev = (b as { dev?: { vote?: unknown; rerank?: unknown; media?: unknown; fastBank?: unknown } }).dev ?? {};
  const kf = (b as { keyframes?: { total?: unknown; durationS?: unknown } }).keyframes;
  const frameDesc = kf
    ? `${frames.length} keyframes (in time order, chosen at the moments the mouth shape changes most) from a ${Number(kf.durationS) || '?'} s high-resolution capture`
    : undefined;
  const bankMode = (b as { bank?: unknown }).bank === true;
  const bankPrior = (b as { predictionScores?: unknown }).predictionScores;
  const devMedia = typeof dev.media === 'string' && ['LOW', 'MEDIUM', 'HIGH'].includes(dev.media) ? dev.media : undefined;
  const durationS = Number((b as { durationS?: unknown }).durationS) || undefined;
  const mouthOpenings = Number((b as { mouthOpenings?: unknown }).mouthOpenings) || undefined;
  try {
    // Phrase-bank fast path: one Hydrogen call with a forced choice from the bank (same answers as the two-model vote
    // on 12/12 saved clips, median 6.2 s vs 8.4 s; scripts/eval-bank.ts). HUSH_FAST_BANK=0 or dev.fastBank=false disables it.
    const fastBank = bankMode && (typeof dev.fastBank === 'boolean' ? dev.fastBank : process.env.HUSH_FAST_BANK !== '0');
    if (fastBank) {
      const f = await bankRead({
        ai: client,
        model: BACKUP_MODEL,
        frames,
        fps: effFps,
        media: devMedia || process.env.HUSH_MEDIA_RES || 'LOW',
        hints: buildHints(durationS && durationS < 30 ? durationS : undefined, mouthOpenings && mouthOpenings < 60 ? Math.round(mouthOpenings) : undefined),
      });
      const costUSD = f.inputTokens * PRICE.in + f.outputTokens * PRICE.out;
      sessionCostUSD += costUSD;
      const candidates = [
        { text: f.choice, confidence: f.confidence, predicted: false },
        ...(f.second ? [{ text: f.second, confidence: Math.max(0, Math.min(f.confidence, 1 - f.confidence)), predicted: false }] : []),
      ];
      console.log(`lipread fast-bank model=${BACKUP_MODEL} ${f.latencyMs} ms top="${f.choice}" ${costUSD.toFixed(4)}`);
      res.json({ candidates, latencyMs: f.latencyMs, frames: frames.length, costUSD, sessionCostUSD, model: `${BACKUP_MODEL} fast-bank`, debug: { fastBank: true } });
      return;
    }
    const r = await readLips({
      ai: client,
      frames,
      fps: effFps,
      // Phrase-bank mode: the reader is blind to the conversation and the predicted likelihoods (lips only).
      context: bankMode ? '' : context,
      conversational: bankMode ? false : conversational,
      predictions: bankMode ? [] : predictions,
      media: devMedia || process.env.HUSH_MEDIA_RES || 'LOW',
      frameDesc,
      closedSet: bankMode ? BANK : undefined,
      closedSetLips: bankMode ? BANK_LIPS : undefined,
      primary: LIPREAD_MODEL,
      backup: BACKUP_MODEL,
      graceMs: CARBON_GRACE_MS,
      vote: typeof dev.vote === 'boolean' ? dev.vote : process.env.HUSH_VOTE === '1',
      rerank: typeof dev.rerank === 'boolean' ? dev.rerank : process.env.HUSH_RERANK === '1',
      durationS: durationS && durationS < 30 ? durationS : undefined,
      mouthOpenings: mouthOpenings && mouthOpenings < 60 ? Math.round(mouthOpenings) : undefined,
    });
    if (bankMode) {
      // Snap every candidate onto the bank and drop duplicates / off-list outputs.
      const seen = new Set<string>();
      r.candidates = r.candidates
        .map((c) => ({ ...c, text: snapToBank(c.text) ?? '' }))
        .filter((c) => c.text && !seen.has(c.text) && seen.add(c.text));
    }
    void bankPrior;
    sessionCostUSD += r.costUSD;
    console.log(`lipread model=${r.model} ${r.latencyMs} ms voted=${r.debug.voted} reranked=${r.debug.reranked} top="${r.candidates[0]?.text ?? ''}" ${r.costUSD.toFixed(4)}`);
    res.json({ candidates: r.candidates, latencyMs: r.latencyMs, frames: frames.length, costUSD: r.costUSD, sessionCostUSD, model: r.model, debug: r.debug });
  } catch (err: unknown) {
    console.error('lipread failed:', String((err as Error)?.message ?? err).slice(0, 300));
    res.status(502).json({ error: 'Lip-reading request failed' });
  }
});

// ---- Save an in-conversation clip with its context and intended reply (local eval only) ----
app.post('/api/evalclip', express.json({ limit: '40mb' }), async (req: Request, res: Response) => {
  if (process.env.ENABLE_RECORDER === '0') {
    res.status(404).json({ error: 'disabled' });
    return;
  }
  const body = req.body ?? {};
  if (!Array.isArray(body.frames) || typeof body.intended !== 'string') {
    res.status(400).json({ error: 'frames and intended required' });
    return;
  }
  const dir = path.resolve('clips-conv');
  await mkdir(dir, { recursive: true });
  const id = `c${Date.now()}`;
  await writeFile(path.join(dir, `${id}.json`), JSON.stringify({ id, ...body }), 'utf8');
  res.json({ ok: true, id });
});

// ---- Phrase-bank demo: a fresh, random meeting each time, answerable with bank phrases ----
app.get('/api/bank', (_req: Request, res: Response) => res.json({ bank: BANK }));
app.post('/api/demo-script', express.json({ limit: '16kb' }), async (_req: Request, res: Response) => {
  const client = guard(res);
  if (!client) return;
  const seed = Math.floor(Math.random() * 1e6);
  const prompt = [
    `Random seed ${seed}: invent a DIFFERENT short online work meeting each time (pick an unexpected team and topic).`,
    'Write 6 things a friendly colleague says to the User, in order, as one natural conversation. Each line must be naturally answerable with exactly one of these phrases:',
    BANK.map((x) => `"${x}"`).join(' | '),
    'Vary which phrase fits each line (use at least 5 different ones; include a yes/no question, something uncertain, a thank-you moment, a request to wait, something to postpone, an idea to praise). Lines under 20 words. Return the meeting topic and the 6 lines.',
  ].join('\n');
  try {
    const r = await client.models.generateContent({
      model: BACKUP_MODEL,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: { type: 'object', properties: { topic: { type: 'string' }, lines: { type: 'array', items: { type: 'string' } } }, required: ['topic', 'lines'] },
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        temperature: 1.2,
      },
    });
    const parsed = JSON.parse(r.text ?? '{}') as { topic?: unknown; lines?: unknown };
    const lines = list(parsed.lines, 6, 200);
    if (lines.length < 3) throw new Error('too few lines');
    res.json({ topic: str(parsed.topic, 120), lines });
  } catch (err) {
    console.error('demo-script failed:', String((err as Error)?.message ?? err).slice(0, 200));
    res.status(502).json({ error: 'demo script failed' });
  }
});

// ---- Predict the user's likely next replies from the conversation ----
const PREDICT_SCHEMA = {
  type: 'object',
  properties: { predictions: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, p: { type: 'number' } }, required: ['text', 'p'] } } },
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
  const bankMode = (b as { bank?: unknown }).bank === true;
  const prompt = bankMode
    ? [
        'A person in an online meeting cannot speak aloud and will silently mouth ONE phrase from this bank:',
        BANK.map((x) => `"${x}"`).join(' | '),
        topic ? `Meeting topic: ${topic}.` : '',
        `Conversation so far (oldest first): ${fmtTurns(conversation)}`,
        'For EVERY bank phrase, give the probability p (0-1) that it is the reply they choose next. Copy each phrase verbatim. Sort most likely first.',
      ].filter(Boolean).join('\n')
    : [
    'You help a person in an online work meeting who cannot speak aloud (they are in a quiet place) and will silently mouth their reply.',
    topic ? `Meeting topic: ${topic}.` : '',
    `Conversation so far (oldest first): ${fmtTurns(conversation)}`,
    'Predict the 10 most likely things the User will say next, each with a probability p (0-1), in their own voice: short (2-10 words), natural spoken English, diverse in intent (agree, disagree, ask, answer with a plausible specific, defer, acknowledge). Most likely first. No quotes, no speaker labels.',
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
    const parsed = JSON.parse(r.text ?? '{}') as { predictions?: { text?: unknown; p?: unknown }[] };
    const seen = new Set<string>();
    const scored = (Array.isArray(parsed.predictions) ? parsed.predictions : [])
      .map((x) => ({ text: str(x?.text, 160), p: Math.max(0, Math.min(1, Number(x?.p) || 0)) }))
      .filter((x) => x.text && !seen.has(x.text.toLowerCase()) && seen.add(x.text.toLowerCase()))
      .slice(0, 10);
    const predictions = scored.map((x) => x.text);
    const predictionScores = scored.map((x) => x.p);
    console.log(`predict ${conversation.length} turns -> ${predictions.length} in ${latencyMs} ms ${costUSD.toFixed(4)}`);
    res.json({ predictions, predictionScores, latencyMs, costUSD, sessionCostUSD });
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
