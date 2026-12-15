import './style.css';
import {
  OlinAvatarStage,
  OlinGatewayClient,
  type AuthUserInfo,
  type OutboundMessage,
} from '@oline/avatar-core';
import { MicVAD } from '@ricky0123/vad-web';
import { OnDeviceWakeWord, encodeFloat32Wav16kBase64 } from './wake-word';
import { formatOlinMessage } from './chat-format';

declare global {
  interface Window {
    OlinTvBridge?: {
      moveOverlay: (dxDp: number, dyDp: number) => void;
      resizeOverlay: (deltaDp: number) => void;
      resetOverlay: () => void;
      isFloatingEnabled?: () => boolean;
      setFloatingEnabled?: (enabled: boolean) => void;
      executeTvAction?: (action: string, query?: string) => boolean;
      checkAppUpdate?: () => void;
    };
  }
}

const stageEl = document.getElementById('avatar-stage')!;
const tvTopbar = document.querySelector('.tv-topbar') as HTMLElement | null;
const tvWidgets = document.querySelector('.tv-widgets') as HTMLElement | null;
const tvBottom = document.querySelector('.tv-bottom') as HTMLElement | null;
const tvUserBadge = document.getElementById('tv-user-badge')!;
const tvLogoutBtn = document.getElementById('tv-logout-btn') as HTMLButtonElement;
const connBadge = document.getElementById('conn-badge')!;
const stateBadge = document.getElementById('state-badge')!;
const subtitleBox = document.getElementById('subtitle-box')!;
const tvLyrics = document.getElementById('tv-lyrics');
const clockTime = document.getElementById('clock-time')!;
const clockDate = document.getElementById('clock-date')!;
const promptForm = document.getElementById('prompt-form') as HTMLFormElement;
const promptInput = document.getElementById('prompt-input') as HTMLInputElement;
const btnMic = document.getElementById('btn-mic') as HTMLButtonElement;

const tvAuthOverlay = document.getElementById('tv-auth-overlay')!;
const tvAuthForm = document.getElementById('tv-auth-form') as HTMLFormElement;
const tvMagicInput = document.getElementById('tv-magic-input') as HTMLInputElement;
const tvAuthError = document.getElementById('tv-auth-error')!;
const tvAuthSubmit = document.getElementById('tv-auth-submit') as HTMLButtonElement;
const floatingMicDot = document.getElementById('floating-mic-dot')!;
const floatingThought = document.getElementById('floating-thought')!;
const floatingSubtitle = document.getElementById('floating-subtitle')!;
const widgetTitleEl = document.getElementById('widget-title')!;
const dailyTipEl = document.getElementById('daily-tip')!;
const tvWidgetEditBtn = document.getElementById('tv-widget-edit') as HTMLButtonElement;
const tvWidgetModal = document.getElementById('tv-widget-modal')!;
const tvWidgetForm = document.getElementById('tv-widget-form') as HTMLFormElement;
const tvWidgetTitleInput = document.getElementById('tv-widget-title-input') as HTMLInputElement;
const tvWidgetBodyInput = document.getElementById('tv-widget-body-input') as HTMLInputElement;
const tvWidgetAskBtn = document.getElementById('tv-widget-ask-oline') as HTMLButtonElement;
const tvWidgetDefaultBtn = document.getElementById('tv-widget-default') as HTMLButtonElement;
const tvWidgetCancelBtn = document.getElementById('tv-widget-cancel') as HTMLButtonElement;
const tvWakeCalBtn = document.getElementById('tv-wake-cal') as HTMLButtonElement;
const tvWakeResetBtn = document.getElementById('tv-wake-reset') as HTMLButtonElement;

const TV_WIDGET_STORAGE_KEY = 'oline_tv_widget_v1';
const DEFAULT_WIDGET_TITLE = 'Info Harian POSDIGI';
const DEFAULT_WIDGET_BODY = 'Tekan tombol OK / Mic atau ketik perintah untuk berbicara dengan OLINe.';

const TV_SESSION_TOKEN_KEY = 'oline_tv_session_token';

const params = new URLSearchParams(window.location.search);
const isFloatingMode = params.get('floating') === '1';
if (isFloatingMode) {
  document.documentElement.classList.add('floating-mode');
}
const defaultWsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsUrl = params.get('ws') || `${defaultWsProto}//${window.location.host}/ws`;

function appendLyricLine(role: 'user' | 'assistant', text: string): void {
  const clean = text.trim();
  if (!clean || !tvLyrics) return;
  if (role === 'user') {
    const formatted = `Anda: "${clean}"`;
    const last = tvLyrics.lastElementChild;
    if (last?.classList.contains('user') && last.textContent === formatted) {
      return;
    }
    const line = document.createElement('div');
    line.className = 'lyric-line user';
    line.textContent = formatted;
    tvLyrics.appendChild(line);
  } else {
    const line = document.createElement('div');
    line.className = 'lyric-line assistant';
    line.innerHTML = formatOlinMessage(clean);
    tvLyrics.appendChild(line);
  }
  while (tvLyrics.children.length > 5) {
    tvLyrics.firstElementChild?.remove();
  }
}

function resolveApiBase(wsEndpoint: string): string {
  try {
    const parsed = new URL(wsEndpoint, window.location.href);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    parsed.pathname = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return window.location.origin;
  }
}

const apiBaseUrl = resolveApiBase(wsUrl);
let tvSessionToken: string | undefined = localStorage.getItem(TV_SESSION_TOKEN_KEY) || undefined;
let authLocked = false;
let isConnected = false;
let loginPending = false;
let tvCompanionState: 'idle' | 'listening' | 'thinking' | 'speaking' = 'idle';
let lastSpeechEndAt = 0;
let followUpActive = false;
let followUpTimer = 0;
let floatingSubTimer = 0;
let standbyVad: MicVAD | null = null;
let standbyStarting = false;
const onDeviceWakeWord = new OnDeviceWakeWord();

function setBackgroundInert(inert: boolean): void {
  for (const region of [tvTopbar, tvWidgets, tvBottom]) {
    if (region) {
      region.inert = inert;
    }
  }
}

function setTvAuthError(message?: string): void {
  if (message) {
    tvAuthError.textContent = message;
    tvAuthError.classList.remove('hidden');
    tvMagicInput.setAttribute('aria-invalid', 'true');
  } else {
    tvAuthError.textContent = '';
    tvAuthError.classList.add('hidden');
    tvMagicInput.removeAttribute('aria-invalid');
  }
}

function showTvAuthOverlay(reason?: string): void {
  authLocked = true;
  loginPending = false;
  tvAuthSubmit.disabled = false;
  tvAuthSubmit.textContent = 'Masuk';
  setTvAuthError(reason);

  tvUserBadge.classList.add('hidden');
  tvUserBadge.textContent = '';
  tvLogoutBtn.classList.add('hidden');

  tvAuthOverlay.classList.remove('hidden');
  setBackgroundInert(true);
  setTimeout(() => tvMagicInput.focus(), 40);
}

function hideTvAuthOverlay(user: AuthUserInfo): void {
  authLocked = false;
  loginPending = false;
  tvAuthSubmit.disabled = false;
  tvAuthSubmit.textContent = 'Masuk';
  tvMagicInput.value = '';
  setTvAuthError();

  tvAuthOverlay.classList.add('hidden');
  setBackgroundInert(false);

  const label = user.name || user.phone;
  tvUserBadge.textContent = label;
  tvUserBadge.title = user.name ? `${user.name} (${user.phone})` : user.phone;
  tvUserBadge.classList.remove('hidden');
  tvLogoutBtn.classList.remove('hidden');
  void startTvStandbyMic();
  setTimeout(() => btnMic.focus(), 40);
}

function updateClock(): void {
  const now = new Date();
  clockTime.textContent = now.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  clockDate.textContent = now.toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}
updateClock();
setInterval(updateClock, 15000);

const stage = new OlinAvatarStage({
  container: stageEl,
  modelUrl: './models/OLIN-2D-v19.vrm',
  transparent: true,
  zoom: 'full',
  onLoaded: () => {
    stateBadge.textContent = 'IDLE';
  },
  onSpeechEnd: () => {
    lastSpeechEndAt = Date.now();
    tvCompanionState = 'idle';
    stateBadge.textContent = 'IDLE';
    if (isFloatingMode) {
      clearTimeout(floatingSubTimer);
      floatingSubTimer = window.setTimeout(() => {
        floatingSubtitle.classList.add('hidden');
      }, 2500);
    }
  },
});

function setTvFollowUpWindow(active: boolean, expiresInMs = 20000): void {
  clearTimeout(followUpTimer);
  followUpActive = active;
  floatingMicDot.classList.toggle('followup', active);
  if (active && expiresInMs > 0) {
    followUpTimer = window.setTimeout(() => {
      followUpActive = false;
      floatingMicDot.classList.remove('followup');
    }, expiresInMs);
  }
}

async function startPcmStandbyMic(): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    const audioCtx = new AudioContext({ sampleRate: 16000 });
    const src = audioCtx.createMediaStreamSource(stream);
    const proc = audioCtx.createScriptProcessor(1024, 1, 1);
    const chunks: Float32Array[] = [];
    let speaking = false;
    let silenceFrames = 0;

    proc.onaudioprocess = (ev) => {
      if (authLocked || tvCompanionState === 'speaking') return;
      const input = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / input.length);

      if (rms > 0.022) {
        if (!speaking) {
          speaking = true;
          floatingMicDot.classList.add('hearing');
        }
        silenceFrames = 0;
        chunks.push(new Float32Array(input));
      } else if (speaking) {
        chunks.push(new Float32Array(input));
        silenceFrames++;
        if (silenceFrames >= 12) {
          speaking = false;
          floatingMicDot.classList.remove('hearing');
          const total = chunks.reduce((acc, c) => acc + c.length, 0);
          const merged = new Float32Array(total);
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.length;
          }
          chunks.length = 0;
          if (merged.length < 4000) return;
          const skipWakeWord = followUpActive;
          if (!skipWakeWord && !onDeviceWakeWord.matches(merged).matched) return;
          const base64 = encodeFloat32Wav16kBase64(merged);
          if (base64) {
            gateway.wake('wakeword');
            gateway.sendAudio(base64, 'audio/wav', true, !skipWakeWord);
          }
        }
      }
    };

    src.connect(proc);
    proc.connect(audioCtx.destination);
    floatingMicDot.classList.remove('hidden');
  } catch {
    // Mic permission or hardware unavailable
  }
}

async function startTvStandbyMic(): Promise<void> {
  if (standbyVad || standbyStarting || authLocked) return;
  if (!navigator.mediaDevices?.getUserMedia) return;
  standbyStarting = true;
  let bargeInTriggered = false;
  try {
    standbyVad = await MicVAD.new({
      baseAssetPath: './vad/',
      onnxWASMBasePath: './vad/',
      model: 'v5',
      ortConfig: (ort: any) => {
        if (ort?.env?.wasm) {
          ort.env.wasm.numThreads = 1;
          ort.env.wasm.proxy = false;
        }
      },
      preSpeechPadMs: 450,
      redemptionMs: 750,
      minSpeechMs: 160,
      positiveSpeechThreshold: 0.6,
      negativeSpeechThreshold: 0.4,
      getStream: async () =>
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        }),
      onSpeechStart: () => {
        if (authLocked || tvCompanionState === 'speaking') return;
        floatingMicDot.classList.add('hearing');
      },
      onSpeechRealStart: () => {
        if (authLocked) return;
        if (tvCompanionState === 'speaking') {
          bargeInTriggered = true;
          stage.stopSpeaking(false);
          tvCompanionState = 'listening';
          gateway.interrupt();
          setTvFollowUpWindow(true, 20000);
          floatingMicDot.classList.add('hearing');
        }
      },
      onSpeechEnd: (audio: Float32Array) => {
        floatingMicDot.classList.remove('hearing');
        const wasBargeIn = bargeInTriggered;
        bargeInTriggered = false;
        if (authLocked) return;
        if ((tvCompanionState === 'speaking' || Date.now() - lastSpeechEndAt < 1200) && !wasBargeIn) return;
        if (audio.length < 4000) return;

        const skipWakeWord = followUpActive || wasBargeIn;
        if (!skipWakeWord) {
          const wakeCheck = onDeviceWakeWord.matches(audio);
          if (!wakeCheck.matched) return;
        }
        const base64 = encodeFloat32Wav16kBase64(audio);
        if (base64) {
          gateway.wake('wakeword');
          gateway.sendAudio(base64, 'audio/wav', true, !skipWakeWord);
        }
      },
    });
    standbyVad.start();
    floatingMicDot.classList.remove('hidden');
  } catch {
    standbyVad = null;
    await startPcmStandbyMic();
  } finally {
    standbyStarting = false;
  }
}

const gateway = new OlinGatewayClient({
  url: wsUrl,
  platform: 'tv',
  deviceId: 'android-tv-01',
  authToken: tvSessionToken,
  onStatusChange: (connected) => {
    isConnected = connected;
    connBadge.textContent = connected ? 'OLINe Gateway: Terhubung' : 'OLINe Gateway: Offline';
    connBadge.className = `badge ${connected ? 'online' : 'offline'}`;
    if (!connected && loginPending) {
      loginPending = false;
      tvAuthSubmit.disabled = false;
      tvAuthSubmit.textContent = 'Masuk';
    }
  },
  onMessage: (msg: OutboundMessage) => {
    if (msg.type === 'auth_required') {
      showTvAuthOverlay(msg.payload.reason);
    } else if (msg.type === 'auth_ok') {
      tvSessionToken = msg.payload.sessionToken;
      localStorage.setItem(TV_SESSION_TOKEN_KEY, msg.payload.sessionToken);
      gateway.setAuthToken(msg.payload.sessionToken);
      hideTvAuthOverlay(msg.payload.user);
    } else if (msg.type === 'state') {
      tvCompanionState = msg.payload.state;
      stage.setState(msg.payload.state);
      stateBadge.textContent = msg.payload.state.toUpperCase();
      floatingThought.classList.toggle('hidden', msg.payload.state !== 'thinking');
    } else if (msg.type === 'wake_window') {
      setTvFollowUpWindow(msg.payload.active, msg.payload.expiresInMs);
    } else if (msg.type === 'tv_widget') {
      applyTvWidget(msg.payload.title, msg.payload.body);
    } else if (msg.type === 'tv_action') {
      window.OlinTvBridge?.executeTvAction?.(msg.payload.action, msg.payload.query);
    } else if (msg.type === 'expression') {
      stage.setEmotion(msg.payload.emotion);
    } else if (msg.type === 'stt_final') {
      subtitleBox.textContent = `Anda: "${msg.payload.text}"`;
      appendLyricLine('user', msg.payload.text);
    } else if (msg.type === 'assistant_text') {
      subtitleBox.textContent = msg.payload.text;
      appendLyricLine('assistant', msg.payload.text);
      if (isFloatingMode && msg.payload.text.trim()) {
        clearTimeout(floatingSubTimer);
        floatingSubtitle.textContent = msg.payload.text;
        floatingSubtitle.classList.remove('hidden');
      }
    } else if (msg.type === 'tts_chunk') {
      void stage.speak({
        text: msg.payload.text,
        audioBase64: msg.payload.audioBase64,
        mimeType: msg.payload.mimeType,
        cues: msg.payload.cues,
        durationSec: msg.payload.durationSec,
      });
    }
  },
});

promptForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (authLocked) return;
  const text = promptInput.value.trim();
  if (!text) return;
  promptInput.value = '';
  gateway.sendText(text);
});

tvMagicInput.addEventListener('input', () => {
  const start = tvMagicInput.selectionStart;
  const end = tvMagicInput.selectionEnd;
  const upper = tvMagicInput.value.toUpperCase();
  if (tvMagicInput.value !== upper) {
    tvMagicInput.value = upper;
    if (start !== null && end !== null) {
      tvMagicInput.setSelectionRange(start, end);
    }
  }
  if (!tvAuthError.classList.contains('hidden')) {
    setTvAuthError();
  }
});

tvMagicInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    tvAuthSubmit.focus();
  }
});

tvAuthSubmit.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    tvMagicInput.focus();
  }
});

tvAuthForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (loginPending) return;
  const code = tvMagicInput.value.trim().toUpperCase();
  tvMagicInput.value = code;
  if (!code) {
    setTvAuthError('Masukkan Magic Code terlebih dahulu.');
    tvMagicInput.focus();
    return;
  }
  if (!isConnected) {
    setTvAuthError('Gateway belum terhubung. Periksa koneksi lalu coba lagi.');
    return;
  }
  setTvAuthError();
  loginPending = true;
  tvAuthSubmit.disabled = true;
  tvAuthSubmit.textContent = 'Memeriksa...';
  gateway.redeemMagicCode(code);
});

tvLogoutBtn.addEventListener('click', async () => {
  const tokenToRevoke = tvSessionToken;
  tvLogoutBtn.disabled = true;
  try {
    if (tokenToRevoke) {
      await fetch(`${apiBaseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenToRevoke}`,
        },
      });
    }
  } catch {
    // Ignore network failure on logout and clear local session anyway.
  } finally {
    tvSessionToken = undefined;
    localStorage.removeItem(TV_SESSION_TOKEN_KEY);
    gateway.setAuthToken(undefined);
    tvLogoutBtn.disabled = false;
    showTvAuthOverlay();
  }
});

function triggerVoiceOrWake(): void {
  gateway.wake('dpad');
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) {
    promptInput.focus();
    subtitleBox.textContent = 'OLIN siap mendengarkan. Silakan ketik atau ucapkan pertanyaan Anda...';
    return;
  }
  const rec = new SR();
  rec.lang = 'id-ID';
  rec.interimResults = false;
  rec.onresult = (ev: any) => {
    const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
    if (transcript) gateway.sendText(transcript);
  };
  rec.onerror = () => {
    promptInput.focus();
  };
  rec.start();
}

btnMic.addEventListener('click', triggerVoiceOrWake);

// Centered OLINe stays centered in the left panel; D-Pad Size & Move control Floating OLINe preview.
stageEl.style.transform = '';

document.getElementById('tv-size-minus')?.addEventListener('click', () => {
  window.OlinTvBridge?.resizeOverlay(-15);
});
document.getElementById('tv-size-plus')?.addEventListener('click', () => {
  window.OlinTvBridge?.resizeOverlay(15);
});
document.getElementById('tv-move-left')?.addEventListener('click', () => {
  window.OlinTvBridge?.moveOverlay(-25, 0);
});
document.getElementById('tv-move-right')?.addEventListener('click', () => {
  window.OlinTvBridge?.moveOverlay(25, 0);
});
document.getElementById('tv-move-up')?.addEventListener('click', () => {
  window.OlinTvBridge?.moveOverlay(0, -25);
});
document.getElementById('tv-move-down')?.addEventListener('click', () => {
  window.OlinTvBridge?.moveOverlay(0, 25);
});
document.getElementById('tv-reset-pos')?.addEventListener('click', () => {
  window.OlinTvBridge?.resetOverlay();
});

const tvFloatingToggle = document.getElementById('tv-floating-toggle') as HTMLButtonElement | null;
if (tvFloatingToggle && window.OlinTvBridge?.isFloatingEnabled && window.OlinTvBridge?.setFloatingEnabled) {
  tvFloatingToggle.classList.remove('hidden');
  const syncFloatingBtn = () => {
    const enabled = window.OlinTvBridge?.isFloatingEnabled?.() ?? true;
    tvFloatingToggle.textContent = enabled ? 'Floating: ON' : 'Floating: OFF';
  };
  syncFloatingBtn();
  tvFloatingToggle.addEventListener('click', () => {
    const current = window.OlinTvBridge?.isFloatingEnabled?.() ?? true;
    window.OlinTvBridge?.setFloatingEnabled?.(!current);
    syncFloatingBtn();
  });
}

function applyTvWidget(title: string, body: string): void {
  const cleanTitle = title.trim() || DEFAULT_WIDGET_TITLE;
  const cleanBody = body.trim() || DEFAULT_WIDGET_BODY;
  widgetTitleEl.textContent = cleanTitle;
  dailyTipEl.textContent = cleanBody;
  localStorage.setItem(TV_WIDGET_STORAGE_KEY, JSON.stringify({ title: cleanTitle, body: cleanBody }));
}

try {
  const savedWidget = localStorage.getItem(TV_WIDGET_STORAGE_KEY);
  if (savedWidget) {
    const parsed = JSON.parse(savedWidget) as { title?: string; body?: string };
    if (parsed.title || parsed.body) {
      applyTvWidget(parsed.title || DEFAULT_WIDGET_TITLE, parsed.body || DEFAULT_WIDGET_BODY);
    }
  }
} catch {
  // Ignore malformed widget storage
}

tvWidgetEditBtn?.addEventListener('click', () => {
  tvWidgetTitleInput.value = widgetTitleEl.textContent || DEFAULT_WIDGET_TITLE;
  tvWidgetBodyInput.value = dailyTipEl.textContent || DEFAULT_WIDGET_BODY;
  tvWidgetModal.classList.remove('hidden');
  setTimeout(() => tvWidgetTitleInput.focus(), 40);
});

tvWidgetCancelBtn?.addEventListener('click', () => {
  tvWidgetModal.classList.add('hidden');
});

tvWidgetDefaultBtn?.addEventListener('click', () => {
  applyTvWidget(DEFAULT_WIDGET_TITLE, DEFAULT_WIDGET_BODY);
  tvWidgetModal.classList.add('hidden');
});

tvWidgetAskBtn?.addEventListener('click', () => {
  tvWidgetModal.classList.add('hidden');
  if (!authLocked && isConnected) {
    gateway.sendText('Tampilkan di widget ringkasan info hari ini untuk layar TV POSDIGI (1-2 kalimat padat).');
  }
});

tvWidgetForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  applyTvWidget(tvWidgetTitleInput.value, tvWidgetBodyInput.value);
  tvWidgetModal.classList.add('hidden');
});

let tvCalibrating = false;
function refreshTvWakeCalUi(): void {
  const count = onDeviceWakeWord.getTemplateCount();
  if (count >= 2) {
    tvWakeCalBtn.textContent = `Wake "Olin" (${count}/3 ✓)`;
    tvWakeResetBtn.classList.remove('hidden');
  } else {
    tvWakeCalBtn.textContent = 'Kalibrasi "Olin"';
    tvWakeResetBtn.classList.add('hidden');
  }
}
refreshTvWakeCalUi();

tvWakeResetBtn?.addEventListener('click', () => {
  onDeviceWakeWord.reset();
  refreshTvWakeCalUi();
  appendLyricLine('assistant', 'Kalibrasi suara **"Olin"** di-reset.');
});

tvWakeCalBtn?.addEventListener('click', async () => {
  if (tvCalibrating || !navigator.mediaDevices?.getUserMedia) return;
  tvCalibrating = true;
  tvWakeCalBtn.textContent = 'Ucapkan "Olin" (1/3)...';
  appendLyricLine('assistant', 'Kalibrasi suara aktif — ucapkan **"Olin"** 3 kali dengan jelas (1/3)...');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const audioCtx = new AudioContext({ sampleRate: 16000 });
    const src = audioCtx.createMediaStreamSource(stream);
    const proc = audioCtx.createScriptProcessor(1024, 1, 1);
    const chunks: Float32Array[] = [];
    let speaking = false;
    let silenceFrames = 0;

    const finishCal = () => {
      tvCalibrating = false;
      proc.disconnect();
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void audioCtx.close();
      refreshTvWakeCalUi();
    };

    const timer = window.setTimeout(() => {
      if (tvCalibrating) {
        finishCal();
        appendLyricLine('assistant', 'Waktu kalibrasi suara habis.');
      }
    }, 25000);

    proc.onaudioprocess = (ev) => {
      if (!tvCalibrating) return;
      const input = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / input.length);
      if (rms > 0.022) {
        speaking = true;
        silenceFrames = 0;
        chunks.push(new Float32Array(input));
      } else if (speaking) {
        chunks.push(new Float32Array(input));
        silenceFrames++;
        if (silenceFrames >= 10) {
          speaking = false;
          const total = chunks.reduce((a, c) => a + c.length, 0);
          const merged = new Float32Array(total);
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.length;
          }
          chunks.length = 0;
          if (onDeviceWakeWord.learnFromAudio(merged)) {
            const count = onDeviceWakeWord.getTemplateCount();
            if (count >= 3) {
              clearTimeout(timer);
              finishCal();
              appendLyricLine('assistant', 'Kalibrasi **"Olin"** selesai (3/3) ✓');
            } else {
              tvWakeCalBtn.textContent = `Ucapkan "Olin" (${count + 1}/3)...`;
              appendLyricLine('assistant', `Sampel ${count}/3 tersimpan! Ucapkan **"Olin"** lagi (${count + 1}/3)...`);
            }
          }
        }
      }
    };
    src.connect(proc);
    proc.connect(audioCtx.destination);
  } catch {
    tvCalibrating = false;
    refreshTvWakeCalUi();
    appendLyricLine('assistant', 'Mikrofon tidak tersedia di perangkat TV.');
  }
});

document.getElementById('tv-check-update')?.addEventListener('click', () => {
  if (window.OlinTvBridge?.checkAppUpdate) {
    window.OlinTvBridge.checkAppUpdate();
  } else {
    subtitleBox.textContent = 'Buka https://olin-ai.asisten.umang.my.id/downloads/ untuk cek update.';
  }
});

window.addEventListener('keydown', (e) => {
  if (authLocked) return;
  if (e.key === 'MediaPlayPause' || (e.key === ' ' && document.activeElement === document.body)) {
    e.preventDefault();
    triggerVoiceOrWake();
  }
});
