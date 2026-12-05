# Ways to improve lip-reading accuracy

Hush speaks the **top read without confirmation**, so the number that matters is **top-1 accuracy**. Baselines so far: Hydrogen stand-alone 0–2/12 top-1. Carbon stand-alone 3–4/12 top-1 and 8/12 top-3. Live conversation (Hydrogen, older build): 2/5 top-1, 5/5 top-2.

Ordered by expected gain for the effort. ✅ = done.

## Already done
1. ✅ **Conversation context.** The other side's last line plus earlier turns go into the prompt (the core hypothesis).
2. ✅ **Predicted replies as a candidate set.** "Pick among these if the lips fit, or read freely."
3. ✅ **Gemini 4 Carbon as primary reader.** Offline top-3 went from 2/12 to 8/12, with Hydrogen racing as a backstop for slow tails.
4. ✅ **Lip cues in the prompt.** Syllable count, p/b/m closures, o/w rounding, f/v teeth. Matching predictions are returned verbatim.

## Next (cheap, high impact)
5. **Two-stage re-rank (top-2 → top-1).** The right reply is usually in the top 2, but the order is wrong. A second pass gives the model the top-3 texts and asks which one each frame sequence matches best, syllable by syllable. That costs one extra call, and it could run on Hydrogen with lips plus the 3 texts only.
6. **Better prediction set.** Ask the predictor for more replies (10–12) and more diverse ones (yes/no/defer/question forms), plus the user's own past replies. Hit rate depends on the true reply being in the set.
7. **Personal phrasebook from history.** Every confirmed line is a free label. Keep the user's last ~50 lines as a personal phrasebook, because people reuse phrasing.
8. **Length prior from the capture.** The utterance duration and the number of mouth-opening peaks (from frame-diff energy) give an estimated syllable count, so the prompt can say "about N syllables". Cheap, and it rules out many wrong candidates.
9. **Tighter mouth crop / face tracking.** The fixed box wastes pixels on chin and nose, and the mouth drifts. A face-landmark crop (e.g. MediaPipe FaceMesh in-browser) centred on the lips at higher resolution would put more signal per token.

## Medium effort
10. **Self-consistency.** Run 2–3 reads in parallel (Carbon plus Hydrogen, or two Carbon temperatures) and vote, weighted by confidence. The race already pays for one of these.
11. **Frame selection.** Send only frames where the mouth moves (by energy), instead of a uniform subsample, and include one neutral "closed mouth" reference frame.
12. **Speaker calibration.** A 1-minute enrolment reading 10 known phrases. Use those clips as few-shot examples in the prompt ("this person's lips saying X look like this").
13. **Conversation-aware confidence gate.** If top-1 confidence is low *and* it isn't a predicted reply, flash "say again?" instead of speaking a likely-wrong line. That costs a little fluency but avoids wrong speech.

## Measure before claiming
- Record ~10 **in-conversation** clips with known replies (use the demo meeting with the scripted replies), save frames plus context, and re-run `scripts/eval-speed.ts`-style sweeps for each idea above. Report top-1 by meaning (LLM judge) and exact.
