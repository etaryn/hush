# Hush

**Mouth it. Hush says it.** Hush is a lip-reading voice proxy for online meetings. If you're in a library, a quiet office or a loud cafe, you can silently mouth a sentence at your webcam. Hush reads your lips with Gemini and shows its 3 best guesses. You confirm one (or type a correction), and Hush speaks it into the meeting and adds it to a captions panel you can screen-share.

## How it works

1. **Capture.** The browser keeps a fixed crop of the lower face (the on-screen guide box) at 12 fps while you hold SPACE (or the button). An optional *Auto* mode starts and ends an utterance from mouth-motion energy (frame differences inside the box).
2. **Read.** The server sends up to 24 evenly spaced JPEG frames to `gemini-4-hydrogen` (thinking level LOW) with context: the meeting topic, your last 5 confirmed lines and a phrasebook (built-in meeting phrases plus your own). It returns 3 candidates with confidence, as structured JSON.
3. **Confirm.** Press 1/2/3 or click a candidate. Esc discards it, or you can type a correction. If the top candidate has confidence ≥ 0.8, it is confirmed automatically after 1.5 s unless you intervene.
4. **Speak.** The confirmed text is spoken with your **browser's built-in voice** (Web Speech API `speechSynthesis`; you can pick the voice and rate) and added to the captions. Route the browser's audio into your meeting app with a virtual audio cable, or just share the captions window.

Privacy: frames go only to the Gemini API for reading. The live app does not store them.

## Run locally

```bash
npm install
cp .env.example .env   # add GEMINI_API_KEY
npm start              # http://localhost:8090  (live app at /, Phase 0 recorder at /recorder)
```

## Phase 0: feasibility measurement

Can Gemini read silently mouthed meeting phrases from webcam frames at all, and how much does context help?

1. Run `npm run rec`, open http://localhost:8090/recorder and record each of the 12 phrases. Hold SPACE while silently mouthing. Clips are saved to `clips/<id>.json`, which is gitignored and kept local only.
2. Run `npm run eval -- --dry` to test 1 clip, or `npm run eval` to run all clips under 4 conditions: hydrogen and neon, each with and without meeting context plus a phrasebook (the 12 phrases shuffled with 8 distractors). Use `--conditions=a,b` to run only some of them.
3. The script prints top-1 WER (lowercased, punctuation stripped), top-1 exact match, top-3 hit rate, mean latency and estimated cost, and writes them to `data/eval-report.json`.

## Deploy (Cloud Run)

`deploy/deploy-image.sh` builds the Docker image, pushes it to Artifact Registry and deploys the `hush` service to `asia-southeast1`. It reads `GEMINI_API_KEY` from the Secret Manager secret `gemini-api-key`. The container listens on `$PORT`. The deployed service runs with the recorder disabled (`ENABLE_RECORDER=0`) and a per-instance call cap (`HUSH_MAX_CALLS`).

## Limitations

- Lip reading is hard, even for people. Expect it to work well for short, common phrases, especially ones in the phrasebook, and poorly for open vocabulary. That's why you always confirm before anything is spoken.
- The crop is a fixed box, not face tracking, so keep your mouth inside the guide.
- The voice comes from the browser. Gemini TTS was probed but no TTS-capable model was available to this API key.

## License

MIT
