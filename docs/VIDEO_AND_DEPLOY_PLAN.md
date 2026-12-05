# Hush: deployment plan and video plan

## Deployment (done; this is how to repeat it)

| Item | Value |
|---|---|
| Live app | https://hush-phgxhbxeta-as.a.run.app |
| Repo (MIT) | https://github.com/etaryn/hush |
| Platform | Cloud Run, project `justbuildlah26sin-6606`, region `asia-southeast1`, service `hush` |
| Deploy | `bash deploy/deploy-image.sh` from the repo root (builds the image and deploys) |
| Secret | `GEMINI_API_KEY` from Secret Manager `gemini-api-key`, never in the repo |
| Env | `HUSH_MODEL=gemini-4-carbon`, `HUSH_BACKUP_MODEL=gemini-4-hydrogen`, `HUSH_MEDIA_RES=LOW`, `ENABLE_RECORDER=0`, `HUSH_MAX_CALLS=1000` |
| Models | Gemini 4 Carbon (lip reader), Gemini 4 Hydrogen (backstop reader, reply likelihoods, random meetings), `gemini-3.8-flash-tts` (voices) |
| Checks after deploy | `GET /api/bank` returns the 8 phrases; `POST /api/demo-script` returns a fresh meeting; one live read from the browser |
| Rollback | Cloud Run console → service `hush` → Revisions → route 100% to the previous revision |
| Privacy | Frames go only to Gemini and are not stored (`ENABLE_RECORDER=0` disables clip saving in production) |

## Video plan (≤ 3:00, 1920×1080)

Built by `video/build.ts`: Gemini TTS narration over designed slides in Hush's style, with the presenter's live lip-reading clips spliced in. Re-runnable: drop clips into `video/clips/` and rebuild.

| # | Scene | What it says |
|---|---|---|
| 1 | Title | Hush: mouth it, Hush says it |
| 2 | Who it's for | Lost voice but can move lips (laryngectomy, vocal rest, tracheostomy or intubation, often with limited hand use), busy hands and eyes, silent but present. Why not type: typing needs hands and eyes |
| 3 | The idea | People lip-read with context. Hush hears the conversation, and the lips decide |
| 4 | Constraints | p/b/m and f/v look identical; trained models still get about 1 word in 5 wrong; open vocabulary got the meaning right about 1 in 3; 8–11 s latency. So the MVP is a phrase-bank proof of concept |
| 5 | Design decision | 8 phrases with different lip signatures. The reader is blind to the conversation, so the lips choose |
| 6–8 | Live demo clips | 3 real reads in a fresh random meeting, with the right/wrong scoreboard visible |
| 9 | Creative decisions | Thought cloud (the conversation's expectations, which dissolve when the lips decide), decode caption, a Gemini voice per person, random meeting every start, honest live scoreboard |
| 10 | Close | Live URL, repo, "prototype, not a medical device" |

### Recording the demo clips (presenter)
1. Open the live app full-screen (≥ 1350 px wide), face lit from the front.
2. Start a screen recording of the browser window with audio: **Win + Alt + R** (Xbox Game Bar), or OBS.
3. **▶ Start demo meeting**. For each colleague line, hold Space and mouth a fitting bank phrase slowly with exaggerated lip shapes, then press **1** or **2** honestly.
4. Keep 3 good moments of 15–20 s each (the line → mouthing → the cloud dissolves → the voice speaks → the score). Save them as `video/clips/demo1.mp4`, `demo2.mp4`, `demo3.mp4`.
5. Run `npx tsx video/build.ts` → `video/out/hush-demo.mp4`.
