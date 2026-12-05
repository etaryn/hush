# Hush: demo script (≈2 min) and submission text

Live: https://hush-phgxhbxeta-as.a.run.app · Code: https://github.com/etaryn/hush

## Before recording (2 min)
- Chrome, camera and mic allowed, **speakers on** (the voice must be audible in the recording), screen recorder capturing system audio.
- Window about 1440 px wide so the camera, cards and conversation all fit. Face lit from the front, mouth in the guide box.
- Settings → meeting topic: `product launch planning`.
- Rehearse the three exchanges below once (about $0.10).

## Script

**0:00–0:15. Who it's for** (on camera, said out loud)
> "Some people can't speak: after throat surgery, on voice rest, or with a breathing tube. Many can't type easily either. Others just can't talk right now: on a packed train holding a rail, or next to a sleeping baby. But almost everyone can still move their lips."

**Answer "why not just type?" before a judge asks** (one line, optional)
> "Typing needs your hands and your eyes. Hush needs neither, and you stay present in the call."

**0:15–0:35. How it reads you** (point at the screen)
> "Lip reading alone is almost impossible, even for AI. We measured it: zero exact first guesses out of twelve. But people lip-read in conversations, because they know what was just asked. Hush does the same."

**0:35–1:25. A live meeting, with the thought cloud.** While the colleague talks, Hush's guesses about what you might say float around your face (the **thought cloud**). When you mouth your reply, the cloud shimmers. When the lips are read, the wrong guesses dissolve, the closest one lights up, and your sentence decodes out of the noise under your face before the voice speaks. Say once, out loud before going silent: *"Those floating guesses come from the conversation. Watch my lips pick."* Click **▶ Start demo meeting**. A scripted colleague speaks in a different voice, and their lines appear on the left. After each line, hold SPACE, **silently mouth your reply**, and release. Hush reads your lips and says it aloud (right-hand bubble, and "Hush said" panel). The colleague then continues. Let 3–4 exchanges play:
1. "Hey, you just joined. Can you hear us okay?" → mouth **"Yes, I can hear you."**
2. "QA signed off on the build… when do you want to release it?" → **"Let's ship it on Friday."**
3. "Marketing still needs the final screenshots…" → **"I'll send them tonight."**
4. "Soft launch first, or go big on day one?" → **"Soft launch first."**

**1:25–1:45. Why it works, and why it's safe**
> "Gemini predicts what you're likely to say from the conversation, then reads 24 frames of your lips to choose. On recorded clips, Gemini 4 Carbon got the right reply in its top three 8 times out of 12, against 2 for Gemini 4 Hydrogen given the same context. The conversation never appears as a menu. It's silent context that narrows what Hush listens for, so you just talk."

**1:45–2:00. The close**
> "Hush. Meetings anywhere, without saying a word."

## Submission text (paste and edit)

**Name:** Hush: mouth it, Hush says it

**One line:** Lip reading the way people do it: Hush listens to the conversation to know what you might say, watches your lips to know what you did say, and speaks it for you. You can see it think in a cloud of guesses around your face.

**Who it's for:** people who have lost their voice but can still mouth words (after laryngectomy, on vocal rest, with a tracheostomy or recovering from intubation, often with limited hand use), people whose hands and eyes are busy, and anyone who must stay silent but present in a call. **Why not just type?** Typing needs hands and eyes and pulls you out of the conversation. Mouthing needs neither, runs at speaking pace, and keeps you visibly engaged.

**What it does:** In quiet or noisy places (trains, libraries, open offices, next to a sleeping child) you often can't speak in a call. Hush transcribes what the other participants say and uses Gemini 4 Hydrogen to predict your likely replies. When you silently mouth an answer, it sends 24 frames of your lower face, the conversation and those predictions to Gemini, which returns three ranked guesses. Hush speaks the best read aloud and adds it to a shareable transcript. You just talk; the predictions stay hidden context.

**How we used Gemini 4:** `gemini-4-hydrogen` does two jobs: (1) conversation-aware reply prediction (structured JSON, thinking LOW, ~3 s), and (2) multimodal lip reading over a 24-frame sequence with that context (Gemini 4 Carbon, with Hydrogen racing as a backstop, ~5–8 s), then (3) Gemini TTS speaks the read, pre-generated for predicted replies so it plays instantly. We built a recorder and evaluation harness to measure it honestly: stand-alone lip reading scored 0/12 exact; in live conversation the intended reply was in the top 2 cards 5/5 times (one speaker, small sample).

**The hardest part and what we learned:** Lip reading open sentences from video alone doesn't work. Our breakthrough was treating it like a human lip-reader does: the conversation narrows the possibilities and the lips choose among them. Keeping the predictions in the background, not as a menu, keeps the experience about talking, not picking.

**Built with:** Gemini 4 Carbon + Hydrogen, Gemini TTS (gemini-3.8-flash-tts), Node/Express, browser Web Speech (recognition + voice), Cloud Run. MIT licensed.
