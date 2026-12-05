const FPS = 12;
const MAX_DURATION_MS = 10_000;
const MIN_FRAMES = 6;
const MAX_CROP_WIDTH = 320;
const CROP = { x: 0.3, y: 0.5, w: 0.4, h: 0.4 };

const videoEl = document.getElementById('preview');
const recIndicatorEl = document.getElementById('rec-indicator');
const recStatsEl = document.getElementById('rec-stats');
const phraseIdEl = document.getElementById('phrase-id');
const progressEl = document.getElementById('progress');
const targetPhraseEl = document.getElementById('target-phrase');
const statusEl = document.getElementById('status');
const phraseListEl = document.getElementById('phrase-list');
const prevBtn = document.getElementById('prev-btn');
const nextBtn = document.getElementById('next-btn');
const recordBtn = document.getElementById('record-btn');

const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d');

let phrases = [];
let recordedIds = new Set();
let currentIndex = 0;

let isRecording = false;
let captureTimer = null;
let maxTimer = null;
let startedAt = 0;
let frames = [];
let frameWidth = 0;
let frameHeight = 0;

function setStatus(message, kind = '') {
  statusEl.textContent = message;
  statusEl.className = kind ? `status ${kind}` : 'status';
}

function renderPhraseList() {
  phraseListEl.innerHTML = '';
  for (let i = 0; i < phrases.length; i += 1) {
    const phrase = phrases[i];
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = i === currentIndex ? 'phrase-item active' : 'phrase-item';
    btn.dataset.phraseId = phrase.id;

    const check = document.createElement('span');
    check.className = 'phrase-check';
    check.textContent = recordedIds.has(phrase.id) ? '✓' : '';

    const label = document.createElement('span');
    label.textContent = `${phrase.id} · ${phrase.text}`;

    btn.append(check, label);
    btn.addEventListener('click', () => {
      if (isRecording) return;
      selectPhrase(phrase.id);
    });

    li.appendChild(btn);
    phraseListEl.appendChild(li);
  }
}

function renderCurrent() {
  const current = phrases[currentIndex];
  if (!current) return;
  phraseIdEl.textContent = current.id;
  targetPhraseEl.textContent = current.text;
  progressEl.textContent = `${recordedIds.size}/${phrases.length} recorded`;
  renderPhraseList();
}

function selectPhrase(id) {
  const idx = phrases.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  currentIndex = idx;
  renderCurrent();
  return true;
}

function advanceToNextUnrecorded() {
  if (phrases.length === 0) return;
  for (let offset = 1; offset <= phrases.length; offset += 1) {
    const idx = (currentIndex + offset) % phrases.length;
    if (!recordedIds.has(phrases[idx].id)) {
      currentIndex = idx;
      renderCurrent();
      return;
    }
  }
  renderCurrent();
}

function updateRecordingStats() {
  const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1);
  recStatsEl.textContent = `${frames.length} frames · ${elapsedSec}s`;
}

function captureFrame() {
  if (!ctx || !videoEl.videoWidth || !videoEl.videoHeight) return;

  const sx = Math.round(videoEl.videoWidth * CROP.x);
  const sy = Math.round(videoEl.videoHeight * CROP.y);
  const sw = Math.round(videoEl.videoWidth * CROP.w);
  const sh = Math.round(videoEl.videoHeight * CROP.h);
  if (sw <= 0 || sh <= 0) return;

  const outW = Math.min(MAX_CROP_WIDTH, sw);
  const outH = Math.max(1, Math.round((sh * outW) / sw));

  if (canvas.width !== outW || canvas.height !== outH) {
    canvas.width = outW;
    canvas.height = outH;
  }
  frameWidth = outW;
  frameHeight = outH;

  ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, outW, outH);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  frames.push(base64);
  updateRecordingStats();
}

function startCapture() {
  if (isRecording || phrases.length === 0) return;
  isRecording = true;
  frames = [];
  frameWidth = 0;
  frameHeight = 0;
  startedAt = performance.now();

  setStatus('');
  recIndicatorEl.hidden = false;
  recordBtn.classList.add('recording');
  recordBtn.textContent = 'Recording...';
  updateRecordingStats();

  captureFrame();
  captureTimer = setInterval(captureFrame, 1000 / FPS);
  maxTimer = setTimeout(() => {
    void stopCapture();
  }, MAX_DURATION_MS);
}

async function stopCapture() {
  if (!isRecording) return;
  isRecording = false;

  clearInterval(captureTimer);
  clearTimeout(maxTimer);
  captureTimer = null;
  maxTimer = null;

  recIndicatorEl.hidden = true;
  recordBtn.classList.remove('recording');
  recordBtn.textContent = 'Hold to Record';

  const capturedFrames = frames;
  frames = [];

  if (capturedFrames.length < MIN_FRAMES) {
    setStatus('too short, try again', 'error');
    return;
  }

  const current = phrases[currentIndex];
  if (!current) return;

  setStatus('Saving...');
  try {
    const res = await fetch('/api/clips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phraseId: current.id,
        phrase: current.text,
        fps: FPS,
        width: frameWidth,
        height: frameHeight,
        frames: capturedFrames,
      }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `HTTP ${res.status}`);
    }

    const result = await res.json();
    recordedIds.add(current.id);
    setStatus(`Saved (${result.frames} frames)`, 'ok');
    advanceToNextUnrecorded();
  } catch (err) {
    setStatus(`Save failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

async function initCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });
    videoEl.srcObject = stream;
  } catch (err) {
    setStatus(`Camera error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

async function initData() {
  const [phrasesRes, clipsRes] = await Promise.all([
    fetch('/api/phrases'),
    fetch('/api/clips'),
  ]);
  phrases = await phrasesRes.json();
  const clipIds = await clipsRes.json();
  recordedIds = new Set(clipIds);

  const firstUnrecorded = phrases.findIndex((p) => !recordedIds.has(p.id));
  currentIndex = firstUnrecorded === -1 ? 0 : firstUnrecorded;
  renderCurrent();
}

window.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.repeat) return;
  event.preventDefault();
  startCapture();
});

window.addEventListener('keyup', (event) => {
  if (event.code !== 'Space') return;
  event.preventDefault();
  void stopCapture();
});

recordBtn.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  startCapture();
});
recordBtn.addEventListener('pointerup', () => {
  void stopCapture();
});
recordBtn.addEventListener('pointerleave', () => {
  if (isRecording) void stopCapture();
});

prevBtn.addEventListener('click', () => {
  if (isRecording || phrases.length === 0) return;
  currentIndex = (currentIndex - 1 + phrases.length) % phrases.length;
  renderCurrent();
});

nextBtn.addEventListener('click', () => {
  if (isRecording || phrases.length === 0) return;
  currentIndex = (currentIndex + 1) % phrases.length;
  renderCurrent();
});

window.__hush = {
  startCapture,
  stopCapture,
  selectPhrase,
};

void initCamera();
void initData();
