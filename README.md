# Hush

**Mouth it. Hush says it.** Hush is a lip-reading voice proxy for online meetings. If you're in a library, a quiet office or a loud cafe, you can silently mouth a sentence at your webcam. Hush reads your lips with Gemini, using the conversation so far as context, and speaks it into the meeting and adds it to a captions panel you can screen-share.

## Who it's for, and why not just type?

Text-to-speech from typing is 100% accurate. Hush is for the moments when typing isn't possible, comfortable or socially smooth:

| Who | Why mouthing beats typing |
|---|---|
| **People who have lost their voice but can still move their mouth**: after a laryngectomy, on vocal-cord rest, with a tracheostomy or recovering from intubation | Mouthing is their natural channel, and many also have limited hand use (IV lines, bed-bound, ALS, stroke, spinal injury) |
| **People whose hands and eyes are busy**: standing on a train holding a rail, carrying a baby, cooking, walking | No keyboard and no looking down. Just face the camera |
| **Anyone who must stay silent but present**: libraries, open offices, a sleeping child, a shared room | You keep eye contact and your lips visibly move with the voice, so you stay *in* the conversation instead of typing on the side |

Speed is the other promise: people mouth at speaking pace (about 150 words per minute) against about 40 for typing on a phone. Today the model's 8–11 s reading time uses up that advantage, and it shrinks as multimodal models get faster.

Precedent: assistive apps already read a small fixed set of mouthed phrases for voiceless ICU patients (see `docs/RESEARCH.md`). Hush's bet is that **conversation context** lets this extend beyond fixed phrase lists. Hush is a hackathon prototype, not a medical device.

## Phrase-bank mode (default in the demo)

A proof of concept with a closed vocabulary of 8 short replies, each with a different lip signature (syllable count, lip closures, rounding, teeth on lip, tongue between teeth): Yes, No, Maybe, Thank you, Perfect, I'm not sure, Let's talk later, Give me a minute. The reader gets each phrase's lip signature (`src/bank.ts`). **It is blind to the conversation and the predicted likelihoods**, so the choice comes from the lips alone. Closed sets are how working silent-speech products reach usable accuracy.

- **Start demo meeting** asks Gemini to write a fresh, random 6-line meeting, every line answerable from the bank.
- The **thought cloud** shows the bank phrases sized by how likely each one is given what was just said (the context prior).
- The lip reader must choose exactly one bank phrase. Your lips decide; the context only breaks close calls.
- After each read, press **1** (right) or **2** (wrong). The **"read right X/Y"** counter shows live accuracy on camera.

**Fast reader.** Phrase-bank reads use one Gemini 4 Hydrogen call that must answer with one of the 8 phrases (an enum in the response schema), instead of the two-model vote. They also no longer wait for the conversation predictions, which the reader never sees. On the 12 saved phrase-bank clips (`scripts/eval-bank.ts`) the fast reader chose the same phrase as the two-model vote on 12/12, with a median of 6.2 s against 8.4 s for the model call alone. In the app, release-to-voice fell from about 11 s to about 6 s. Those clips have no ground-truth labels yet, so this shows the answers are unchanged, not that they are correct. Eval mode now prompts a bank phrase to mouth, so labelled clips can measure accuracy. `HUSH_FAST_BANK=0` restores the vote.

Open vocabulary (any sentence) is one toggle away in Settings.

## The idea

On its own, lip reading is weak. Many sounds look the same on the lips (p/b/m, f/v, t/d/n), and in our Phase 0 test Gemini read isolated phrases poorly. People who lip-read well use **context**: they know what was just said, so they already have a short list of likely replies, and the lips only have to choose between them.

Hush does the same thing. It listens to the **other side** of the conversation, predicts what **you** are likely to say next (the way an LLM predicts the next turn) and uses those predictions to narrow down the lip read.

## How it works

1. **Hear them.** The browser's speech recognition (Web Speech API) transcribes what the other participants say through your speakers, or you can type or paste it. Their lines appear as left-hand bubbles. Recognition pauses while Hush is speaking, so it doesn't transcribe itself.
2. **Predict you (hidden).** Each time they finish a line, `POST /api/predict` sends the conversation to `gemini-4-hydrogen`, which returns 6 short replies you might give. These are never shown as a menu. They are silent context for the lip reader.
3. **Mouth it.** Hold SPACE (or the button) and silently mouth your reply. The browser keeps a fixed lower-face crop (the guide box) at 12 fps, and Gemini receives up to 24 frames plus the last thing they said, the earlier conversation, the predicted replies and a generic meeting phrasebook as a fallback. The prompt asks the model to use the lips to choose between the predictions, or to read freely if none fit. An optional *Auto* mode starts and ends an utterance from mouth-motion energy.
4. **Speak.** Hush speaks the best read aloud straight away in a natural **Gemini TTS** voice (`gemini-3.8-flash-tts` via `POST /api/speak`, WAV 24 kHz; the browser voice is an automatic fallback) (the "Hush said" panel) and adds it to the conversation panel as a right-hand bubble. That panel works as live captions you can screen-share or pop out.

**Demo meeting.** **▶ Start demo meeting** plays a scripted colleague in a second voice. You reply silently to each line, and the meeting moves on after Hush speaks.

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

## Measured accuracy

12 clips of one speaker silently mouthing meeting phrases, recorded with the built-in recorder (`/recorder`, local only), gemini-4-hydrogen, 24 frames per clip. Scripts: `npm run eval`, `scripts/eval-convo.ts`, `scripts/judge-meaning.ts` (an LLM judge decides whether the top guess carries the same message). It's a small sample, so read these as signals, not benchmarks.

| Condition | Top-1 exact | Top-3 exact | Same meaning (top-1) | Latency |
|---|---|---|---|---|
| Lips only | 0/12 | 0/12 | – | ~11 s |
| Lips + phrasebook | 0/12 | 3/12 | – | ~9 s |
| Lips + phrasebook, high-res frames | 2/12 | 3/12 | 3/12 | ~13 s |
| Conversation only, no video (prediction) | 0/12 | 0/12 | 1/12 | ~3 s |
| Lips + conversation predictions | 0/12 | 0/12 | 2/12 | ~8 s |
| Lips + **wrong** conversation (control) | 0/12 | 0/12 | 0/12 | ~8 s |
| **Gemini 4 Carbon**, lips + phrasebook, low-res frames (2 runs) | 3–4/12 | **8/12** | – | median 7–8 s, slow tail up to ~30 s |
| Gemini 4 Hydrogen, same setup | 2/12 | 2/12 | – | median ~8 s |

The live app reads with Carbon and races Hydrogen as a backstop: Carbon's answer is used if it arrives within 9 s, otherwise whichever finishes first (`scripts/eval-speed.ts`).

**Live conversation test (the condition Hush is built for).** In a hands-on test on the deployed app, the other person's line was entered, the speaker silently mouthed a natural reply of their own choosing, and the result was checked against what they meant: **the right reply was among the top 2 cards 5 of 5 times, and the top card 2 of 5 times.** This was one speaker and was scored by hand, so treat it as early evidence, not a benchmark. Compare that with 0 of 12 top-1 exact matches for scripted stand-alone phrases.

**What this tells us.** Reading open sentences from lips alone doesn't work: no exact first guess on stand-alone phrases. Lip reading *in a conversation* does, because the conversation narrows what you're likely to say (Gemini predicts your replies) and your lips choose among them. That is also how people lip-read. Hush is built around that loop. In the offline test, the stand-alone clips weren't natural replies to the scripted lines, so they understate conversation mode. Even so, lips plus conversation beat prediction alone (2/12 vs 1/12 by meaning), and a mismatched-conversation control scored 0/12, so the video carries real signal.

### In-conversation test (8 clips, demo meeting, speaker mouthed the scripted reply)
`scripts/eval-conv-clips.ts`. Meaning is judged by an LLM judge. One clip is 12.5 points, so treat differences between variants as noise.

| Variant | Exact top-1 | Same meaning (top-1) | Median latency |
|---|---|---|---|
| Lips-first + syllable hint | 0/8 | 3/8 | 8.5 s |
| Lips-first, no hint | 0/8 | 4/8 | 9.3 s |
| **+ vote (Carbon + Hydrogen), now the default** | 0/8 | **5/8** | 8.8 s |
| + lips-only re-rank | 1/8 | 4/8 | 15.6 s |

None of the intended replies were among the predicted replies (0/8), so these hits come from the lips, not from echoing predictions. Model confidence was poorly calibrated: correct reads were sometimes scored 0.10 and wrong ones 0.7. For that reason the confidence gate is off by default.

### Keyframes vs uniform frames (6 hi-res in-conversation clips, 30 fps / 640 px capture, voting on)
`scripts/eval-keyframes.ts` tests every option on the same saved frames.

| Frames sent | Exact top-1 | Same meaning | Median latency | Cost/read |
|---|---|---|---|---|
| 24 uniform @ LOW (default) | 1/6 | 2/6 | 10.8 s | $0.020 |
| 12 motion-selected keyframes @ HIGH | 1/6 | 2/6 | 10.5 s | $0.042 |
| 12 uniform @ HIGH | 1/6 | 3/6 | 10.5 s | $0.038 |
| 12 keyframes @ MEDIUM | 1/6 | 2/6 | 10.5 s | $0.020 |

Sharper or better-chosen frames gave no measurable gain, and latency is dominated by the model, not the frame count. The remaining errors are word-level ambiguity, where different replies look alike on the lips (e.g. "Let's ship it on Friday" was read as "Let's aim for tomorrow morning"), not image quality. The default stays at 24 low-res frames. Keyframes remain a developer option.

## Limitations

- Lip reading is hard, even for people. Expect it to work well for short, common phrases, especially ones in the phrasebook, and poorly for open vocabulary. Conversation prediction is what makes it usable. Hush speaks its best read without asking you to confirm, so the top guess is sometimes wrong (2 of 5 in the live test).
- The crop is a fixed box, not face tracking, so keep your mouth inside the guide.
- Speech adds about 3–4 s (Gemini TTS) after the lip read. The text shows on screen as soon as it's read.

## License

MIT
