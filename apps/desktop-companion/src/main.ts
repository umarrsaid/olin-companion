import './style.css';
import {
  OlinAvatarStage,
  OlinGatewayClient,
  type AuthUserInfo,
  type OutboundMessage,
} from '@oline/avatar-core';
import { formatOlinMessage } from './chat-format';
import { MicVAD } from '@ricky0123/vad-web';
import { OnDeviceWakeWord, encodeFloat32Wav16kBase64 } from './wake-word';

declare global {
  interface Window {
    olinDesktop?: {
      setUiState: (state: { menuOpen: boolean; bubbleOpen: boolean; notakerOpen?: boolean }) => void;
      moveBy: (dx: number, dy: number) => void;
      startDrag: () => void;
      endDrag: () => void;
      resizeBy: (deltaW: number) => void;
      setSizePreset: (width: number) => void;
      openContextMenu: () => void;
      hideWindow: () => void;
      quitApp?: () => void;
      confirmLogout?: () => Promise<boolean>;
      onToggleLiveMic: (cb: () => void) => void;
      onStopSpeaking?: (cb: () => void) => void;
      onDockSide: (cb: (side: 'left' | 'right') => void) => void;
      log: (tag: string, detail: string) => void;
      getPlatform: () => string;
      getVersion?: () => Promise<string>;
      checkUpdate?: () => Promise<{
        ok: boolean;
        currentVersion: string;
        latestVersion?: string;
        updateAvailable?: boolean;
        notes?: string;
        downloadUrl?: string;
      }>;
      openExternal?: (url: string) => void;
      openPermissionSettings?: (kind: 'mic' | 'screen-audio' | 'sound-mixer') => Promise<boolean>;
      installUpdate?: (url: string) => Promise<{ ok: boolean; path?: string; autoRestart?: boolean; error?: string }>;
      onUpdateProgress?: (cb: (pct: number) => void) => void;
      getSessionTokenSync?: () => string | null;
      setSessionToken?: (token: string | null) => void;
      notakerStartSession?: () => Promise<string>;
      notakerSaveSegment?: (payload: {
        meetingId: string;
        segId: string;
        speaker: string;
        base64: string;
      }) => Promise<boolean>;
      notakerMarkSynced?: (payload: {
        meetingId: string;
        segId: string;
        speaker: string;
        text: string;
      }) => Promise<boolean>;
      notakerListPending?: () => Promise<
        Array<{ meetingId: string; segId: string; speaker: 'Saya' | 'Peserta'; base64: string }>
      >;
      notakerFinishSession?: (meetingId: string) => Promise<{ pendingCount: number }>;
    };
  }
}

const petRoot = document.getElementById('pet-root')!;
const stageEl = document.getElementById('avatar-stage')!;
const bubbleEl = document.getElementById('bubble')!;
const bubbleScroll = document.getElementById('bubble-scroll')!;
const bubbleMessages = document.getElementById('bubble-messages')!;
const typingIndicator = document.getElementById('typing-indicator')!;
const bubbleForm = document.getElementById('bubble-form') as HTMLFormElement;
const chatInput = document.getElementById('chat-input') as HTMLInputElement;
const btnSend = document.getElementById('btn-send') as HTMLButtonElement;
const connDot = document.getElementById('conn-dot')!;
const authUserPill = document.getElementById('auth-user-pill')!;
const btnCloseBubble = document.getElementById('btn-close-bubble') as HTMLButtonElement;
const btnStopSpeaking = document.getElementById('btn-stop-speaking') as HTMLButtonElement;
const btnBubbleLogout = document.getElementById('btn-bubble-logout') as HTMLButtonElement;
const logoutConfirmCard = document.getElementById('logout-confirm-card')!;
const btnLogoutCancel = document.getElementById('btn-logout-cancel') as HTMLButtonElement;
const btnLogoutConfirm = document.getElementById('btn-logout-confirm') as HTMLButtonElement;
const standbyPill = document.getElementById('standby-pill') as HTMLButtonElement;
const thinkingPill = document.getElementById('thinking-pill')!;

const authLoginCard = document.getElementById('auth-login-card')!;
const authLoginForm = document.getElementById('auth-login-form') as HTMLFormElement;
const magicCodeInput = document.getElementById('magic-code-input') as HTMLInputElement;
const btnMagicLogin = document.getElementById('btn-magic-login') as HTMLButtonElement;
const authLoginError = document.getElementById('auth-login-error')!;

const assistiveMenu = document.getElementById('assistive-menu')!;
const menuLoginBtn = document.getElementById('menu-login') as HTMLButtonElement;
const menuQuitBtn = document.getElementById('menu-quit') as HTMLButtonElement;
const menuChatBtn = document.getElementById('menu-chat') as HTMLButtonElement;
const menuMicBtn = document.getElementById('menu-mic') as HTMLButtonElement;
const menuMicLabel = document.getElementById('menu-mic-label')!;
const menuWakeCalBtn = document.getElementById('menu-wake-cal') as HTMLButtonElement;
const menuWakeCalLabel = document.getElementById('menu-wake-cal-label')!;
const menuNotakerBtn = document.getElementById('menu-notaker') as HTMLButtonElement;
const menuNotakerLabel = document.getElementById('menu-notaker-label')!;
const menuUpdateBtn = document.getElementById('menu-update') as HTMLButtonElement;
const menuUpdateLabel = document.getElementById('menu-update-label')!;
const notakerPanel = document.getElementById('notaker-panel')!;
const notakerLyrics = document.getElementById('notaker-lyrics')!;
const notakerPermNotice = document.getElementById('notaker-perm-notice')!;
const notakerTimerEl = document.getElementById('notaker-timer')!;
const btnNotakerMom = document.getElementById('btn-notaker-mom') as HTMLButtonElement;
const btnNotakerCancel = document.getElementById('btn-notaker-cancel') as HTMLButtonElement;
const menuResizeBtn = document.getElementById('menu-resize') as HTMLButtonElement;
const resizeControls = document.getElementById('resize-controls')!;
const btnSizeMinus = document.getElementById('btn-size-minus') as HTMLButtonElement;
const btnSizePlus = document.getElementById('btn-size-plus') as HTMLButtonElement;
const menuMoveBtn = document.getElementById('menu-move') as HTMLButtonElement;
const moveControls = document.getElementById('move-controls')!;
const btnMoveUp = document.getElementById('btn-move-up') as HTMLButtonElement;
const btnMoveDown = document.getElementById('btn-move-down') as HTMLButtonElement;
const btnMoveLeft = document.getElementById('btn-move-left') as HTMLButtonElement;
const btnMoveRight = document.getElementById('btn-move-right') as HTMLButtonElement;

const SESSION_TOKEN_KEY = 'oline_session_token';
const DEFAULT_BRIDGE_API_BASE = 'https://companion.asisten.umang.my.id';
const DEFAULT_BRIDGE_WS_URL = 'wss://companion.asisten.umang.my.id/ws';
const BRIDGE_API_BASE = (
  localStorage.getItem('oline_bridge_api_base') ||
  (import.meta as any).env?.VITE_BRIDGE_API_BASE ||
  DEFAULT_BRIDGE_API_BASE
).replace(/\/$/, '');
const BRIDGE_WS_URL =
  localStorage.getItem('oline_bridge_ws_url') ||
  (import.meta as any).env?.VITE_BRIDGE_WS_URL ||
  DEFAULT_BRIDGE_WS_URL;

let menuOpen = false;
let bubbleOpen = false;
let notakerOpen = false;
let resizeOpen = false;
let moveOpen = false;
let bubbleAutoTimer = 0;
let liveMicActive = false;
let recognition: any = null;
let micStream: MediaStream | null = null;
let vadCtx: AudioContext | null = null;
let vadProcessor: ScriptProcessorNode | null = null;
let vadGain: GainNode | null = null;
let silenceTimer = 0;
let maxUtteranceTimer = 0;
let followUpTimer = 0;

const STANDBY_IDLE_TITLE = 'Standby Mic Aktif — Ucapkan "Olin" untuk berbicara';
const STANDBY_FOLLOWUP_TITLE = 'Mode Percakapan Aktif (20d) — Bicara langsung tanpa "Olin"';

let followUpActive = false;
const onDeviceWakeWord = new OnDeviceWakeWord();
let lastPendingWakeAudio: Float32Array | null = null;
let sileroVad: MicVAD | null = null;

function setFollowUpWindow(active: boolean, expiresInMs = 0): void {
  clearTimeout(followUpTimer);
  followUpTimer = 0;
  followUpActive = active;
  if (active) {
    standbyPill.classList.add('followup');
    standbyPill.title = STANDBY_FOLLOWUP_TITLE;
    standbyPill.setAttribute('aria-label', STANDBY_FOLLOWUP_TITLE);
    if (expiresInMs > 0) {
      followUpTimer = window.setTimeout(() => {
        setFollowUpWindow(false);
      }, expiresInMs);
    }
  } else {
    standbyPill.classList.remove('followup');
    standbyPill.title = STANDBY_IDLE_TITLE;
    standbyPill.setAttribute('aria-label', STANDBY_IDLE_TITLE);
  }
}

function loadPersistedSessionToken(): string | undefined {
  const desktopToken = window.olinDesktop?.getSessionTokenSync?.()?.trim();
  const localToken = localStorage.getItem(SESSION_TOKEN_KEY)?.trim();
  const resolved = desktopToken || localToken || undefined;
  if (resolved) {
    if (!localToken) localStorage.setItem(SESSION_TOKEN_KEY, resolved);
    if (!desktopToken) window.olinDesktop?.setSessionToken?.(resolved);
  }
  return resolved;
}

function persistSessionToken(token: string | undefined): void {
  sessionToken = token;
  if (token) {
    localStorage.setItem(SESSION_TOKEN_KEY, token);
    window.olinDesktop?.setSessionToken?.(token);
  } else {
    localStorage.removeItem(SESSION_TOKEN_KEY);
    window.olinDesktop?.setSessionToken?.(null);
  }
}

let sessionToken: string | undefined = loadPersistedSessionToken();
let currentUser: AuthUserInfo | null = null;
let authLocked = false;
let isConnected = false;
let loginPending = false;
let justRedeemedMagicCode = false;
let autoMicStarted = false;

function syncUiState(): void {
  window.olinDesktop?.setUiState({ menuOpen, bubbleOpen, notakerOpen });
}

let isProcessing = false;
let companionState: 'idle' | 'listening' | 'thinking' | 'speaking' = 'idle';
let lastSpeechEndAt = 0;

function setProcessing(active: boolean): void {
  isProcessing = active;
  typingIndicator.classList.toggle('hidden', !active);
  thinkingPill.classList.toggle('hidden', !active);
  btnSend.disabled = active;
  if (active) {
    bubbleScroll.scrollTop = bubbleScroll.scrollHeight;
  }
}

function appendPermissionNotice(kind: 'mic' | 'screen-audio' | 'stereo-mix'): void {
  const isMac = window.olinDesktop?.getPlatform() === 'darwin';
  const isWin = window.olinDesktop?.getPlatform() === 'win32';

  let title = '';
  let steps = '';
  const buttons: Array<{ label: string; target: 'mic' | 'screen-audio' | 'sound-mixer'; accent?: boolean }> = [];

  if (kind === 'stereo-mix') {
    title = 'Input mic masih mengarah ke Stereo Mix';
    steps = '1) Buka Volume Mixer Windows<br>2) Ubah <b>Input device</b> OLINe ke <b>Microphone</b> (bukan Stereo Mix).';
    buttons.push({ label: 'Buka Volume Mixer', target: 'sound-mixer', accent: true });
    buttons.push({ label: 'Cek Izin Mic', target: 'mic' });
  } else if (kind === 'mic') {
    title = 'Izin Mikrofon Belum Aktif';
    if (isMac) {
      steps = '1) Buka <b>Privacy &amp; Security → Microphone</b><br>2) Aktifkan <b>OLINe Assistant</b>, lalu restart app.';
    } else if (isWin) {
      steps = '1) Aktifkan <b>Let desktop apps access your microphone</b><br>2) Di <b>Volume Mixer</b>, pastikan Input device = <b>Microphone</b>.';
      buttons.push({ label: 'Buka Volume Mixer', target: 'sound-mixer' });
    } else {
      steps = 'Pastikan izin mikrofon dan perangkat input audio di sistem Anda aktif.';
    }
    buttons.unshift({ label: 'Buka Pengaturan Mic', target: 'mic', accent: true });
  } else {
    title = 'Audio Rapat (GMeet/Zoom) Tidak Terdeteksi';
    if (isMac) {
      steps = '1) Buka <b>Screen &amp; System Audio Recording</b><br>2) Aktifkan <b>OLINe Assistant</b>, lalu restart app.';
      buttons.push({ label: 'Buka Izin Screen & Audio', target: 'screen-audio', accent: true });
    } else if (isWin) {
      steps = '1) Pastikan speaker/output audio aktif<br>2) Cek pengaturan Sound Windows jika suara peserta tidak masuk.';
      buttons.push({ label: 'Buka Pengaturan Sound', target: 'screen-audio', accent: true });
    } else {
      steps = 'Pastikan sistem mendukung audio loopback untuk menangkap suara peserta rapat.';
    }
  }

  const row = document.createElement('div');
  row.className = 'msg-row olin';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.innerHTML = `<strong>${title}</strong><br>${steps}`;

  if (window.olinDesktop?.openPermissionSettings && buttons.length > 0) {
    const actions = document.createElement('div');
    actions.className = 'perm-notice-actions';
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `perm-action-btn ${b.accent ? 'accent' : ''}`;
      btn.textContent = b.label;
      btn.addEventListener('click', () => {
        void window.olinDesktop?.openPermissionSettings?.(b.target);
      });
      actions.appendChild(btn);
    }
    bubble.appendChild(actions);
  }

  row.appendChild(bubble);
  bubbleScroll.appendChild(row);
  bubbleScroll.scrollTop = bubbleScroll.scrollHeight;
}

function showNotakerPermissionNotice(kind: 'mic' | 'screen-audio'): void {
  const isMac = window.olinDesktop?.getPlatform() === 'darwin';
  const isWin = window.olinDesktop?.getPlatform() === 'win32';
  notakerPermNotice.innerHTML = '';

  const text = document.createElement('div');
  if (kind === 'mic') {
    text.innerHTML = isMac
      ? '<b>Mic tidak aktif.</b> Aktifkan OLINe di <i>Privacy → Microphone</i> lalu restart.'
      : '<b>Mic tidak aktif.</b> Cek izin Microphone &amp; Volume Mixer (hindari Stereo Mix).';
  } else {
    text.innerHTML = isMac
      ? '<b>Audio rapat tidak terdeteksi.</b> Aktifkan OLINe di <i>Screen &amp; System Audio Recording</i> lalu restart.'
      : '<b>Audio rapat tidak terdeteksi.</b> Pastikan audio output aktif di Sound Windows.';
  }
  notakerPermNotice.appendChild(text);

  if (window.olinDesktop?.openPermissionSettings && (isMac || isWin)) {
    const actions = document.createElement('div');
    actions.className = 'perm-notice-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'perm-action-btn accent';
    btn.textContent = kind === 'mic' ? 'Buka Pengaturan Mic' : isMac ? 'Buka Izin Screen & Audio' : 'Buka Pengaturan Sound';
    btn.addEventListener('click', () => {
      void window.olinDesktop?.openPermissionSettings?.(kind);
    });
    actions.appendChild(btn);
    notakerPermNotice.appendChild(actions);
  }
  notakerPermNotice.classList.remove('hidden');
}

function appendMessage(role: 'user' | 'olin', text: string): void {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  if (role === 'olin') {
    div.innerHTML = formatOlinMessage(text);
  } else {
    div.textContent = text;
  }
  bubbleMessages.appendChild(div);
  while (bubbleMessages.children.length > 10) {
    bubbleMessages.removeChild(bubbleMessages.firstChild!);
  }
  bubbleScroll.scrollTop = bubbleScroll.scrollHeight;
}

function openMenu(): void {
  menuOpen = true;
  assistiveMenu.classList.remove('hidden');
  syncUiState();
}

function closeMenu(): void {
  menuOpen = false;
  resizeOpen = false;
  moveOpen = false;
  assistiveMenu.classList.add('hidden');
  resizeControls.classList.add('hidden');
  moveControls.classList.add('hidden');
  menuResizeBtn.classList.remove('active');
  menuMoveBtn.classList.remove('active');
  syncUiState();
}

function openBubble(focusInput = false, autoHideMs = 0): void {
  bubbleOpen = true;
  bubbleEl.classList.remove('hidden');
  menuChatBtn.classList.add('active');
  closeMenu();
  syncUiState();
  clearTimeout(bubbleAutoTimer);
  if (focusInput) {
    setTimeout(() => {
      if (authLocked) magicCodeInput.focus();
      else chatInput.focus();
    }, 40);
  }
  if (autoHideMs > 0 && !authLocked) {
    bubbleAutoTimer = window.setTimeout(() => closeBubble(), autoHideMs);
  }
}

function closeBubble(): void {
  bubbleOpen = false;
  bubbleEl.classList.add('hidden');
  menuChatBtn.classList.remove('active');
  clearTimeout(bubbleAutoTimer);
  syncUiState();
}

function companionLog(tag: string, detail: string): void {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [${tag}] ${detail}`);
  window.olinDesktop?.log(tag, detail);
}

const stage = new OlinAvatarStage({
  container: stageEl,
  modelUrl: './models/OLIN-2D-v19.vrm',
  transparent: true,
  zoom: 'full',
  onSpeechEnd: () => {
    lastSpeechEndAt = Date.now();
    companionState = 'idle';
    stage.setEmotion('neutral');
    if (followUpActive) {
      setFollowUpWindow(true, 20000);
    }
    companionLog('SPEECH_END', `followUpActive=${followUpActive}`);
  },
});

function setAuthError(message?: string): void {
  if (message) {
    authLoginError.textContent = message;
    authLoginError.classList.remove('hidden');
    magicCodeInput.setAttribute('aria-invalid', 'true');
  } else {
    authLoginError.textContent = '';
    authLoginError.classList.add('hidden');
    magicCodeInput.removeAttribute('aria-invalid');
  }
}

function showAuthLockedUi(reason?: string): void {
  authLocked = true;
  loginPending = false;
  currentUser = null;
  setProcessing(false);
  if (liveMicActive) {
    stopLiveMic();
  }

  btnMagicLogin.disabled = false;
  btnMagicLogin.textContent = 'Masuk';
  setAuthError(reason);

  authUserPill.classList.add('hidden');
  authUserPill.textContent = '';
  btnBubbleLogout.classList.add('hidden');
  logoutConfirmCard.classList.add('hidden');
  menuLoginBtn.classList.remove('hidden');

  bubbleScroll.classList.add('hidden');
  bubbleForm.classList.add('hidden');
  authLoginCard.classList.remove('hidden');
}

function getNickname(user: AuthUserInfo): string {
  const cleaned = (user.name || '').replace(/\s*\([^)]*\)/g, '').trim();
  return cleaned || user.phone;
}

function showAuthenticatedUi(user: AuthUserInfo): void {
  authLocked = false;
  loginPending = false;
  currentUser = user;

  btnMagicLogin.disabled = false;
  btnMagicLogin.textContent = 'Masuk';
  magicCodeInput.value = '';
  setAuthError();

  authLoginCard.classList.add('hidden');
  bubbleScroll.classList.remove('hidden');
  bubbleForm.classList.remove('hidden');

  const nickname = getNickname(user);
  authUserPill.textContent = nickname;
  authUserPill.title = nickname;
  authUserPill.classList.remove('hidden');
  btnBubbleLogout.classList.remove('hidden');
  logoutConfirmCard.classList.add('hidden');
  menuLoginBtn.classList.add('hidden');
}

const gateway = new OlinGatewayClient({
  url: BRIDGE_WS_URL,
  platform: 'desktop',
  deviceId: `desktop-${window.olinDesktop?.getPlatform() || 'web'}`,
  authToken: sessionToken,
  onStatusChange: (connected) => {
    isConnected = connected;
    connDot.className = `conn-dot ${connected ? 'online' : 'offline'}`;
    if (!connected && isProcessing) {
      setProcessing(false);
    }
    if (!connected && loginPending) {
      loginPending = false;
      btnMagicLogin.disabled = false;
      btnMagicLogin.textContent = 'Masuk';
    }
    if (!connected) {
      setFollowUpWindow(false);
    }
  },
  onMessage: (msg: OutboundMessage) => {
    if (msg.type === 'auth_required') {
      justRedeemedMagicCode = false;
      showAuthLockedUi(msg.payload.reason);
      openBubble(true, 0);
    } else if (msg.type === 'auth_ok') {
      persistSessionToken(msg.payload.sessionToken);
      gateway.setAuthToken(msg.payload.sessionToken);
      showAuthenticatedUi(msg.payload.user);
      if (!autoMicStarted && !liveMicActive && !notakerActive && window.olinDesktop) {
        autoMicStarted = true;
        void toggleLiveMic();
      }
      void syncPendingNotakerSegments();
      if (justRedeemedMagicCode) {
        justRedeemedMagicCode = false;
        const nickname = getNickname(msg.payload.user);
        stage.setEmotion('greeting');
        appendMessage(
          'olin',
          `Halo **${nickname}**! Magic Code berhasil diverifikasi. Selamat datang di **OLINe** — konteks percakapan Anda kini tersambung dengan WhatsApp.`,
        );
        openBubble(true, 0);
      }
    } else if (msg.type === 'state') {
      companionState = msg.payload.state;
      stage.setState(msg.payload.state);
      btnStopSpeaking.classList.toggle('hidden', msg.payload.state !== 'speaking');
      if (msg.payload.state === 'thinking') {
        setProcessing(true);
      } else if ((msg.payload.state === 'idle' || msg.payload.state === 'speaking') && isProcessing) {
        setProcessing(false);
      }
    } else if (msg.type === 'expression') {
      stage.setEmotion(msg.payload.emotion);
    } else if (msg.type === 'stt_final') {
      companionLog('STT_FINAL', msg.payload.text);
      appendMessage('user', msg.payload.text);
      setProcessing(true);
      openBubble(false, 0);
    } else if (msg.type === 'assistant_text') {
      companionLog('ASSISTANT_TEXT', msg.payload.text.slice(0, 80));
      setProcessing(false);
      appendMessage('olin', msg.payload.text);
      openBubble(false, liveMicActive ? 8000 : 0);
    } else if (msg.type === 'tts_chunk') {
      companionLog(
        'TTS_CHUNK',
        `bytes=${msg.payload.audioBase64?.length ?? 0} isFinal=${String(msg.payload.isFinal)}`,
      );
      btnStopSpeaking.classList.remove('hidden');
      void stage.speak({
        text: msg.payload.text,
        audioBase64: msg.payload.audioBase64,
        mimeType: msg.payload.mimeType,
        cues: msg.payload.cues,
        durationSec: msg.payload.durationSec,
        isFinal: msg.payload.isFinal,
      });
    } else if (msg.type === 'wake_window') {
      companionLog(
        'WAKE_WINDOW',
        `active=${msg.payload.active} expiresInMs=${msg.payload.expiresInMs}`,
      );
      if (msg.payload.active && lastPendingWakeAudio && !onDeviceWakeWord.hasTemplates()) {
        onDeviceWakeWord.learnFromAudio(lastPendingWakeAudio);
      }
      lastPendingWakeAudio = null;
      setFollowUpWindow(msg.payload.active, msg.payload.expiresInMs);
    }
  },
});

function setLiveMicUi(active: boolean): void {
  liveMicActive = active;
  menuMicBtn.classList.toggle('active', active);
  menuMicLabel.textContent = active ? 'Mic: Live' : 'Standby Mic';
  standbyPill.classList.toggle('hidden', !active);
  if (active) {
    if (!standbyPill.classList.contains('followup')) {
      standbyPill.title = STANDBY_IDLE_TITLE;
      standbyPill.setAttribute('aria-label', STANDBY_IDLE_TITLE);
    }
  } else {
    standbyPill.classList.remove('hearing');
    setFollowUpWindow(false);
  }
}

function stopLiveMic(): void {
  setLiveMicUi(false);
  clearTimeout(silenceTimer);
  clearTimeout(maxUtteranceTimer);
  if (sileroVad) {
    void sileroVad.destroy().catch(() => {});
    sileroVad = null;
  }
  lastPendingWakeAudio = null;
  try {
    vadProcessor?.disconnect();
    vadGain?.disconnect();
  } catch {
    // Ignore
  }
  vadProcessor = null;
  vadGain = null;
  if (vadCtx) {
    void vadCtx.close().catch(() => {});
    vadCtx = null;
  }
  try {
    recognition?.stop();
  } catch {
    // Ignore
  }
  recognition = null;
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
}

function downsampleTo16k(input: Float32Array, inputRate: number): Int16Array {
  const targetRate = 16000;
  if (inputRate <= targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
    }
    const avg = sum / Math.max(1, end - start);
    const s = Math.max(-1, Math.min(1, avg));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function encodeWav16kBase64(chunks: Int16Array[]): string {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const byteLen = totalSamples * 2;
  const buf = new ArrayBuffer(44 + byteLen);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + byteLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, byteLen, true);

  let offset = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      view.setInt16(offset, c[i], true);
      offset += 2;
    }
  }

  const bytes = new Uint8Array(buf);
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function startElectronVadLoop(stream: MediaStream): void {
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  vadCtx = new AudioCtx();
  const source = vadCtx.createMediaStreamSource(stream);
  const processor = vadCtx.createScriptProcessor(2048, 1, 1);
  const silentGain = vadCtx.createGain();
  silentGain.gain.value = 0;

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(vadCtx.destination);
  vadProcessor = processor;
  vadGain = silentGain;

  const PRE_ROLL_MAX_CHUNKS = 14; // ~600ms pre-speech buffer at 48kHz/2048
  const preRollRing: Int16Array[] = [];
  let utteranceChunks: Int16Array[] = [];
  let speakingNow = false;
  let speechStartAt = 0;
  let loudFrames = 0;

  const finishUtterance = () => {
    clearTimeout(silenceTimer);
    clearTimeout(maxUtteranceTimer);
    if (!speakingNow) return;
    speakingNow = false;
    standbyPill.classList.remove('hearing');

    const durationMs = Date.now() - speechStartAt;
    const captured = utteranceChunks;
    utteranceChunks = [];
    if (!liveMicActive || durationMs < 350 || captured.length === 0) return;

    const base64 = encodeWav16kBase64(captured);
    if (base64) {
      gateway.wake('wakeword');
      gateway.sendAudio(base64, 'audio/wav', true, true);
    }
  };

  const beginUtterance = () => {
    if (!liveMicActive || speakingNow || isProcessing || companionState === 'speaking') return;
    speakingNow = true;
    speechStartAt = Date.now();
    utteranceChunks = [...preRollRing];
    preRollRing.length = 0;
    standbyPill.classList.add('hearing');
    maxUtteranceTimer = window.setTimeout(finishUtterance, 10000);
  };

  processor.onaudioprocess = (ev) => {
    if (!liveMicActive || !vadCtx) return;
    if (isProcessing || companionState === 'speaking') {
      if (speakingNow) finishUtterance();
      preRollRing.length = 0;
      loudFrames = 0;
      return;
    }

    const input = ev.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
      sum += input[i] * input[i];
    }
    const rms = Math.sqrt(sum / input.length);
    const pcm16 = downsampleTo16k(input, vadCtx.sampleRate);

    if (speakingNow) {
      utteranceChunks.push(pcm16);
    } else {
      preRollRing.push(pcm16);
      if (preRollRing.length > PRE_ROLL_MAX_CHUNKS) {
        preRollRing.shift();
      }
    }

    if (rms > 0.009) {
      loudFrames++;
      if (!speakingNow && loudFrames >= 2) {
        beginUtterance();
      }
      if (speakingNow) {
        clearTimeout(silenceTimer);
        silenceTimer = window.setTimeout(finishUtterance, 850);
      }
    } else {
      loudFrames = 0;
    }
  };
}

async function startSileroOnDeviceVad(): Promise<boolean> {
  let bargeInTriggered = false;
  try {
    sileroVad = await MicVAD.new({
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
        if (!liveMicActive || isProcessing) return;
        if (companionState === 'speaking') return;
        standbyPill.classList.add('hearing');
      },
      onSpeechRealStart: () => {
        if (!liveMicActive || isProcessing) return;
        if (companionState === 'speaking') {
          bargeInTriggered = true;
          stage.stopSpeaking(false);
          companionState = 'listening';
          gateway.interrupt();
          setFollowUpWindow(true, 20000);
          standbyPill.classList.add('hearing');
        }
      },
      onSpeechEnd: (audio: Float32Array) => {
        standbyPill.classList.remove('hearing');
        const wasBargeIn = bargeInTriggered;
        bargeInTriggered = false;
        if (!liveMicActive || isProcessing) return;
        if ((companionState === 'speaking' || Date.now() - lastSpeechEndAt < 1200) && !wasBargeIn) return;
        if (audio.length < 4000) return;

        const skipWakeWord = followUpActive || wasBargeIn;
        if (!skipWakeWord) {
          const wakeCheck = onDeviceWakeWord.matches(audio);
          if (!wakeCheck.matched) {
            companionLog('WAKE_LOCAL_DROP', `score=${wakeCheck.score.toFixed(2)}`);
            return; // Dropped 100% on-device — zero server/Whisper calls
          }
          companionLog(
            'WAKE_LOCAL_PASS',
            `bypassed=${wakeCheck.bypassed} score=${wakeCheck.score.toFixed(2)} samples=${audio.length}`,
          );
          lastPendingWakeAudio = wakeCheck.bypassed ? audio : null;
        } else {
          companionLog('AUDIO_SEND_ACTIVE', `samples=${audio.length} wasBargeIn=${wasBargeIn}`);
          lastPendingWakeAudio = null;
        }

        const base64 = encodeFloat32Wav16kBase64(audio);
        if (base64) {
          gateway.wake('wakeword');
          gateway.sendAudio(base64, 'audio/wav', true, !skipWakeWord);
        }
      },
    });
    sileroVad.start();
    return true;
  } catch {
    sileroVad = null;
    return false;
  }
}

async function toggleLiveMic(): Promise<void> {
  if (liveMicActive) {
    stopLiveMic();
    return;
  }
  if (notakerActive) {
    openBubble(true, 4000);
    appendMessage('olin', 'Mode Notaker sedang aktif. Hentikan Notaker terlebih dahulu untuk memakai Standby Mic.');
    return;
  }

  // Electron: prefer on-device Silero VAD v5 + MFCC-DTW wake word, falling back to 16kHz PCM ring buffer.
  if (window.olinDesktop) {
    const startedSilero = await startSileroOnDeviceVad();
    companionLog('MIC_START', `silero=${startedSilero}`);
    if (startedSilero) {
      setLiveMicUi(true);
      closeBubble();
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      const trackLabel = micStream.getAudioTracks()[0]?.label?.toLowerCase() || '';
      if (window.olinDesktop?.getPlatform() === 'win32' && trackLabel.includes('stereo mix')) {
        openBubble(true, 0);
        appendPermissionNotice('stereo-mix');
      } else {
        closeBubble();
      }
      setLiveMicUi(true);
      startElectronVadLoop(micStream);
    } catch {
      stopLiveMic();
      openBubble(true, 0);
      appendPermissionNotice('mic');
    }
    return;
  }

  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) {
    openBubble(true, 0);
    appendMessage('olin', 'SpeechRecognition belum tersedia di platform ini; silakan ketik di sini.');
    return;
  }

  setLiveMicUi(true);
  let fatalError = false;
  recognition = new SR();
  recognition.lang = 'id-ID';
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.onresult = (ev: any) => {
    const latest = ev.results?.[ev.results.length - 1]?.[0]?.transcript?.trim();
    if (!latest) return;
    gateway.wake('wakeword');
    gateway.sendText(latest);
  };
  recognition.onerror = (ev: any) => {
    if (ev?.error === 'network' || ev?.error === 'service-not-allowed' || ev?.error === 'not-allowed') {
      fatalError = true;
      stopLiveMic();
    }
  };
  recognition.onend = () => {
    if (liveMicActive && !fatalError) {
      try {
        recognition.start();
      } catch {
        // Ignore
      }
    }
  };
  recognition.start();
  closeBubble();
}

function stopOlinSpeaking(): void {
  stage.stopSpeaking(false);
  stage.setState('idle');
  companionState = 'idle';
  lastSpeechEndAt = Date.now();
  btnStopSpeaking.classList.add('hidden');
  gateway.interrupt();
}

btnStopSpeaking.addEventListener('click', () => stopOlinSpeaking());
window.olinDesktop?.onStopSpeaking?.(() => stopOlinSpeaking());

window.olinDesktop?.onToggleLiveMic(() => void toggleLiveMic());
window.olinDesktop?.onDockSide((side) => {
  petRoot.classList.toggle('dock-left', side === 'left');
});
standbyPill.addEventListener('click', () => void toggleLiveMic());
btnCloseBubble.addEventListener('click', () => closeBubble());

magicCodeInput.addEventListener('input', () => {
  const start = magicCodeInput.selectionStart;
  const end = magicCodeInput.selectionEnd;
  const upper = magicCodeInput.value.toUpperCase();
  if (magicCodeInput.value !== upper) {
    magicCodeInput.value = upper;
    if (start !== null && end !== null) {
      magicCodeInput.setSelectionRange(start, end);
    }
  }
  if (!authLoginError.classList.contains('hidden')) {
    setAuthError();
  }
});

authLoginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (loginPending) return;
  const code = magicCodeInput.value.trim().toUpperCase();
  magicCodeInput.value = code;
  if (!code) {
    setAuthError('Masukkan Magic Code terlebih dahulu.');
    magicCodeInput.focus();
    return;
  }
  if (!isConnected) {
    setAuthError('Gateway belum terhubung. Tunggu sebentar lalu coba lagi.');
    return;
  }
  setAuthError();
  loginPending = true;
  justRedeemedMagicCode = true;
  btnMagicLogin.disabled = true;
  btnMagicLogin.textContent = 'Masuk...';
  gateway.redeemMagicCode(code);
});

btnBubbleLogout.addEventListener('click', () => {
  logoutConfirmCard.classList.remove('hidden');
  bubbleScroll.classList.add('hidden');
  bubbleForm.classList.add('hidden');
});

btnLogoutCancel.addEventListener('click', () => {
  logoutConfirmCard.classList.add('hidden');
  bubbleScroll.classList.remove('hidden');
  bubbleForm.classList.remove('hidden');
});

btnLogoutConfirm.addEventListener('click', async () => {
  const tokenToRevoke = sessionToken;
  btnLogoutConfirm.disabled = true;
  btnLogoutConfirm.textContent = 'Keluar...';
  try {
    if (tokenToRevoke) {
      await fetch(`${BRIDGE_API_BASE}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenToRevoke}`,
        },
      });
    }
  } catch {
    // Ignore network failure on logout and clear local session anyway.
  } finally {
    persistSessionToken(undefined);
    gateway.setAuthToken(undefined);
    btnLogoutConfirm.disabled = false;
    btnLogoutConfirm.textContent = 'Ya, Logout';
    logoutConfirmCard.classList.add('hidden');
    showAuthLockedUi();
    openBubble(true, 0);
  }
});

menuQuitBtn.addEventListener('click', () => {
  closeMenu();
  if (window.olinDesktop?.quitApp) {
    window.olinDesktop.quitApp();
  } else {
    window.close();
  }
});

// AssistiveTouch Menu Actions
menuLoginBtn.addEventListener('click', () => {
  if (!currentUser) {
    showAuthLockedUi();
    openBubble(true, 0);
    setTimeout(() => magicCodeInput.focus(), 50);
  } else {
    openBubble(true, 0);
  }
});

menuChatBtn.addEventListener('click', () => {
  if (bubbleOpen) closeBubble();
  else openBubble(true, 0);
});

menuMicBtn.addEventListener('click', () => {
  toggleLiveMic();
  closeMenu();
});

let desktopCalibrating = false;
function refreshWakeCalLabel(): void {
  const count = onDeviceWakeWord.getTemplateCount();
  menuWakeCalLabel.textContent = count >= 2 ? `Kalibrasi "Olin" (${count}/3 ✓)` : 'Kalibrasi "Olin"';
}
refreshWakeCalLabel();

menuWakeCalBtn.addEventListener('click', async () => {
  closeMenu();
  if (desktopCalibrating) return;
  if (onDeviceWakeWord.hasTemplates()) {
    onDeviceWakeWord.reset();
    refreshWakeCalLabel();
    openBubble(true, 6000);
    appendMessage('olin', 'Kalibrasi suara **"Olin"** di-reset. Klik lagi menu **Kalibrasi "Olin"** jika ingin merekam ulang.');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) return;
  desktopCalibrating = true;
  openBubble(true, 0);
  appendMessage('olin', 'Mode kalibrasi aktif — ucapkan **"Olin"** dengan jelas sebanyak **3 kali** (1/3)...');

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

    const finishCalibration = () => {
      desktopCalibrating = false;
      proc.disconnect();
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void audioCtx.close();
      refreshWakeCalLabel();
    };

    const timeout = window.setTimeout(() => {
      if (desktopCalibrating) {
        finishCalibration();
        appendMessage('olin', 'Waktu kalibrasi habis. Silakan ulangi jika sampel belum lengkap.');
      }
    }, 25000);

    proc.onaudioprocess = (ev) => {
      if (!desktopCalibrating) return;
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
            refreshWakeCalLabel();
            if (count >= 3) {
              clearTimeout(timeout);
              finishCalibration();
              appendMessage('olin', 'Kalibrasi **"Olin"** selesai (3/3) ✓ Sekarang deteksi suara Anda jauh lebih akurat.');
            } else {
              appendMessage('olin', `Sampel ${count}/3 tersimpan! Ucapkan **"Olin"** lagi (${count + 1}/3)...`);
            }
          }
        }
      }
    };

    src.connect(proc);
    proc.connect(audioCtx.destination);
  } catch {
    desktopCalibrating = false;
    appendMessage('olin', 'Gagal mengakses mikrofon untuk kalibrasi.');
  }
});

let notakerActive = false;
let notakerTimerId = 0;
let notakerStartMs = 0;
let notakerEntries: Array<{ speaker: string; text: string }> = [];
let notakerCleanup: (() => void) | null = null;
let resumeMicAfterNotaker = false;
let notakerLastSysSpeechAt = 0;
let notakerLastSysRms = 0;
let notakerCurrentMeetingId: string | null = null;
let notakerSyncRunning = false;

function appendNotakerLine(speaker: string, text: string): void {
  const clean = text.trim();
  if (!clean) return;
  notakerEntries.push({ speaker, text: clean });
  const row = document.createElement('div');
  row.className = 'notaker-line';
  const badge = document.createElement('span');
  badge.className = `notaker-speaker ${speaker === 'Peserta' ? 'sys' : ''}`;
  badge.textContent = `[${speaker}]`;
  row.appendChild(badge);
  row.appendChild(document.createTextNode(clean));
  notakerLyrics.appendChild(row);
  while (notakerLyrics.children.length > 5) {
    notakerLyrics.firstElementChild?.remove();
  }
}

async function postNotakerTranscribe(
  base64: string,
  speaker: 'Saya' | 'Peserta',
  context?: string,
): Promise<{ ok: boolean; text: string }> {
  const res = await fetch(`${BRIDGE_API_BASE}/api/notaker/transcribe`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    },
    body: JSON.stringify({ base64, mimeType: 'audio/wav', speaker, ...(context ? { context } : {}) }),
  });
  if (!res.ok) return { ok: false, text: '' };
  const data = (await res.json()) as { ok?: boolean; text?: string };
  return { ok: Boolean(data.ok), text: data.text?.trim() || '' };
}

async function syncPendingNotakerSegments(): Promise<void> {
  if (notakerSyncRunning || !navigator.onLine || !window.olinDesktop?.notakerListPending) return;
  notakerSyncRunning = true;
  try {
    const pending = await window.olinDesktop.notakerListPending();
    for (const item of pending) {
      if (!navigator.onLine) break;
      try {
        const res = await postNotakerTranscribe(item.base64, item.speaker);
        if (!res.ok) break;
        await window.olinDesktop.notakerMarkSynced?.({
          meetingId: item.meetingId,
          segId: item.segId,
          speaker: item.speaker,
          text: res.text,
        });
        if (res.text && item.meetingId === notakerCurrentMeetingId) {
          appendNotakerLine(item.speaker, res.text);
        }
      } catch {
        break;
      }
    }
  } finally {
    notakerSyncRunning = false;
  }
}

window.addEventListener('online', () => void syncPendingNotakerSegments());
window.setInterval(() => {
  if (navigator.onLine) void syncPendingNotakerSegments();
}, 15000);

async function sendNotakerSegment(samples: Float32Array, speaker: 'Saya' | 'Peserta'): Promise<void> {
  const minSamples = speaker === 'Saya' ? 6400 : 4000;
  if (samples.length < minSamples) return;
  const base64 = encodeFloat32Wav16kBase64(samples);
  if (!base64) return;

  const meetingId = notakerCurrentMeetingId;
  const segId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (meetingId) {
    await window.olinDesktop?.notakerSaveSegment?.({ meetingId, segId, speaker, base64 });
  }

  const recentContext = notakerEntries
    .slice(-2)
    .map((e) => e.text)
    .join(' ')
    .slice(-180);

  try {
    const res = await postNotakerTranscribe(base64, speaker, recentContext);
    if (!res.ok) return;
    if (meetingId) {
      await window.olinDesktop?.notakerMarkSynced?.({ meetingId, segId, speaker, text: res.text });
    }
    if (res.text) {
      appendNotakerLine(speaker, res.text);
    }
  } catch {
    // Saved locally in notaker-backups; auto-sync retries when connection recovers
  }
}

function mergeChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function attachPcmCapture(
  audioCtx: AudioContext,
  stream: MediaStream,
  speaker: 'Saya' | 'Peserta',
): () => void {
  const src = audioCtx.createMediaStreamSource(stream);
  const proc = audioCtx.createScriptProcessor(2048, 1, 1);
  const chunks: Float32Array[] = [];
  const preRoll: Float32Array[] = [];
  let speaking = false;
  let silenceFrames = 0;

  proc.onaudioprocess = (ev) => {
    if (!notakerActive) return;
    const input = ev.inputBuffer.getChannelData(0);
    const frameCopy = new Float32Array(input);
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / input.length);

    if (speaker === 'Peserta' && rms > 0.015) {
      notakerLastSysSpeechAt = Date.now();
      notakerLastSysRms = rms;
    }

    const sysActiveRecently = speaker === 'Saya' && Date.now() - notakerLastSysSpeechAt < 1200;
    const threshold =
      speaker === 'Saya'
        ? sysActiveRecently
          ? Math.max(0.055, notakerLastSysRms * 0.9)
          : 0.022
        : 0.018;

    if (rms > threshold) {
      if (!speaking) {
        speaking = true;
        chunks.push(...preRoll);
        preRoll.length = 0;
      }
      silenceFrames = 0;
      chunks.push(frameCopy);
      if (chunks.length >= 120) {
        const merged = mergeChunks(chunks);
        chunks.length = 0;
        void sendNotakerSegment(merged, speaker);
      }
    } else if (speaking) {
      chunks.push(frameCopy);
      silenceFrames++;
      if (silenceFrames >= 14) {
        speaking = false;
        const merged = mergeChunks(chunks);
        chunks.length = 0;
        void sendNotakerSegment(merged, speaker);
      }
    } else {
      preRoll.push(frameCopy);
      if (preRoll.length > 4) preRoll.shift();
    }
  };

  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  src.connect(proc);
  proc.connect(silentGain);
  silentGain.connect(audioCtx.destination);
  return () => {
    proc.disconnect();
    silentGain.disconnect();
    src.disconnect();
    stream.getTracks().forEach((t) => t.stop());
  };
}

async function attachSileroNotakerCapture(
  audioCtx: AudioContext,
  stream: MediaStream,
  speaker: 'Saya' | 'Peserta',
): Promise<() => void> {
  try {
    const vad = await MicVAD.new({
      baseAssetPath: './vad/',
      onnxWASMBasePath: './vad/',
      model: 'v5',
      ortConfig: (ort: any) => {
        if (ort?.env?.wasm) {
          ort.env.wasm.numThreads = 1;
          ort.env.wasm.proxy = false;
        }
      },
      getStream: async () => stream,
      pauseStream: async () => {},
      resumeStream: async () => stream,
      preSpeechPadMs: 480,
      redemptionMs: 1100,
      minSpeechMs: speaker === 'Saya' ? 320 : 220,
      positiveSpeechThreshold: 0.62,
      negativeSpeechThreshold: 0.42,
      onSpeechEnd: (audio: Float32Array) => {
        if (!notakerActive || audio.length < 3200) return;
        let sum = 0;
        for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i];
        const rms = Math.sqrt(sum / audio.length);

        if (speaker === 'Peserta') {
          if (rms > 0.012) {
            notakerLastSysSpeechAt = Date.now();
            notakerLastSysRms = rms;
          }
        } else {
          const sysActiveRecently = Date.now() - notakerLastSysSpeechAt < 1400;
          if (sysActiveRecently && rms < Math.max(0.055, notakerLastSysRms * 0.9)) {
            return; // Drop speaker bleed while remote participants are speaking
          }
          if (rms < 0.015) return;
        }

        void sendNotakerSegment(audio, speaker);
      },
    });
    await vad.start();
    return () => {
      void vad.destroy();
      stream.getTracks().forEach((t) => t.stop());
    };
  } catch {
    // Fallback to PCM RMS capture if AudioWorklet/VAD fails
    return attachPcmCapture(audioCtx, stream, speaker);
  }
}

async function stopNotaker(generateMom: boolean): Promise<void> {
  notakerActive = false;
  notakerOpen = false;
  clearInterval(notakerTimerId);
  notakerPanel.classList.add('hidden');
  notakerPermNotice.classList.add('hidden');
  notakerPermNotice.innerHTML = '';
  menuNotakerBtn.classList.remove('active');
  menuNotakerLabel.textContent = 'Notaker';
  syncUiState();
  notakerCleanup?.();
  notakerCleanup = null;

  if (resumeMicAfterNotaker) {
    resumeMicAfterNotaker = false;
    setTimeout(() => {
      if (!notakerActive && !liveMicActive) {
        void toggleLiveMic();
      }
    }, 350);
  }

  const finishedMeetingId = notakerCurrentMeetingId;
  if (generateMom) {
    await syncPendingNotakerSegments();
  }
  if (finishedMeetingId) {
    const finishRes = await window.olinDesktop?.notakerFinishSession?.(finishedMeetingId);
    notakerCurrentMeetingId = null;
    if (finishRes && finishRes.pendingCount > 0) {
      openBubble(true, 0);
      appendMessage(
        'olin',
        `Terdapat **${finishRes.pendingCount}** segmen audio rapat tersimpan aman di backup lokal dan akan otomatis disinkronkan saat koneksi kembali stabil.`,
      );
    }
  }

  if (generateMom && notakerEntries.length > 0) {
    const transcript = notakerEntries.map((e) => `[${e.speaker}] ${e.text}`).join('\n');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    openBubble(true, 0);
    appendMessage('user', 'Buatkan notulen (MOM) + Google Docs dari rekaman rapat barusan.');
    gateway.sendText(
      `Berikut transkrip mentah rapat POSDIGI (bahasa Indonesia dengan kemungkinan selingan Sunda/Jawa). ` +
        `Perbaiki typo/istilah daerahnya, susun MOM rapi berisi: 1) Ringkasan, 2) Poin Diskusi, 3) Keputusan, 4) Action Items & PIC. ` +
        `WAJIB otomatis buatkan dokumen Google Docs menggunakan skill google-docs-api / google-workspace dengan judul "MOM Rapat POSDIGI - ${stamp}" (atau sesuai topik rapat), atur akses link agar bisa dibuka, lalu sertakan link Google Docs (https://docs.google.com/...) di dalam jawaban Anda:\n\n${transcript}`,
    );
  }
}

async function startNotaker(): Promise<void> {
  if (notakerActive) {
    stopNotaker(false);
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) return;
  closeBubble();
  // Keep Standby Mic (Alexa-like) and Notaker (GMeet/Zoom) strictly separated
  if (liveMicActive) {
    resumeMicAfterNotaker = true;
    stopLiveMic();
    await new Promise((r) => setTimeout(r, 200));
  } else {
    resumeMicAfterNotaker = false;
  }
  notakerEntries = [];
  notakerLastSysSpeechAt = 0;
  notakerLastSysRms = 0;
  notakerCurrentMeetingId = (await window.olinDesktop?.notakerStartSession?.()) ?? null;
  notakerLyrics.innerHTML = '';
  notakerPermNotice.classList.add('hidden');
  notakerPermNotice.innerHTML = '';
  notakerActive = true;
  notakerOpen = true;
  notakerStartMs = Date.now();
  notakerTimerEl.textContent = '00:00';
  notakerPanel.classList.remove('hidden');
  menuNotakerBtn.classList.add('active');
  menuNotakerLabel.textContent = 'Stop Notaker';
  syncUiState();
  appendNotakerLine('Saya', 'Mode Notaker aktif (Standby Mic dijeda) — mendengarkan rapat...');

  notakerTimerId = window.setInterval(() => {
    const sec = Math.floor((Date.now() - notakerStartMs) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    notakerTimerEl.textContent = `${mm}:${ss}`;
  }, 1000);

  const cleanups: Array<() => void> = [];
  const audioCtx = new AudioContext({ sampleRate: 16000 });
  cleanups.push(() => void audioCtx.close());

  let micOk = false;
  try {
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    cleanups.push(await attachSileroNotakerCapture(audioCtx, micStream, 'Saya'));
    micOk = true;
  } catch {
    appendNotakerLine('Saya', 'Mic tidak tersedia.');
  }

  let sysOk = false;
  try {
    const sysStream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    sysStream.getVideoTracks().forEach((t) => t.stop());
    if (sysStream.getAudioTracks().length > 0) {
      cleanups.push(await attachSileroNotakerCapture(audioCtx, sysStream, 'Peserta'));
      sysOk = true;
    }
  } catch {
    // Optional system audio loopback unavailable; mic capture continues
  }

  if (sysOk) {
    appendNotakerLine('Peserta', `Sumber audio: Mic (${micOk ? 'Aktif' : 'Mati'}) • Audio Rapat GMeet/Zoom (Aktif).`);
  } else {
    appendNotakerLine(
      'Peserta',
      `Sumber audio: Mic (${micOk ? 'Aktif' : 'Mati'}) • Audio Rapat tidak terdeteksi${window.olinDesktop?.getPlatform() === 'darwin' ? ' (cek izin Screen & System Audio Recording di macOS)' : ''}.`,
    );
    showNotakerPermissionNotice(!micOk ? 'mic' : 'screen-audio');
  }

  notakerCleanup = () => {
    for (const fn of cleanups) fn();
  };
}

menuNotakerBtn.addEventListener('click', () => {
  closeMenu();
  void startNotaker();
});
btnNotakerMom.addEventListener('click', () => stopNotaker(true));
btnNotakerCancel.addEventListener('click', () => stopNotaker(false));

async function runUpdateCheck(manual: boolean): Promise<void> {
  if (!window.olinDesktop?.checkUpdate) return;
  const res = await window.olinDesktop.checkUpdate();
  if (!res.ok) {
    if (manual) {
      openBubble(true, 8000);
      appendMessage('olin', `Gagal mengecek update (versi terpasang: **v${res.currentVersion}**).`);
    }
    return;
  }
  if (res.updateAvailable && res.latestVersion) {
    menuUpdateLabel.textContent = `Update v${res.latestVersion}`;
    openBubble(true, 0);
    appendMessage(
      'olin',
      `Tersedia versi baru **v${res.latestVersion}** (saat ini **v${res.currentVersion}**).${res.notes ? `\n${res.notes}` : ''}`,
    );
    if (res.downloadUrl && window.olinDesktop?.installUpdate) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'notaker-btn primary';
      btn.style.alignSelf = 'flex-start';
      btn.textContent = `⬇️ Download & Upgrade ke v${res.latestVersion}`;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Mengunduh update 0%...';
        window.olinDesktop?.onUpdateProgress?.((pct) => {
          btn.textContent = `Mengunduh update ${pct}%...`;
        });
        const inst = await window.olinDesktop!.installUpdate!(res.downloadUrl!);
        if (!inst.ok) {
          btn.disabled = false;
          btn.textContent = `⬇️ Coba Upgrade Lagi`;
          appendMessage('olin', `Gagal mengunduh update: ${inst.error || 'unknown'}`);
        } else if (inst.autoRestart) {
          btn.textContent = 'Memasang & restart...';
        } else {
          btn.textContent = 'Installer dibuka ✓';
        }
      });
      bubbleMessages.appendChild(btn);
      bubbleScroll.scrollTop = bubbleScroll.scrollHeight;
    }
  } else if (manual) {
    menuUpdateLabel.textContent = `v${res.currentVersion} ✓`;
    openBubble(true, 6000);
    appendMessage('olin', `OLINe Assistant sudah versi terbaru (**v${res.currentVersion}**).`);
  }
}

menuUpdateBtn.addEventListener('click', () => {
  closeMenu();
  void runUpdateCheck(true);
});

menuResizeBtn.addEventListener('click', () => {
  resizeOpen = !resizeOpen;
  if (resizeOpen) {
    moveOpen = false;
    menuMoveBtn.classList.remove('active');
    moveControls.classList.add('hidden');
  }
  menuResizeBtn.classList.toggle('active', resizeOpen);
  resizeControls.classList.toggle('hidden', !resizeOpen);
});

btnSizeMinus.addEventListener('click', () => {
  window.olinDesktop?.resizeBy(-44);
});

btnSizePlus.addEventListener('click', () => {
  window.olinDesktop?.resizeBy(44);
});

menuMoveBtn.addEventListener('click', () => {
  moveOpen = !moveOpen;
  if (moveOpen) {
    resizeOpen = false;
    menuResizeBtn.classList.remove('active');
    resizeControls.classList.add('hidden');
  }
  menuMoveBtn.classList.toggle('active', moveOpen);
  moveControls.classList.toggle('hidden', !moveOpen);
});

const MOVE_STEP = 56;
btnMoveUp.addEventListener('click', () => window.olinDesktop?.moveBy(0, -MOVE_STEP));
btnMoveDown.addEventListener('click', () => window.olinDesktop?.moveBy(0, MOVE_STEP));
btnMoveLeft.addEventListener('click', () => window.olinDesktop?.moveBy(-MOVE_STEP, 0));
btnMoveRight.addEventListener('click', () => window.olinDesktop?.moveBy(MOVE_STEP, 0));

// Native-smooth Main-Process Drag + Click-to-Toggle AssistiveTouch Menu
let pointerDown = false;
let downScreenX = 0;
let downScreenY = 0;
let dragStarted = false;

stageEl.addEventListener('mousedown', (e) => {
  if (e.button === 2) {
    window.olinDesktop?.openContextMenu();
    return;
  }
  if (e.button !== 0) return;
  pointerDown = true;
  dragStarted = false;
  downScreenX = e.screenX;
  downScreenY = e.screenY;
});

window.addEventListener('mousemove', (e) => {
  if (!pointerDown || dragStarted) return;
  if (Math.hypot(e.screenX - downScreenX, e.screenY - downScreenY) > 5) {
    dragStarted = true;
    window.olinDesktop?.startDrag();
  }
});

window.addEventListener('mouseup', () => {
  if (!pointerDown) return;
  pointerDown = false;
  if (dragStarted) {
    window.olinDesktop?.endDrag();
    dragStarted = false;
  } else {
    if (menuOpen) closeMenu();
    else openMenu();
  }
});

stageEl.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    window.olinDesktop?.resizeBy(e.deltaY < 0 ? 24 : -24);
  },
  { passive: false },
);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (menuOpen) closeMenu();
    else if (bubbleOpen) closeBubble();
  }
});

bubbleForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (authLocked) return;
  const text = chatInput.value.trim();
  if (!text || isProcessing) return;
  chatInput.value = '';
  setProcessing(true);
  gateway.sendText(text);
});
