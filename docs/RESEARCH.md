# Hush: lip-reading / VSR research scan (2026-12-05)

Surface scan done in about 30 minutes, using web search and arXiv abstracts. Most numbers come from abstracts or READMEs, not full tables. Anything marked **[unverified]** could not be checked against the primary source.

## TL;DR
- **Even the best systems get about 1 word in 5 wrong.** Trained VSR models score about 19–27% WER on LRS3, a TED-talk benchmark [1][2][3][4]. Hush gets 0–4/12 top-1 with zero training, which is expected rather than broken.
- **Most of the gain from adding an LLM comes from language modelling, not better vision** [5][6]. Hush's lever is the same: context, constrained candidates and rescoring.
- **Closed vocabulary is how real products work.** SRAVI recognises about 40 fixed ICU phrases [8]. AlterEgo reached a median 92% on vocabularies of about 20 words [10]. LipLearner reached F1 0.89 on 25 commands from one example each [11].
- **Nobody has published a clean zero-shot lip-reading test of GPT-4o or Gemini** that I could find. HumanVBench says most MLLMs are near chance on lip-sync and speech-content tasks, with Gemini the exception [12] **[unverified: summary from search snippet; PDF too large to fetch]**.
- **Hush is probably sending images at the default resolution.** On Gemini 3/4 that costs 1,120 tokens per image, so 24 frames is about 27k tokens [13]. Fewer, sharper keyframes plus a closed phrase set is the cheapest experiment.

## Field snapshot

| Approach | Data | Reported result | Relevance to Hush |
|---|---|---|---|
| LipNet (2016): end-to-end CNN-RNN-CTC [7] | GRID, a tiny fixed grammar | 95.2% word accuracy (overlapped speakers), 88.6% on unseen speakers | Shows that constrained grammars are easy |
| AV-HuBERT (ICLR 2022): self-supervised AV pretraining [3] | LRS3 433 h + VoxCeleb2 | 26.9% WER (28.6% without self-training) | Backbone for most LLM-based VSR |
| Ma et al., *VSR for Multiple Languages* (NMI 2022) and Auto-AVSR [14][2] | Public data / 3,448 h of auto-labels | Auto-AVSR VSR 20.3% WER on LRS3 per its README (19.1% cited by a third party) | Open weights, but needs a GPU host |
| VSP-LLM (2024): AV-HuBERT features into an LLM [4] | LRS3 | About 25–27% WER, depending on setup | "Context-aware" via the LLM |
| VALLR (ICCV 2025): visual-to-phonemes (CTC), then LLM to text [1] | LRS3, with 99.4% less labelled video | 18.7% WER | Same two-stage idea as viseme → LLM |
| "From Hype to Insight" (2025) [5] | LRS2+LRS3 | 24.7% WER on LRS3, 47.0% on WildVSR | LLM gains are mostly lexical |
| Liu et al. 2025 [6] | — | Scaling law plus gains from context-aware decoding and iterative polishing (no numbers in abstract) | Directly supports Hush's context and multi-pass approach |
| SRAVI / Liopa (ICU app) [8][9] | About 40 fixed phrases | Peer-reviewed: 75% rank-1, 86% top-3. A separate NHS HRA summary reports 21.8–34.6% **[conflicting]** | Phrase-set design, top-3 UI |
| AlterEgo (MIT 2018), EMG [10] | About 20-word tasks, 10 users | Median 92% word accuracy | Silent speech needs a small vocabulary |
| LipLearner (CHI 2023) [11] | Few-shot, on device | F1 0.8947 on 25 commands, 1 shot | Best template for per-user enrolment |
| Human lip-readers [15][16] | — | Often quoted as about 30% of speech **[contested]**. About a third of English words look like at least one other word | Homophenes put a ceiling on any visual-only system |

## Deep dives

**1. LLMs as the language-model half (VALLR, Hype-to-Insight, Liu et al.)** [1][5][6]
- **How it works.** A visual front end produces something ambiguous: phonemes, features or an N-best list. The LLM then resolves it using lexical priors and context.
- **Reported gains.** VALLR reaches the best WER with very little labelled video. Hype-to-Insight finds the LLM helps lexically, not semantically.
- **Applying it to Hush.** Gemini already plays both roles, so the gain left is in giving it a better hypothesis space. The plan is two-pass: (a) ask the model for an articulatory description (mouth open/closed, rounding, bilabial closures, syllable count), then (b) a text-only call matches that description against context and candidates. **Hours.**

**2. Closed-set or phrasebook recognition (SRAVI, AlterEgo, LipLearner)** [8][10][11]
- **How it works.** Every deployed silent-speech system shrinks the output space: about 40 phrases for SRAVI, about 20 words per AlterEgo task, 25 commands for LipLearner.
- **Reported gains.** With a closed set, rank-1 accuracy goes from near zero to 75–90%.
- **Applying it to Hush.** Make the main mode "choose from N phrases": the LLM-predicted replies plus a fixed meeting phrasebook ("yes", "no", "can you repeat that", "I agree", "give me a second"). Have the model return an index, and only fall back to open vocabulary when confidence is low. **Under 1 hour.**

**3. Per-user few-shot enrolment (LipLearner)** [11]
- **How it works.** LipLearner learns contrastive embeddings and registers each command from one example. It reports F1 of about 0.89 at one shot; a secondary press report gives about 99% at 5 shots **[unverified]**.
- **Applying it to Hush.** You cannot train in hours, but you can do in-context enrolment. Record 1–2 clips of the user mouthing each phrasebook entry. Then either put labelled reference frames in the prompt ("this is how *I* say 'yes'"), or run nearest-neighbour matching on MediaPipe lip-landmark trajectories in the browser using DTW. SRAVI's DTW baseline scored 48% rank-1 [9], so it is weak on its own but a useful tie-breaker. **Prompt version: about 1 hour. Landmark DTW: half a day.**

**4. Feeding Gemini lips better** [13][17]
- **How it works.** Gemini 3/4 spends 1,120 tokens per image at default resolution and 70 per video frame at default. `ultra_high` (2,240) can be set per image part [13]. Video input is sampled at 1 fps by default [13].
- **Applying it to Hush.**
  - Keep sending images, not video. Video sampling at 1 fps would discard almost all the lip motion.
  - Try 8–12 keyframes, chosen by mouth-openness change, at `high`, against 24 at default. Measure both latency and accuracy.
  - Add MediaPipe blendshape traces as text, e.g. a `jawOpen` / mouth-pucker time series [17]. The 52 blendshapes are documented; exact names are **[unverified]**.
- **Effort.** Hours.

**5. Context-conditioned decoding and rescoring** [6][18]
- **How it works.** Context-aware LLM decoding of VSR output is reported to help most with homophenes [6]. Read My Lips (2026) combines a lip reader, an LM for context and an AV generator; its abstract gives no numbers [18].
- **Applying it to Hush.** Hush already passes context. The missing piece is self-consistency: sample k=3–5 calls (or one call with temperature) and rank candidates by vote, with "matches the context prior" as a tie-breaker. This also gives an honest confidence signal. **Under 1 hour.** It adds cost and latency.

## Experiments for Hush (ranked by expected gain × feasibility)

| # | Experiment | Expected gain | < 1 h? |
|---|---|---|---|
| 1 | **Closed-set mode.** Model picks an index from about 10–20 options (predicted replies plus a fixed phrasebook) and abstains below a threshold | Large (literature: 75–90% closed-set) | Yes |
| 2 | **In-context user enrolment.** 1 labelled reference clip per phrase in the prompt | Medium–large for that one user | Yes (prompt only) |
| 3 | **Frame budget and resolution sweep.** 24 frames at default vs 10 keyframes at `high`/`ultra_high`, on the existing 12-clip set | Small–medium, and may cut latency | Yes |
| 4 | **Self-consistency voting.** k=3 calls, vote, calibrated confidence | Small–medium | Yes |
| 5 | **Two-pass articulatory description → text-only match** | Uncertain | About 1–2 h |
| 6 | **MediaPipe lip-landmark DTW as a tie-breaker** | Small–medium (DTW alone: 48% rank-1 in SRAVI) | < 1 day |
| 7 | **Hosted Auto-AVSR / VSP-LLM N-best → Gemini rescoring** | Medium for open vocabulary, but heavy setup | Days |

Use the same 12 clips and report top-1 and top-3 for each change. With n=12, one clip is 8 points, so treat differences under about 2 clips as noise.

## Risks and honest demo claims

**Risks**
- With n=12 from a single speaker, any reported number is anecdotal.
- Homophenes are a hard limit: "bat/pat/mat" look the same [15][16]. Context can choose the wrong one confidently.
- Latency and cost rise with frames × resolution × k samples.
- Speaking an incorrect reply aloud is worse than staying silent. Keep the confirm/abstain step.

**Claims we can make**
- Hush reads lips with a general multimodal LLM and no lip-reading training.
- It works best on short, expected replies, chosen from a list of likely replies that the conversation generates on the fly.
- Even trained research systems get about 20% of words wrong on open speech [1][2]. That is why Hush uses conversation context and shows 3 options instead of guessing.

**Claims to avoid**
- "Reads any sentence"
- Accuracy percentages beyond "X of 12 in our tests"
- Comparisons with human lip-readers. The "30%" figure is contested [15].

## Sources
1. VALLR, arXiv 2503.21408: https://arxiv.org/abs/2503.21408v1
2. Auto-AVSR, arXiv 2303.14307 + README: https://arxiv.org/html/2303.14307v3 ; https://github.com/mpc001/auto_avsr ; 19.1% cited in https://arxiv.org/pdf/2609.10394
3. AV-HuBERT, arXiv 2201.02184: https://ar5iv.labs.arxiv.org/html/2201.02184
4. VSP-LLM, arXiv 2402.15151: https://arxiv.org/pdf/2402.15151 ; code https://github.com/sally-sh/vsp-llm
5. From Hype to Insight, arXiv 2509.14880: https://arxiv.org/abs/2509.14880
6. Liu et al., LLMs in VSR, arXiv 2506.02012: https://arxiv.org/abs/2506.02012
7. LipNet, arXiv 1611.01599: https://arxiv.org/abs/1611.01599v2
8. SRAVI App Store listing: https://apps.apple.com/gb/app/sravi/id1518790556 ; NHS HRA summary: https://www.hra.nhs.uk/planning-and-improving-research/application-summaries/research-summaries/speech-recognition-application-for-the-voice-impaired-sravi-v10/
9. SRAVI feasibility study, Critical Care 2023: https://pmc.ncbi.nlm.nih.gov/articles/PMC10332046
10. AlterEgo, IUI 2018: https://www.media.mit.edu/publications/alterego-IUI/ ; https://news.mit.edu/2018/computer-system-transcribes-words-users-speak-silently-0404
11. LipLearner, CHI 2023, arXiv 2302.05907: https://arxiv.org/abs/2302.05907
12. HumanVBench, arXiv 2412.17574: https://arxiv.org/pdf/2412.17574
13. Gemini media resolution and video docs: https://aistudio.google.com/docs/media-resolution.md.txt ; https://ai.google.dev/gemini-api/docs/generate-content/video-understanding
14. Ma, Petridis, Pantic, VSR for Multiple Languages, arXiv 2202.13084: https://arxiv.org/abs/2202.13084
15. Lip reading / homophenes overview: https://en.wikipedia.org/wiki/Lip_reading ; https://graphsearch.epfl.ch/en/concept/315084
16. KU study on visual look-alike words (2026): https://news.ku.edu/news/article/study-reveals-what-people-really-see-when-they-read-lips
17. MediaPipe Face Landmarker (Web): https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker/web_js
18. Read My Lips, arXiv 2611.33117: https://arxiv.org/abs/2611.33117v1
