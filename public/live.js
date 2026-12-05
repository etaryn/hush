const FPS = 12;
const MAX_DURATION_MS = 8_000;
const MIN_FRAMES = 6;
const MAX_CROP_WIDTH = 320;
const CROP = { x: 0.3, y: 0.5, w: 0.4, h: 0.4 };
const AUTO_PRE_ROLL = 3;
const AUTO_HIGH_FRAMES = 3;
const AUTO_SILENCE_MS = 700;
const AUTO_CONFIRM_MS = 1500;
const STORAGE_KEY = 'hush.live.settings.v1';

// DOM elements
const videoEl = document.getElementById('preview');
const mouthBoxEl = document.getElementById('mouth-box');
const recBadgeEl = document.getElementById('rec-badge');
const recTimerEl = document.getElementById('rec-timer');
const cameraErrorEl = document.getElementById('camera-error');
const holdBtn = document.getElementById('hold-btn');
const autoToggle = document.getElementById('auto-toggle');
const autoThresholdInput = document.getElementById('auto-threshold');
const motionFillEl = document.getElementById('motion-fill');

const statusPillEl = document.getElementById('status-pill');
const sessionCostEl = document.getElementById('session-cost');
const latencyLabelEl = document.getElementById('latency-label');
const candidatesAreaEl = document.getElementById('candidates-area');
const correctionForm = document.getElementById('correction-form');
const correctionInput = document.getElementById('correction-input');

const captionsListEl = document.getElementById('captions-list');
const conversationEmptyEl = document.getElementById('conversation-empty');
const themForm = document.getElementById('them-form');
const themInput = document.getElementById('them-input');
const listenBtn = document.getElementById('listen-btn');
const predictionsStripEl = document.getElementById('predictions-strip');
const predictionsLoadingEl = document.getElementById('predictions-loading');
const predictionsChipsEl = document.getElementById('predictions-chips');
const popoutBtn = document.getElementById('popout-btn');
const copyBtn = document.getElementById('copy-btn');

const workspaceEl = document.querySelector('.workspace');
const settingsToggleBtn = document.getElementById('settings-toggle');
const settingsPanelEl = document.getElementById('settings-panel');
const topicInput = document.getElementById('topic-input');
const phrasebookInput = document.getElementById('phrasebook-input');
const voiceSelect = document.getElementById('voice-select');
const rateSlider = document.getElementById('rate-slider');
const rateValueEl = document.getElementById('rate-value');
const speakCheckbox = document.getElementById('speak-checkbox');
const testVoiceBtn = document.getElementById('test-voice-btn');
const toastContainer = document.getElementById('toast-container');

// Capture canvases
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d');
const motionCanvas = document.createElement('canvas');
motionCanvas.width = 64;
motionCanvas.height = 48;
const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });

// State
let status = 'camera ready';
let isCapturing = false;
let captureSource = null; // 'manual' | 'auto'
let captureTimer = null;
let maxTimer = null;
let startedAt = 0;
let frames = [];

let candidates = [];
let captions = [];
let history = [];
let predictions = [];
let predictionsStale = false;
let sessionCostUSD = 0;

let requestSeq = 0;
let activeAbortController = null;
let autoConfirmTimer = null;
let autoConfirmRaf = null;

let predictDebounceTimer = null;
let predictSeq = 0;
let predictAbortController = null;
let interimBubbleEl = null;

// Speech recognition (other side) state
const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
let recognition = null;
let micEnabled = false;
let micPaused = false;
let micResumeTimer = null;

// Auto mode state
let autoMonitorTimer = null;
let prevGray = null;
let preRollFrames = [];
let consecutiveHigh = 0;
let lastHighMotionAt = 0;

const captionsChannel = typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('hush-captions')
  : null;

function setStatus(nextStatus, kind = 'idle') {
  status = nextStatus;
  statusPillEl.textContent = nextStatus;
  statusPillEl.dataset.status = kind;
}

function showToast(message, durationMs = 3000) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

// Settings persistence
function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function saveSettings() {
  const data = {
    topic: topicInput.value,
    phrasebook: phrasebookInput.value,
    voiceURI: voiceSelect.value,
    rate: Number(rateSlider.value),
    speak: speakCheckbox.checked,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

function populateVoices() {
  if (!('speechSynthesis' in window)) return;
  const voices = window.speechSynthesis.getVoices();
  const saved = loadSettings().voiceURI;
  const current = voiceSelect.value || saved;

  voiceSelect.innerHTML = '';
  if (voices.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Default browser voice';
    voiceSelect.appendChild(opt);
    return;
  }

  let preferredIndex = 0;
  voices.forEach((voice, idx) => {
    const opt = document.createElement('option');
    opt.value = voice.voiceURI;
    opt.textContent = `${voice.name} (${voice.lang})`;
    voiceSelect.appendChild(opt);

    if (current && voice.voiceURI === current) {
      preferredIndex = idx;
    } else if (!current && voice.lang && voice.lang.toLowerCase().startsWith('en') && preferredIndex === 0) {
      preferredIndex = idx;
    }
  });

  voiceSelect.selectedIndex = preferredIndex;
}

// Gemini TTS (server /api/speak) with the browser voice as an automatic fallback.
let currentAudio = null;
const ttsCache = new Map();
function geminiVoice() {
  return document.getElementById('gemini-voice')?.value || 'Kore';
}
function ttsKey(text, voice) {
  return voice + '|' + String(text).toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();
}
function fetchTts(text, voice) {
  const key = ttsKey(text, voice);
  if (!ttsCache.has(key)) {
    const p = fetch('/api/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice }),
    }).then((r) => {
      if (!r.ok) throw new Error('tts ' + r.status);
      return r.blob();
    });
    p.catch(() => ttsCache.delete(key));
    ttsCache.set(key, p);
  }
  return ttsCache.get(key);
}
async function playTts(text, voice) {
  const blob = await fetchTts(text, voice);
  const url = URL.createObjectURL(blob);
  await new Promise((resolve, reject) => {
    const a = new Audio(url);
    currentAudio = a;
    a.onended = () => resolve();
    a.onerror = () => reject(new Error('audio playback failed'));
    a.play().catch(reject);
  }).finally(() => {
    URL.revokeObjectURL(url);
    if (currentAudio && currentAudio.src === url) currentAudio = null;
  });
}
function stopAudio() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  window.speechSynthesis?.cancel();
}

function speakText(text, onDone) {
  if (!speakCheckbox.checked || !text) {
    onDone?.();
    return;
  }
  const voice = geminiVoice();
  if (voice === 'browser') {
    browserSpeak(text, onDone);
    return;
  }
  stopAudio();
  setStatus('speaking', 'speaking');
  pauseMicForSpeech();
  playTts(text, voice)
    .then(() => {
      if (!isCapturing) setStatus('camera ready', 'idle');
      resumeMicAfterSpeech();
      onDone?.();
    })
    .catch(() => {
      resumeMicAfterSpeech();
      browserSpeak(text, onDone);
    });
}

function browserSpeak(text, onDone) {
  if (!speakCheckbox.checked || !('speechSynthesis' in window) || !text) {
    onDone?.();
    return;
  }
  const synth = window.speechSynthesis;
  synth.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  const voices = synth.getVoices();
  const selected = voices.find((v) => v.voiceURI === voiceSelect.value);
  if (selected) utterance.voice = selected;
  utterance.rate = Number(rateSlider.value) || 1.0;

  setStatus('speaking', 'speaking');
  pauseMicForSpeech();
  utterance.onend = () => {
    if (!isCapturing) setStatus('camera ready', 'idle');
    resumeMicAfterSpeech();
    onDone?.();
  };
  utterance.onerror = () => {
    if (!isCapturing) setStatus('camera ready', 'idle');
    resumeMicAfterSpeech();
    onDone?.();
  };
  synth.speak(utterance);
}

// Camera & frame capture
async function initCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraErrorEl.hidden = false;
    setStatus('camera unavailable', 'error');
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' },
      audio: false,
    });
    videoEl.srcObject = stream;
    cameraErrorEl.hidden = true;
    setStatus('camera ready', 'idle');
  } catch {
    cameraErrorEl.hidden = false;
    setStatus('camera denied', 'error');
  }
}

function grabMouthFrame() {
  if (!ctx || !videoEl.videoWidth || !videoEl.videoHeight) return null;

  const sx = Math.round(videoEl.videoWidth * CROP.x);
  const sy = Math.round(videoEl.videoHeight * CROP.y);
  const sw = Math.round(videoEl.videoWidth * CROP.w);
  const sh = Math.round(videoEl.videoHeight * CROP.h);
  if (sw <= 0 || sh <= 0) return null;

  const outW = Math.min(devOpts.hiRes ? 640 : MAX_CROP_WIDTH, sw);
  const outH = Math.max(1, Math.round((sh * outW) / sw));

  if (canvas.width !== outW || canvas.height !== outH) {
    canvas.width = outW;
    canvas.height = outH;
  }

  ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, outW, outH);
  const dataUrl = canvas.toDataURL('image/jpeg', devOpts.hiRes ? 0.85 : 0.8);
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

function updateRecTimer() {
  const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1);
  recTimerEl.textContent = `${elapsed}s`;
}

let captureEnergy = [];
function captureFrameTick() {
  captureEnergy.push(computeMotionEnergy());
  const b64 = grabMouthFrame();
  if (b64) {
    frames.push(b64);
    updateRecTimer();
  }
}

function startCapture(source = 'manual', initialFrames = []) {
  if (isCapturing) return;
  if (!videoEl.srcObject) {
    showToast('Camera is not ready.');
    return;
  }

  // Cancel any in-flight request or auto-confirm
  cancelAutoConfirm();
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  requestSeq += 1;

  isCapturing = true;
  captureSource = source;
  frames = [...initialFrames];
  captureEnergy = [];
  startedAt = performance.now();

  mouthBoxEl.classList.add('capturing');
  cloudEl.classList.add('is-listening');
  holdBtn.classList.add('capturing');
  holdBtn.textContent = 'Listening...';
  recBadgeEl.hidden = false;
  setStatus('listening', 'listening');
  updateRecTimer();

  captureFrameTick();
  captureTimer = setInterval(captureFrameTick, 1000 / (devOpts.hiRes ? 30 : FPS));
  maxTimer = setTimeout(() => {
    void stopCapture();
  }, MAX_DURATION_MS);
}

async function stopCapture() {
  if (!isCapturing) return;
  isCapturing = false;
  captureSource = null;

  clearInterval(captureTimer);
  clearTimeout(maxTimer);
  captureTimer = null;
  maxTimer = null;

  mouthBoxEl.classList.remove('capturing');
  cloudEl.classList.remove('is-listening');
  holdBtn.classList.remove('capturing');
  holdBtn.textContent = 'Hold to mouth';
  recBadgeEl.hidden = true;

  const captured = frames;
  frames = [];
  lastCaptureEnergy = captureEnergy;
  lastCaptureStats = {
    durationS: Math.round(((performance.now() - startedAt) / 1000) * 10) / 10,
    mouthOpenings: countMouthOpenings(captureEnergy),
  };

  if (captured.length < MIN_FRAMES) {
    setStatus('camera ready', 'idle');
    showToast('Too short - hold while you mouth the whole phrase');
    return;
  }

  await sendLipreadRequest(captured);
}

async function sendLipreadRequest(capturedFrames) {
  const seq = ++requestSeq;
  activeAbortController = new AbortController();

  setStatus('reading lips...', 'reading');
  renderSkeleton();
  startDecode();
  latencyLabelEl.textContent = '';

  // The conversation is the context that makes lip reading work: give in-flight predictions up to 5 s to land.
  const waitStart = Date.now();
  // Phrase-bank reads are blind to predictions, so they never wait for them.
  while (!bankMode && predictBusy && Date.now() - waitStart < 5000) {
    await new Promise((r) => setTimeout(r, 150));
  }
  if (seq !== requestSeq) return;

  const phrasebook = [
    ...phrasebookInput.value.split('\n').map((s) => s.trim()).filter(Boolean),
    ...personalPhrases(),
  ];

  try {
    const res = await fetch('/api/lipread', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: activeAbortController.signal,
      body: JSON.stringify({
        frames: devOpts.hiRes ? selectKeyframes(capturedFrames.length, lastCaptureEnergy, 12).map((i) => capturedFrames[i]) : capturedFrames,
        fps: devOpts.hiRes ? 30 : FPS,
        keyframes: devOpts.hiRes ? { total: capturedFrames.length, durationS: lastCaptureStats.durationS } : undefined,
        topic: topicInput.value.trim(),
        history: history.slice(-5),
        phrasebook,
        conversation: getConversationTail(10),
        predictions: [...predictions],
        predictionScores: [...predictionScores],
        bank: bankMode,
        durationS: lastCaptureStats.durationS,
        mouthOpenings: devOpts.syllableHint ? lastCaptureStats.mouthOpenings : undefined,
        dev: { vote: devOpts.vote, rerank: devOpts.rerank, media: devOpts.hiRes ? 'HIGH' : undefined },
      }),
    });

    const data = await res.json();
    if (seq !== requestSeq) return;

    if (!res.ok) {
      throw new Error(data?.error || `Request failed (${res.status})`);
    }

    if (typeof data.sessionCostUSD === 'number') {
      sessionCostUSD = data.sessionCostUSD;
      sessionCostEl.textContent = `$${sessionCostUSD.toFixed(3)}`;
    }

    if (typeof data.latencyMs === 'number') {
      latencyLabelEl.textContent = `read in ${(data.latencyMs / 1000).toFixed(1)} s`;
    }

    candidates = Array.isArray(data.candidates) ? data.candidates.slice(0, 3) : [];
    setStatus('camera ready', 'idle');
    // Hush speaks the best read directly: the conversation and predictions are background context only.
    const top = String(candidates[0]?.text || '').trim();
    const topConf = Number(candidates[0]?.confidence) || 0;
    const gated = !!top && topConf < devOpts.gate;
    renderDevRead(data, gated, capturedFrames);
    if (top && !gated) resolveCloud(top);
    else stopDecode();
    if (top && !gated) {
      confirmText(top);
      showSaid(top, data.latencyMs);
      if (bankMode) askVerdict(top);
    } else {
      renderIdle();
      showToast(gated ? "Didn't catch that clearly - please mouth it again" : "Couldn't read that - try again");
    }
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== requestSeq) return;
    stopDecode();
    setStatus('camera ready', 'idle');
    renderIdle();
    showToast(err?.message || 'Lip-reading failed');
  } finally {
    if (seq === requestSeq) {
      activeAbortController = null;
    }
  }
}

// Candidates rendering & auto-confirm
function cancelAutoConfirm() {
  if (autoConfirmTimer) {
    clearTimeout(autoConfirmTimer);
    autoConfirmTimer = null;
  }
  if (autoConfirmRaf) {
    cancelAnimationFrame(autoConfirmRaf);
    autoConfirmRaf = null;
  }
  const ring = candidatesAreaEl.querySelector('.countdown-ring');
  if (ring) ring.remove();
}

function renderIdle() {
  cancelAutoConfirm();
  candidates = [];
  latencyLabelEl.textContent = '';
  candidatesAreaEl.innerHTML = `
    <div class="idle-state">
      <p>Hold <kbd>SPACE</kbd> and silently mouth a sentence</p>
    </div>
  `;
}

function renderSkeleton() {
  cancelAutoConfirm();
  candidates = [];
  candidatesAreaEl.innerHTML = `
    <div class="skeleton-wrap">
      <div class="skeleton-label">Reading lips...</div>
      <div class="skeleton-card"></div>
      <div class="skeleton-card"></div>
    </div>
  `;
}

function renderCandidates() {
  cancelAutoConfirm();
  if (candidates.length === 0) {
    renderIdle();
    showToast('No speech detected. Try again.');
    return;
  }

  candidatesAreaEl.innerHTML = '';
  candidates.forEach((cand, idx) => {
    const pct = Math.round((cand.confidence || 0) * 100);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'candidate-card';
    btn.dataset.index = String(idx);

    const badge = document.createElement('span');
    badge.className = 'candidate-badge';
    badge.textContent = String(idx + 1);

    const main = document.createElement('div');
    main.className = 'candidate-main';

    const textEl = document.createElement('div');
    textEl.className = 'candidate-text';
    textEl.textContent = cand.text;

    const meta = document.createElement('div');
    meta.className = 'candidate-meta';

    const bar = document.createElement('div');
    bar.className = 'confidence-bar';
    const fill = document.createElement('div');
    fill.className = 'confidence-fill';
    fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    bar.appendChild(fill);

    const pctEl = document.createElement('span');
    pctEl.className = 'confidence-pct';
    pctEl.textContent = `${pct}%`;

    meta.append(bar, pctEl);
    if (isPredictedMatch(cand.text)) {
      const predBadge = document.createElement('span');
      predBadge.className = 'predicted-badge';
      predBadge.textContent = 'predicted';
      meta.appendChild(predBadge);
    }
    main.append(textEl, meta);
    btn.append(badge, main);

    if (idx === 0 && (cand.confidence || 0) >= 0.8) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'countdown-ring');
      svg.setAttribute('viewBox', '0 0 28 28');
      svg.innerHTML = `
        <circle class="ring-bg" cx="14" cy="14" r="11"></circle>
        <circle class="ring-fg" cx="14" cy="14" r="11"></circle>
      `;
      btn.appendChild(svg);
      startAutoConfirm(svg.querySelector('.ring-fg'));
    }

    btn.addEventListener('click', () => confirmCandidate(idx));
    candidatesAreaEl.appendChild(btn);
  });
}

function startAutoConfirm(ringFg) {
  const circumference = 2 * Math.PI * 11;
  const start = performance.now();

  function tick(now) {
    const progress = Math.min(1, (now - start) / AUTO_CONFIRM_MS);
    if (ringFg) {
      ringFg.style.strokeDashoffset = String(circumference * progress);
    }
    if (progress < 1) {
      autoConfirmRaf = requestAnimationFrame(tick);
    }
  }

  autoConfirmRaf = requestAnimationFrame(tick);
  autoConfirmTimer = setTimeout(() => {
    confirmCandidate(0);
  }, AUTO_CONFIRM_MS);
}

function confirmText(text) {
  const clean = String(text || '').trim();
  if (!clean) return;

  cancelAutoConfirm();
  appendCaption(clean, 'me');
  rememberPhrase(clean);
  history.push(clean);
  if (history.length > 5) history = history.slice(-5);

  if (predictions.length > 0) {
    predictionsStale = true;
    renderPredictions();
  }

  speakText(clean, demoActive ? scheduleNextThem : undefined);
  renderIdle();
}

function showSaid(text, latencyMs) {
  candidatesAreaEl.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'said-state';
  const label = document.createElement('span');
  label.className = 'said-label';
  label.textContent = 'Hush said';
  const said = document.createElement('p');
  said.className = 'said-text';
  said.textContent = `“${text}”`;
  const hint = document.createElement('small');
  hint.className = 'said-hint';
  hint.textContent = typeof latencyMs === 'number' ? `read from your lips in ${(latencyMs / 1000).toFixed(1)} s` : '';
  box.append(label, said, hint);
  candidatesAreaEl.appendChild(box);
}

// Demo meeting: a scripted participant (out of the user's control) talks; the user replies silently.
const DEMO_SCRIPT = [
  'Hey, you just joined. Can you hear us okay?',
  'QA signed off on the build this morning. When do you want to release it?',
  'Marketing still needs the final screenshots. Can your team get them over?',
  'Should we do a soft launch first, or go big on day one?',
  'Cool. Anything blocking you right now?',
  'Great, any questions before we wrap up?',
];
let demoActive = false;
let demoIdx = -1;
let demoTimer = null;

function pickThemVoice() {
  const voices = window.speechSynthesis?.getVoices?.() || [];
  const others = voices.filter((v) => /^en/i.test(v.lang) && v.voiceURI !== voiceSelect.value);
  return others.find((v) => /male|david|daniel|guy|george|uk english/i.test(v.name)) || others[0] || null;
}

function themGeminiVoice() {
  return geminiVoice() === 'Puck' ? 'Charon' : 'Puck';
}

function speakThem(text, onDone) {
  if (geminiVoice() !== 'browser') {
    stopAudio();
    pauseMicForSpeech();
    playTts(text, themGeminiVoice())
      .then(() => { resumeMicAfterSpeech(); onDone?.(); })
      .catch(() => { resumeMicAfterSpeech(); browserSpeakThem(text, onDone); });
    return;
  }
  browserSpeakThem(text, onDone);
}

function browserSpeakThem(text, onDone) {
  if (!('speechSynthesis' in window)) { onDone?.(); return; }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickThemVoice();
  if (v) u.voice = v;
  u.rate = 1.0;
  pauseMicForSpeech();
  const done = () => { resumeMicAfterSpeech(); onDone?.(); };
  u.onend = done;
  u.onerror = done;
  synth.speak(u);
}

function updateDemoButton() {
  const btn = document.getElementById('demo-toggle');
  if (!btn) return;
  btn.textContent = demoActive ? '■ End meeting' : '▶ Start demo meeting';
  btn.classList.toggle('is-active', demoActive);
}

function nextThem() {
  demoTimer = null;
  if (!demoActive) return;
  demoIdx += 1;
  if (demoIdx >= DEMO_SCRIPT.length) {
    stopDemo();
    showToast('Meeting ended');
    return;
  }
  const line = DEMO_SCRIPT[demoIdx];
  addThem(line);
  setStatus('they are talking...', 'listening');
  speakThem(line, () => {
    if (demoActive && !isCapturing) setStatus('your turn - mouth your reply', 'idle');
    // Prefetch only the next line (one TTS call at a time keeps prediction and lip reading fast).
    const next = DEMO_SCRIPT[demoIdx + 1];
    if (next && geminiVoice() !== 'browser') fetchTts(next, themGeminiVoice()).catch(() => {});
  });
}

function scheduleNextThem() {
  if (!demoActive) return;
  if (demoTimer) clearTimeout(demoTimer);
  demoTimer = setTimeout(nextThem, 1400);
}

async function startDemo() {
  if (bankMode) {
    setStatus('writing a fresh meeting...', 'reading');
    try {
      const r = await fetch('/api/demo-script', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const d = await r.json();
      if (r.ok && Array.isArray(d.lines) && d.lines.length) {
        DEMO_SCRIPT.splice(0, DEMO_SCRIPT.length, ...d.lines);
        if (d.topic) topicInput.value = d.topic;
      }
    } catch {
      /* fall back to the built-in script */
    }
  }
  demoActive = true;
  demoIdx = -1;
  if (!topicInput.value.trim()) topicInput.value = 'product launch planning';
  updateDemoButton();
  nextThem();
}

function stopDemo() {
  demoActive = false;
  if (demoTimer) clearTimeout(demoTimer);
  demoTimer = null;
  stopAudio();
  updateDemoButton();
  if (!isCapturing) setStatus('camera ready', 'idle');
}

// Warm the colleague's first line so the demo starts instantly.
setTimeout(() => {
  if (geminiVoice() !== 'browser') fetchTts(DEMO_SCRIPT[0], themGeminiVoice()).catch(() => {});
}, 1500);

document.getElementById('demo-toggle')?.addEventListener('click', () => (demoActive ? stopDemo() : startDemo()));

function confirmCandidate(index) {
  const cand = candidates[index];
  if (!cand) return;
  confirmText(cand.text);
}

// Captions & Pop-out
function formatTime(date = new Date()) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function getConversationTail(limit = captions.length) {
  return captions.slice(-limit).map(({ who, text }) => ({ who, text }));
}

function normalizeForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPredictedMatch(text) {
  const norm = normalizeForMatch(text);
  if (!norm) return false;
  return predictions.some((p) => normalizeForMatch(p) === norm);
}

function hideEmptyState() {
  if (conversationEmptyEl) conversationEmptyEl.hidden = true;
}

function setInterimThem(text) {
  const clean = String(text || '').trim();
  if (!clean) {
    clearInterimThem();
    return;
  }
  hideEmptyState();
  if (!interimBubbleEl) {
    interimBubbleEl = document.createElement('div');
    interimBubbleEl.className = 'chat-bubble them interim';
    const header = document.createElement('div');
    header.className = 'bubble-header';
    const whoEl = document.createElement('span');
    whoEl.className = 'bubble-who';
    whoEl.textContent = 'Them';
    header.appendChild(whoEl);
    const textEl = document.createElement('div');
    textEl.className = 'bubble-text';
    interimBubbleEl.append(header, textEl);
    captionsListEl.appendChild(interimBubbleEl);
  }
  interimBubbleEl.querySelector('.bubble-text').textContent = clean;
  captionsListEl.scrollTop = captionsListEl.scrollHeight;
}

function clearInterimThem() {
  if (interimBubbleEl) {
    interimBubbleEl.remove();
    interimBubbleEl = null;
  }
}

function appendCaption(text, who = 'me') {
  const entry = { who, text, time: formatTime() };
  captions.push(entry);
  hideEmptyState();

  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${who === 'them' ? 'them' : 'me'}`;

  const header = document.createElement('div');
  header.className = 'bubble-header';

  const whoEl = document.createElement('span');
  whoEl.className = 'bubble-who';
  whoEl.textContent = who === 'them' ? 'Them' : 'Me (Hush)';

  const timeEl = document.createElement('span');
  timeEl.className = 'bubble-time';
  timeEl.textContent = entry.time;

  header.append(whoEl, timeEl);

  const textEl = document.createElement('div');
  textEl.className = 'bubble-text';
  textEl.textContent = entry.text;

  bubble.append(header, textEl);

  if (interimBubbleEl && interimBubbleEl.parentNode === captionsListEl) {
    captionsListEl.insertBefore(bubble, interimBubbleEl);
  } else {
    captionsListEl.appendChild(bubble);
  }
  captionsListEl.scrollTop = captionsListEl.scrollHeight;

  captionsChannel?.postMessage({ type: 'append', entry });
}

function addThem(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  clearInterimThem();
  appendCaption(clean, 'them');
  schedulePredictions();
}

// Predictions
function renderPredictions(isLoading = false) {
  const hasChips = predictions.length > 0;
  predictionsStripEl.hidden = !hasChips && !isLoading;
  predictionsStripEl.classList.toggle('stale', predictionsStale && !isLoading);
  predictionsLoadingEl.hidden = !isLoading;

  predictionsChipsEl.innerHTML = '';
  predictions.slice(0, 6).forEach((phrase) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'prediction-chip';
    chip.textContent = phrase;
    chip.addEventListener('click', () => {
      confirmText(phrase);
    });
    predictionsChipsEl.appendChild(chip);
  });
}

let predictBusy = false; // true from a new 'them' line until its predictions land (lip reading waits briefly for them)

function schedulePredictions() {
  predictBusy = true;
  clearCloud();
  if (predictDebounceTimer) {
    clearTimeout(predictDebounceTimer);
    predictDebounceTimer = null;
  }
  if (predictAbortController) {
    predictAbortController.abort();
    predictAbortController = null;
  }
  predictDebounceTimer = setTimeout(() => {
    predictDebounceTimer = null;
    void fetchPredictions();
  }, 400);
}

// Speculative speech: synthesise the likely replies in the background (one at a time) so that when the
// lip read matches a prediction, Hush's voice plays instantly from cache.
async function prewarmPredictionVoices(list, seq) {
  const voice = geminiVoice();
  if (voice === 'browser' || !speakCheckbox.checked) return;
  for (const text of list) {
    if (seq !== predictSeq) return; // a newer line arrived
    await fetchTts(text, voice).catch(() => {});
  }
}

async function fetchPredictions() {
  const conversation = getConversationTail(10);
  if (conversation.length === 0) return;

  const seq = ++predictSeq;
  if (predictAbortController) {
    predictAbortController.abort();
  }
  predictAbortController = new AbortController();
  renderPredictions(true);

  try {
    const res = await fetch('/api/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: predictAbortController.signal,
      body: JSON.stringify({
        conversation,
        topic: topicInput.value.trim(),
        bank: bankMode,
      }),
    });

    const data = await res.json();
    if (seq !== predictSeq) return;
    if (!res.ok) {
      throw new Error(data?.error || `Predict failed (${res.status})`);
    }

    if (typeof data.sessionCostUSD === 'number') {
      sessionCostUSD = data.sessionCostUSD;
      sessionCostEl.textContent = `$${sessionCostUSD.toFixed(3)}`;
    }

    predictions = Array.isArray(data.predictions) ? data.predictions.slice(0, 10) : [];
    predictionScores = Array.isArray(data.predictionScores) ? data.predictionScores.slice(0, 10) : [];
    renderDevPredictions();
    renderCloud();
    predictionsStale = false;
    renderPredictions(false);
    void prewarmPredictionVoices(predictions, seq);
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== predictSeq) return;
    renderPredictions(false);
  } finally {
    if (seq === predictSeq) {
      predictAbortController = null;
      predictBusy = false;
    }
  }
}

// Speech recognition for the other side
function getRecognitionLang() {
  if ('speechSynthesis' in window) {
    const voices = window.speechSynthesis.getVoices();
    const selected = voices.find((v) => v.voiceURI === voiceSelect.value);
    if (selected?.lang && selected.lang.toLowerCase().startsWith('en')) {
      return selected.lang;
    }
  }
  return 'en-US';
}

function updateListenButton() {
  listenBtn.classList.toggle('listening', micEnabled);
  listenBtn.setAttribute('aria-pressed', String(micEnabled));
  listenBtn.textContent = micEnabled ? 'Listening...' : 'Listen';
}

function startRecognitionInstance() {
  if (!SpeechRecognitionCtor || !micEnabled || micPaused) return;
  if (!recognition) {
    recognition = new SpeechRecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event) => {
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result[0]?.transcript || '';
        if (result.isFinal) {
          addThem(transcript);
        } else {
          interimText += transcript;
        }
      }
      if (interimText.trim()) {
        setInterimThem(interimText);
      }
    };

    recognition.onerror = (event) => {
      const errCode = event?.error;
      if (errCode === 'aborted' && (!micEnabled || micPaused)) {
        return;
      }
      if (errCode === 'no-speech') {
        return;
      }
      micEnabled = false;
      micPaused = false;
      clearInterimThem();
      updateListenButton();
      showToast(`Mic error: ${errCode || 'unavailable'}`);
    };

    recognition.onend = () => {
      if (micEnabled && !micPaused) {
        try {
          recognition.lang = getRecognitionLang();
          recognition.start();
        } catch {
          // ignore if already started or stopped
        }
      }
    };
  }

  recognition.lang = getRecognitionLang();
  try {
    recognition.start();
  } catch {
    // ignore InvalidStateError if already started
  }
}

function pauseMicForSpeech() {
  if (!micEnabled || !recognition) return;
  if (micResumeTimer) {
    clearTimeout(micResumeTimer);
    micResumeTimer = null;
  }
  micPaused = true;
  try {
    recognition.abort();
  } catch {
    // ignore
  }
}

function resumeMicAfterSpeech() {
  if (!micEnabled || !micPaused) return;
  if (micResumeTimer) clearTimeout(micResumeTimer);
  micResumeTimer = setTimeout(() => {
    micResumeTimer = null;
    if (!micEnabled) return;
    micPaused = false;
    startRecognitionInstance();
  }, 300);
}

function toggleMic() {
  if (!SpeechRecognitionCtor) return;
  micEnabled = !micEnabled;
  micPaused = false;
  if (micResumeTimer) {
    clearTimeout(micResumeTimer);
    micResumeTimer = null;
  }
  updateListenButton();
  if (micEnabled) {
    startRecognitionInstance();
  } else {
    clearInterimThem();
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        // ignore
      }
    }
  }
}

function openPopoutCaptions() {
  const win = window.open('', 'hush-captions', 'width=680,height=380');
  if (!win) {
    showToast('Pop-up blocked by browser');
    return;
  }

  win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Hush Captions</title>
  <style>
    body { margin: 0; padding: 20px; background: #08090c; color: #fff; font-family: system-ui, sans-serif; }
    #list { display: flex; flex-direction: column; gap: 12px; }
    .line { display: flex; gap: 12px; align-items: baseline; font-size: 1.5rem; line-height: 1.4; }
    .time { font-size: 0.85rem; color: #949cb0; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <div id="list"></div>
  <script>
    const list = document.getElementById('list');
    function add(entry) {
      const div = document.createElement('div');
      div.className = 'line';
      const t = document.createElement('span');
      t.className = 'time';
      t.textContent = entry.time;
      const s = document.createElement('span');
      const prefix = entry.who === 'them' ? 'Them: ' : 'Me: ';
      s.textContent = prefix + entry.text;
      div.append(t, s);
      list.appendChild(div);
      window.scrollTo(0, document.body.scrollHeight);
    }
    const ch = new BroadcastChannel('hush-captions');
    ch.onmessage = (e) => {
      if (e.data?.type === 'append') add(e.data.entry);
      if (e.data?.type === 'sync') {
        list.innerHTML = '';
        (e.data.captions || []).forEach(add);
      }
    };
  </script>
</body>
</html>`);
  win.document.close();
  captionsChannel?.postMessage({ type: 'sync', captions });
}

// Auto hands-free motion detection
function computeMotionEnergy() {
  if (!motionCtx || !videoEl.videoWidth || !videoEl.videoHeight) return 0;
  const sx = Math.round(videoEl.videoWidth * CROP.x);
  const sy = Math.round(videoEl.videoHeight * CROP.y);
  const sw = Math.round(videoEl.videoWidth * CROP.w);
  const sh = Math.round(videoEl.videoHeight * CROP.h);
  if (sw <= 0 || sh <= 0) return 0;

  motionCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 64, 48);
  const data = motionCtx.getImageData(0, 0, 64, 48).data;
  const gray = new Uint8Array(64 * 48);
  let diffSum = 0;

  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) {
    const g = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    gray[i] = g;
    if (prevGray) diffSum += Math.abs(g - prevGray[i]);
  }

  const energy = prevGray ? diffSum / gray.length : 0;
  prevGray = gray;
  return energy;
}

function autoMonitorTick() {
  const energy = computeMotionEnergy();
  motionFillEl.style.width = `${Math.min(100, (energy / 35) * 100)}%`;

  const threshold = Number(autoThresholdInput.value) || 12;
  const b64 = grabMouthFrame();
  if (b64) {
    preRollFrames.push(b64);
    if (preRollFrames.length > AUTO_PRE_ROLL) preRollFrames.shift();
  }

  if (!isCapturing) {
    if (energy >= threshold) {
      consecutiveHigh += 1;
      if (consecutiveHigh >= AUTO_HIGH_FRAMES) {
        consecutiveHigh = 0;
        lastHighMotionAt = performance.now();
        startCapture('auto', preRollFrames);
      }
    } else {
      consecutiveHigh = 0;
    }
  } else if (captureSource === 'auto') {
    if (energy >= threshold) {
      lastHighMotionAt = performance.now();
    } else if (performance.now() - lastHighMotionAt >= AUTO_SILENCE_MS) {
      void stopCapture();
    }
  }
}

function setAutoMode(enabled) {
  if (autoMonitorTimer) {
    clearInterval(autoMonitorTimer);
    autoMonitorTimer = null;
  }
  prevGray = null;
  preRollFrames = [];
  consecutiveHigh = 0;
  motionFillEl.style.width = '0%';

  if (enabled) {
    autoMonitorTimer = setInterval(autoMonitorTick, 1000 / FPS);
  }
}

// Event listeners
holdBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  holdBtn.setPointerCapture?.(e.pointerId);
  startCapture('manual');
});

holdBtn.addEventListener('pointerup', () => {
  if (captureSource === 'manual') void stopCapture();
});

holdBtn.addEventListener('pointercancel', () => {
  if (captureSource === 'manual') void stopCapture();
});

autoToggle.addEventListener('change', () => {
  setAutoMode(autoToggle.checked);
});

correctionInput.addEventListener('input', () => {
  cancelAutoConfirm();
});

correctionForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = correctionInput.value.trim();
  if (!text) return;
  correctionInput.value = '';
  confirmText(text);
});

themForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = themInput.value.trim();
  if (!text) return;
  themInput.value = '';
  addThem(text);
});

listenBtn.addEventListener('click', toggleMic);

popoutBtn.addEventListener('click', openPopoutCaptions);

copyBtn.addEventListener('click', async () => {
  const text = captions
    .map((c) => `[${c.time}] ${c.who === 'them' ? 'Them' : 'Me'}: ${c.text}`)
    .join('\n');
  if (!text) {
    showToast('No captions to copy yet');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('Transcript copied');
  } catch {
    showToast('Could not copy to clipboard');
  }
});

settingsToggleBtn.addEventListener('click', () => {
  const isOpen = settingsPanelEl.hidden;
  settingsPanelEl.hidden = !isOpen;
  workspaceEl.classList.toggle('settings-open', isOpen);
  settingsToggleBtn.setAttribute('aria-expanded', String(isOpen));
});

[topicInput, phrasebookInput, voiceSelect, speakCheckbox].forEach((el) => {
  el.addEventListener('change', saveSettings);
});

rateSlider.addEventListener('input', () => {
  rateValueEl.textContent = Number(rateSlider.value).toFixed(2).replace(/\.00$/, '.0');
  saveSettings();
});

testVoiceBtn.addEventListener('click', () => {
  speakText('Hello, this is Hush speaking for you.');
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (e.key === 'Escape') {
    if (document.activeElement === themInput) {
      themInput.blur();
      return;
    }
    if (document.activeElement === correctionInput) {
      correctionInput.value = '';
      correctionInput.blur();
      renderIdle();
      return;
    }
    if (!inInput && candidates.length > 0) {
      renderIdle();
    }
    return;
  }

  if (inInput) return;

  if (e.code === 'Space') {
    e.preventDefault();
    if (!e.repeat && !isCapturing) {
      startCapture('manual');
    }
    return;
  }

  if ((e.key === '1' || e.key === '2' || e.key === '3') && candidates.length > 0) {
    e.preventDefault();
    cancelAutoConfirm();
    confirmCandidate(Number(e.key) - 1);
  }
});

document.addEventListener('keyup', (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (inInput) return;

  if (e.code === 'Space' && isCapturing && captureSource === 'manual') {
    e.preventDefault();
    void stopCapture();
  }
});

// Init
const saved = loadSettings();
if (saved.topic) topicInput.value = saved.topic;
if (saved.phrasebook) phrasebookInput.value = saved.phrasebook;
if (typeof saved.rate === 'number') {
  rateSlider.value = String(saved.rate);
  rateValueEl.textContent = saved.rate.toFixed(2).replace(/\.00$/, '.0');
}
if (typeof saved.speak === 'boolean') speakCheckbox.checked = saved.speak;

populateVoices();
if ('speechSynthesis' in window) {
  window.speechSynthesis.addEventListener('voiceschanged', populateVoices);
}

void initCamera();

if (!SpeechRecognitionCtor) {
  listenBtn.disabled = true;
  listenBtn.title = 'Speech recognition not supported in this browser - type instead';
}

// Headless testing hook
window.__hushLive = {
  startDemo,
  stopDemo,
  showSaid,
  startCapture: () => startCapture('manual'),
  stopCapture: () => stopCapture(),
  confirm: (i) => confirmCandidate(i),
  addThem: (text) => addThem(text),
  predictions: () => [...predictions],
  conversation: () => getConversationTail(),
  state: () => ({
    status,
    candidates: [...candidates],
    captions: [...captions],
    predictions: [...predictions],
    conversation: getConversationTail(),
  }),
};


// ---------------------------------------------------------------------------
// Accuracy helpers + developer view
// ---------------------------------------------------------------------------
let lastCaptureStats = { durationS: 0, mouthOpenings: 0 };
let predictionScores = [];
const DEV_KEY = 'hush.dev.v2';
const devOpts = Object.assign(
  { show: new URLSearchParams(location.search).has('dev'), vote: true, rerank: false, syllableHint: false, gate: 0, saveClips: false, hiRes: false },
  (() => { try { return JSON.parse(localStorage.getItem(DEV_KEY) || '{}'); } catch { return {}; } })(),
);
if (new URLSearchParams(location.search).has('dev')) devOpts.show = true;
function saveDevOpts() { localStorage.setItem(DEV_KEY, JSON.stringify(devOpts)); }

/** Rough syllable proxy: count rising crossings of the smoothed frame-diff energy above mean + 0.5 sd. */
function countMouthOpenings(series) {
  if (!series || series.length < 4) return 0;
  const sm = series.map((v, i) => (series[Math.max(0, i - 1)] + v + series[Math.min(series.length - 1, i + 1)]) / 3);
  const mean = sm.reduce((a, b) => a + b, 0) / sm.length;
  const sd = Math.sqrt(sm.reduce((a, b) => a + (b - mean) * (b - mean), 0) / sm.length);
  const th = mean + 0.5 * sd;
  let n = 0;
  let above = false;
  let last = -10;
  sm.forEach((v, i) => {
    if (!above && v > th && i - last >= 2) { n += 1; above = true; last = i; }
    else if (above && v < th) above = false;
  });
  return n;
}

const PERSONAL_KEY = 'hush.personal.v1';
function personalPhrases() {
  try { return JSON.parse(localStorage.getItem(PERSONAL_KEY) || '[]').slice(-50); } catch { return []; }
}
function rememberPhrase(text) {
  const list = personalPhrases().filter((t) => t.toLowerCase() !== text.toLowerCase());
  list.push(text);
  localStorage.setItem(PERSONAL_KEY, JSON.stringify(list.slice(-50)));
}

// The scripted replies for the demo meeting (used only for eval clip labels in dev mode).
const DEMO_REPLIES = [
  'Yes, I can hear you.',
  "Let's ship it on Friday.",
  "I'll send them tonight.",
  'Soft launch first.',
  "No, we're on track.",
  'No, thanks everyone, bye.',
];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function bar(value) {
  const wrap = el('span', 'dev-bar');
  const fill = el('span', 'dev-bar-fill');
  fill.style.width = `${Math.round(Math.max(0, Math.min(1, value || 0)) * 100)}%`;
  wrap.appendChild(fill);
  return wrap;
}

const devPanel = el('section', 'panel dev-panel');
devPanel.setAttribute('aria-label', 'Developer view');
devPanel.innerHTML = `
  <div class="panel-header"><h2 class="panel-title">Developer view</h2><span class="dev-sub">what Hush is thinking</span></div>
  <div class="dev-controls">
    <label><input type="checkbox" data-opt="syllableHint"> syllable hint</label>
    <label><input type="checkbox" data-opt="vote"> vote Carbon+Hydrogen</label>
    <label><input type="checkbox" data-opt="rerank"> lips-only re-rank (+~5 s)</label>
    <label>gate <input type="range" min="0" max="0.9" step="0.05" data-opt="gate"> <span class="dev-gate-val"></span></label>
    <label><input type="checkbox" data-opt="hiRes"> hi-res keyframes (30 fps, 640 px, 12 keyframes @ HIGH)</label>
    <label><input type="checkbox" data-opt="saveClips"> save clips for eval (local)</label>
  </div>
  <div class="dev-cols">
    <div><h3>Predicted replies (prior)</h3><div class="dev-preds"><em>waiting for the other side...</em></div></div>
    <div><h3>Last read</h3><div class="dev-read"><em>mouth something...</em></div></div>
  </div>
  <div class="dev-intended" hidden></div>`;
document.querySelector('.workspace')?.after(devPanel);

function applyDevVisibility() {
  devPanel.hidden = !devOpts.show;
  updateIntendedHint();
}
devPanel.querySelectorAll('[data-opt]').forEach((input) => {
  const key = input.getAttribute('data-opt');
  if (input.type === 'checkbox') input.checked = !!devOpts[key];
  else input.value = String(devOpts[key]);
  const sync = () => {
    devOpts[key] = input.type === 'checkbox' ? input.checked : Number(input.value);
    devPanel.querySelector('.dev-gate-val').textContent = devOpts.gate.toFixed(2);
    saveDevOpts();
    updateIntendedHint();
  };
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);
});
devPanel.querySelector('.dev-gate-val').textContent = devOpts.gate.toFixed(2);

// Toggle with Settings checkbox (added below) or Ctrl+Shift+D.
const devToggleLabel = el('label', 'checkbox-field');
devToggleLabel.innerHTML = '<input id="dev-toggle" type="checkbox"> <span>Developer view</span>';
document.getElementById('test-voice-btn')?.before(devToggleLabel);
const devToggle = document.getElementById('dev-toggle');
devToggle.checked = devOpts.show;
devToggle.addEventListener('change', () => { devOpts.show = devToggle.checked; saveDevOpts(); applyDevVisibility(); });
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
    devOpts.show = !devOpts.show; devToggle.checked = devOpts.show; saveDevOpts(); applyDevVisibility(); e.preventDefault();
  }
});

// Labelled eval clips: in phrase-bank mode, cycle through the bank (shuffled per round) so every phrase gets recorded.
let evalBankN = 0;
const evalBankOrder = [];
function evalTarget() {
  if (typeof bankMode !== 'undefined' && bankMode) {
    if (!bankPhrases.length) return '';
    const round = Math.floor(evalBankN / bankPhrases.length);
    if (!evalBankOrder[round]) evalBankOrder[round] = [...bankPhrases].sort(() => Math.random() - 0.5);
    return evalBankOrder[round][evalBankN % bankPhrases.length];
  }
  return demoActive && demoIdx >= 0 ? DEMO_REPLIES[demoIdx] || '' : '';
}

function updateIntendedHint() {
  const box = devPanel.querySelector('.dev-intended');
  const target = evalTarget();
  const show = devOpts.show && devOpts.saveClips && target;
  box.hidden = !show;
  if (show) box.textContent = `Eval mode: mouth exactly "${target}"`;
}
setInterval(updateIntendedHint, 500);

function renderDevPredictions() {
  const box = devPanel.querySelector('.dev-preds');
  box.innerHTML = '';
  if (!predictions.length) { box.appendChild(el('em', '', 'no predictions yet')); return; }
  predictions.forEach((t, i) => {
    const row = el('div', 'dev-row');
    row.append(bar(predictionScores[i] ?? 0), el('span', 'dev-num', predictionScores[i] != null ? predictionScores[i].toFixed(2) : '-'), el('span', 'dev-text', t));
    box.appendChild(row);
  });
}

function renderDevRead(data, gated, capturedFrames) {
  const box = devPanel.querySelector('.dev-read');
  box.innerHTML = '';
  const d = data.debug || {};
  box.appendChild(el('div', 'dev-meta', `${data.model || '?'} · ${(data.latencyMs / 1000).toFixed(1)} s · ${lastCaptureStats.durationS}s, ~${lastCaptureStats.mouthOpenings} openings${d.reranked ? ` · re-rank ${(d.rerankMs / 1000).toFixed(1)} s` : ''}${d.voted ? ' · voted' : ''}${gated ? ' · GATED (not spoken)' : ''}`));
  (data.candidates || []).forEach((c, i) => {
    const row = el('div', `dev-row${i === 0 ? ' dev-top' : ''}`);
    row.append(bar(c.confidence), el('span', 'dev-num', c.confidence.toFixed(2)), el('span', 'dev-text', c.text));
    if (c.rerankScore != null) row.appendChild(el('span', 'dev-tag', `lips ${c.rerankScore.toFixed(2)}`));
    if (c.predicted) row.appendChild(el('span', 'dev-tag dev-pred', 'predicted'));
    box.appendChild(row);
  });
  const raw = (label, r) => {
    if (!r) return;
    const line = r.error ? `${label}: error` : `${label} (${(r.ms / 1000).toFixed(1)} s): ${r.candidates.map((c) => `${c.text} [${c.confidence.toFixed(2)}]`).join(' | ')}`;
    box.appendChild(el('div', 'dev-raw', line));
  };
  raw('Carbon', d.primary);
  raw('Hydrogen', d.backup);

  const evalIntended = evalTarget();
  if (devOpts.saveClips && evalIntended) {
    if (bankMode) evalBankN += 1;
    fetch('/api/evalclip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intended: evalIntended,
        bank: bankMode,
        frames: capturedFrames,
        fps: devOpts.hiRes ? 30 : FPS,
        hiRes: !!devOpts.hiRes,
        energy: lastCaptureEnergy,
        topic: topicInput.value.trim(),
        conversation: getConversationTail(10),
        predictions: [...predictions],
        predictionScores: [...predictionScores],
        durationS: lastCaptureStats.durationS,
        mouthOpenings: lastCaptureStats.mouthOpenings,
        live: { model: data.model, candidates: data.candidates, latencyMs: data.latencyMs },
      }),
    }).then((r) => r.ok && showToast('eval clip saved', 1200)).catch(() => {});
  }
}
applyDevVisibility();

let lastCaptureEnergy = [];
// Mirror of src/keyframes.ts selectKeyframes — keep in sync.
function selectKeyframes(n, energy, k = 12) {
  if (n <= k) return [...Array(n).keys()];
  const e = Array.from({ length: n }, (_, i) => energy[i - (n - energy.length)] ?? 0);
  const sm = e.map((v, i) => (e[Math.max(0, i - 1)] + v + e[Math.min(n - 1, i + 1)]) / 3);
  const mean = sm.reduce((a, b) => a + b, 0) / n;
  const ext = [];
  for (let i = 1; i < n - 1; i++) {
    const peak = sm[i] >= sm[i - 1] && sm[i] > sm[i + 1];
    const valley = sm[i] <= sm[i - 1] && sm[i] < sm[i + 1];
    if (peak || valley) ext.push([i, Math.abs(sm[i] - mean)]);
  }
  ext.sort((a, b) => b[1] - a[1]);
  const pick = new Set([0]);
  const anchors = 4;
  for (const [i] of ext) {
    if (pick.size >= k - anchors) break;
    if ([...pick].every((p) => Math.abs(p - i) >= 2)) pick.add(i);
  }
  for (let j = 1; pick.size < k && j <= k * 2; j++) {
    const i = Math.round((j * (n - 1)) / (k + 1));
    if ([...pick].every((p) => p !== i)) pick.add(i);
  }
  for (let i = 0; pick.size < k && i < n; i++) pick.add(i);
  return [...pick].sort((a, b) => a - b).slice(0, k);
}


// ---------------------------------------------------------------------------
// Thought cloud: what the conversation suggests you might say floats around your face (look, don't touch).
// When your lips are read, the guesses dissolve and your words decode out of the noise.
// ---------------------------------------------------------------------------
const stageEl = document.getElementById('video-stage');
const cloudEl = document.createElement('div');
cloudEl.className = 'thought-cloud';
cloudEl.setAttribute('aria-hidden', 'true');
stageEl?.appendChild(cloudEl);
const decodeEl = document.createElement('div');
decodeEl.className = 'decode-line';
decodeEl.setAttribute('aria-live', 'polite');
stageEl?.after(decodeEl);

// Slots around the face and beside the mouth box (percent of the stage), most likely guesses nearest the face.
const CLOUD_SLOTS = [
  [36, 6], [4, 4], [68, 10], [20, 24], [56, 28], [1, 52], [72, 52], [1, 76],
];
let decodeTimer = null;
let decodeTarget = '';

function wordOverlap(a, b) {
  const A = new Set(normalizeForMatch(a).split(' ').filter(Boolean));
  const B = new Set(normalizeForMatch(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((w) => { if (B.has(w)) inter += 1; });
  return inter / Math.max(A.size, B.size);
}

function renderCloud() {
  cloudEl.innerHTML = '';
  cloudEl.classList.remove('is-resolved');
  const list = predictions.slice(0, CLOUD_SLOTS.length);
  const maxP = Math.max(0.01, ...list.map((_, i) => predictionScores[i] ?? 0));
  list.forEach((text, i) => {
    const w = document.createElement('span');
    w.className = 'thought';
    w.textContent = text;
    const p = (predictionScores[i] ?? 0) / maxP;
    const [x, y] = CLOUD_SLOTS[i];
    w.style.left = `${x}%`;
    w.style.top = `${y}%`;
    w.style.setProperty('--s', String(0.78 + 0.42 * p));
    w.style.setProperty('--o', String(0.55 + 0.45 * p));
    w.style.animationDelay = `${(i * 0.37) % 2.4}s, ${i * 0.08}s`;
    cloudEl.appendChild(w);
  });
}

function clearCloud() {
  cloudEl.querySelectorAll('.thought').forEach((w) => w.classList.add('drift-away'));
}

const GLYPHS = 'abcdefghijklmnopqrstuvwxyz#%&*+=?!~';
function noise(len) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += Math.random() < 0.18 ? ' ' : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
  return out;
}

function startDecode() {
  stopDecode();
  decodeTarget = '';
  decodeEl.classList.add('is-active');
  decodeEl.classList.remove('is-locked');
  const len = 18 + Math.floor(Math.random() * 8);
  decodeTimer = setInterval(() => { decodeEl.textContent = noise(len); }, 70);
}

function stopDecode() {
  if (decodeTimer) clearInterval(decodeTimer);
  decodeTimer = null;
  if (!decodeTarget) {
    decodeEl.classList.remove('is-active');
    decodeEl.textContent = '';
  }
}

function resolveCloud(text) {
  // The closest guess glows and flies to the caption; the rest dissolve.
  let best = null;
  let bestScore = 0.34;
  cloudEl.querySelectorAll('.thought').forEach((w) => {
    const sc = wordOverlap(w.textContent, text);
    if (sc > bestScore) { bestScore = sc; best = w; }
  });
  cloudEl.classList.add('is-resolved');
  cloudEl.querySelectorAll('.thought').forEach((w) => w.classList.add(w === best ? 'chosen' : 'dissolve'));

  // Lock the decoded letters in from left to right.
  if (decodeTimer) clearInterval(decodeTimer);
  decodeTarget = text;
  decodeEl.classList.add('is-active');
  const start = performance.now();
  const dur = Math.min(1100, 260 + text.length * 32);
  decodeTimer = setInterval(() => {
    const t = Math.min(1, (performance.now() - start) / dur);
    const locked = Math.floor(text.length * t);
    decodeEl.textContent = text.slice(0, locked) + noise(Math.max(0, text.length - locked));
    if (t >= 1) {
      clearInterval(decodeTimer);
      decodeTimer = null;
      decodeEl.textContent = text;
      decodeEl.classList.add('is-locked');
      setTimeout(() => {
        if (decodeTarget === text) {
          decodeTarget = '';
          decodeEl.classList.remove('is-active', 'is-locked');
          decodeEl.textContent = '';
        }
      }, 6000);
    }
  }, 40);
}


// ---------------------------------------------------------------------------
// Phrase-bank mode (proof of concept): a small closed vocabulary + live accuracy scoreboard.
// ---------------------------------------------------------------------------
const BANK_KEY = 'hush.bank.v1';
var bankMode = localStorage.getItem(BANK_KEY) !== '0';
var bankPhrases = [];
let score = { right: 0, total: 0 };
let verdictOpen = false;

const bankStrip = document.createElement('div');
bankStrip.className = 'bank-strip';
decodeEl.after(bankStrip);

const scorePill = document.createElement('span');
scorePill.className = 'score-pill';
document.getElementById('status-pill')?.after(scorePill);

function renderBankStrip() {
  bankStrip.hidden = !bankMode;
  scorePill.hidden = !bankMode;
  bankStrip.innerHTML = '';
  const label = document.createElement('span');
  label.className = 'bank-label';
  label.textContent = `Phrase bank \u00b7 proof of concept \u00b7 ${bankPhrases.length} phrases`;
  bankStrip.appendChild(label);
  bankPhrases.forEach((p) => {
    const chip = document.createElement('span');
    chip.className = 'bank-chip';
    chip.textContent = p;
    bankStrip.appendChild(chip);
  });
  renderScore();
}

function renderScore() {
  scorePill.textContent = score.total ? `read right ${score.right}/${score.total} (${Math.round((100 * score.right) / score.total)}%)` : 'read right 0/0';
}

function askVerdict() {
  verdictOpen = true;
  const box = document.createElement('div');
  box.className = 'verdict';
  const q = document.createElement('span');
  q.textContent = 'Was that what you mouthed?';
  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = 'btn verdict-yes';
  yes.textContent = '\u2713 Right (1)';
  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'btn verdict-no';
  no.textContent = '\u2717 Wrong (2)';
  yes.addEventListener('click', () => recordVerdict(true));
  no.addEventListener('click', () => recordVerdict(false));
  box.append(q, yes, no);
  candidatesAreaEl.appendChild(box);
}

function recordVerdict(ok) {
  if (!verdictOpen) return;
  verdictOpen = false;
  score.total += 1;
  if (ok) score.right += 1;
  renderScore();
  candidatesAreaEl.querySelector('.verdict')?.remove();
  scorePill.classList.remove('bump');
  void scorePill.offsetWidth;
  scorePill.classList.add('bump');
}

document.addEventListener('keydown', (e) => {
  if (!verdictOpen || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === '1') { recordVerdict(true); e.preventDefault(); e.stopImmediatePropagation(); }
  if (e.key === '2') { recordVerdict(false); e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

// Settings toggle.
const bankToggleLabel = document.createElement('label');
bankToggleLabel.className = 'checkbox-field';
bankToggleLabel.innerHTML = '<input id="bank-toggle" type="checkbox"> <span>Phrase-bank mode (proof of concept)</span>';
document.getElementById('test-voice-btn')?.before(bankToggleLabel);
const bankToggle = document.getElementById('bank-toggle');
bankToggle.checked = bankMode;
bankToggle.addEventListener('change', () => {
  bankMode = bankToggle.checked;
  localStorage.setItem(BANK_KEY, bankMode ? '1' : '0');
  score = { right: 0, total: 0 };
  renderBankStrip();
});

fetch('/api/bank').then((r) => r.json()).then((d) => { bankPhrases = d.bank || []; renderBankStrip(); }).catch(() => {});
renderBankStrip();
