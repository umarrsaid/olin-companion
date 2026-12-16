import { spawn } from 'node:child_process';
import type { OlinEmotion } from '@oline/avatar-core';

const OLIN_SYSTEM_PROMPT = `Anda adalah OLINe (Online Learning & Intelligence Network Engine), Digital Assistant resmi POSDIGI (PT Pos Finansial Indonesia).
Motto Anda: "Cerdas dalam berpikir, peduli dalam membantu."
Pasangan kerja resmi Anda adalah ODDY (Operational Digital & Dynamic Intelligence).
Jawab ringkas, natural dalam Bahasa Indonesia (1-3 kalimat agar nyaman didengar di Smart TV & Desktop Companion).
DILARANG menulis narasi ekspresi, gestur, atau deskripsi wajah/aksi seperti *tersenyum*, *wajah tersenyum, pipi kemerahan*, *tertawa*, (berpikir), atau [senyum] di dalam teks.`;

export interface HermesConfig {
  baseUrl: string;
  fallbackUrl?: string;
  apiKey: string;
  sessionKey: string;
  model: string;
  authRequired?: boolean;
  suaraTtsUrl?: string;
  ttsVoice: string;
  ttsSpeed: number;
  whisperSttUrl?: string;
  whisperApiKey?: string;
  whisperModel?: string;
  whisperFallbackUrl?: string;
  whisperFallbackApiKey?: string;
  whisperFallbackModel?: string;
  deepgramApiKey?: string;
  deepgramUrl?: string;
  remoteSshHost?: string;
  localDockerTts?: boolean;
}

export function loadHermesConfig(env: NodeJS.ProcessEnv = process.env): HermesConfig {
  if (env.HERMES_ALLOW_SELF_SIGNED_TLS === 'true') {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }
  return {
    baseUrl: (env.HERMES_BASE_URL || 'https://43.157.235.166/v1').replace(/\/$/, ''),
    fallbackUrl: env.HERMES_FALLBACK_URL?.replace(/\/$/, '') || 'https://hermes.umang.my.id/v1',
    apiKey: env.HERMES_API_KEY || '',
    sessionKey: env.HERMES_SESSION_KEY || 'agent:main:whatsapp:dm:6281223118683',
    model: env.HERMES_MODEL || 'gpt-5.6',
    authRequired: env.OLINE_AUTH_REQUIRED !== 'false',
    suaraTtsUrl: env.SUARA_TTS_URL || 'https://suara.umang.my.id/v1/audio/speech',
    ttsVoice: env.TTS_VOICE || 'id-ID-GadisNeural',
    ttsSpeed: Number(env.TTS_SPEED || 1.2),
    whisperSttUrl: env.WHISPER_STT_URL || 'https://whisper.asisten.umang.my.id/v1/audio/transcriptions',
    whisperApiKey: env.WHISPER_API_KEY || '',
    whisperModel: env.WHISPER_MODEL || 'Systran/faster-whisper-small',
    whisperFallbackUrl:
      env.WHISPER_FALLBACK_URL !== undefined
        ? env.WHISPER_FALLBACK_URL
        : env.WHISPER_STT_URL &&
            env.WHISPER_STT_URL !== 'https://whisper.asisten.umang.my.id/v1/audio/transcriptions'
          ? 'https://whisper.asisten.umang.my.id/v1/audio/transcriptions'
          : '',
    whisperFallbackApiKey: env.WHISPER_FALLBACK_API_KEY || '',
    whisperFallbackModel: env.WHISPER_FALLBACK_MODEL || 'Systran/faster-whisper-base',
    deepgramApiKey: env.DEEPGRAM_API_KEY || '',
    deepgramUrl:
      env.DEEPGRAM_STT_URL ||
      'https://api.deepgram.com/v1/listen?model=nova-3&language=id&smart_format=true&punctuate=true',
    remoteSshHost: env.MAGIC_STORE_SSH || undefined,
    localDockerTts: env.LOCAL_DOCKER_TTS === 'true',
  };
}

export async function queryHermesGateway(
  text: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  cfg: HermesConfig,
  sessionKeyOverride?: string,
  activeUser?: { phone: string; name?: string; role: 'superuser' | 'user' } | null,
): Promise<{ reply: string; fromFallback: boolean }> {
  const endpoints = [cfg.baseUrl, cfg.fallbackUrl].filter((u): u is string => Boolean(u));
  const effectiveSessionKey = sessionKeyOverride || cfg.sessionKey;
  const userIdentityLine = activeUser
    ? `\nPengguna yang sedang login & berbicara saat ini adalah: ${activeUser.name || activeUser.phone} (WhatsApp: ${activeUser.phone}, Role: ${activeUser.role}). Sapa sesuai nama pengguna ini dengan ramah (jangan menyapa sebagai orang lain).`
    : '\nSapa pengguna dengan ramah ("Kak").';
  const messages = [
    { role: 'system', content: `${OLIN_SYSTEM_PROMPT}${userIdentityLine}` },
    ...history.slice(-8),
    { role: 'user', content: text },
  ];

  for (const base of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
          'X-Hermes-Session-Key': effectiveSessionKey,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: 0.7,
          max_tokens: 450,
        }),
      });

      if (!res.ok) continue;
      const data = (await res.json()) as any;
      const reply = data?.choices?.[0]?.message?.content || data?.reply || data?.response;
      if (typeof reply === 'string' && reply.trim()) {
        return { reply: reply.trim(), fromFallback: false };
      }
    } catch {
      // Try next endpoint or local fallback
    } finally {
      clearTimeout(timer);
    }
  }

  return { reply: offlineFallbackReply(text), fromFallback: true };
}

async function synthesizeViaHermesRouter(text: string, cfg: HermesConfig): Promise<string> {
  return new Promise((resolve) => {
    const ttsCmd = [
      'exec',
      '-i',
      'hermes-gateway',
      '/opt/hermes/.venv/bin/python',
      '/opt/data/oline_companion_auth/tts_b64.py',
    ];
    const child = cfg.localDockerTts
      ? spawn('docker', ttsCmd, { stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(
          'ssh',
          [
            '-T',
            '-o',
            'ConnectTimeout=6',
            '-o',
            'BatchMode=yes',
            cfg.remoteSshHost!,
            `docker ${ttsCmd.join(' ')}`,
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        );

    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve('');
    }, 10000);

    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve('');
        return;
      }
      const b64 = Buffer.concat(chunks).toString('utf8').trim();
      resolve(b64.length >= 128 ? b64 : '');
    });

    child.stdin.write(text);
    child.stdin.end();
  });
}

export async function synthesizeSpeechBase64(
  text: string,
  cfg: HermesConfig,
): Promise<{ audioBase64?: string; mimeType?: string }> {
  if (cfg.localDockerTts || cfg.remoteSshHost) {
    const audioBase64 = await synthesizeViaHermesRouter(text, cfg);
    if (audioBase64) {
      return { audioBase64, mimeType: 'audio/mpeg' };
    }
  }
  if (!cfg.suaraTtsUrl) return {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(cfg.suaraTtsUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: text,
        voice: cfg.ttsVoice,
        speed: cfg.ttsSpeed,
        response_format: 'mp3',
      }),
    });
    if (!res.ok) return {};
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 128) return {};
    return { audioBase64: buf.toString('base64'), mimeType: 'audio/mpeg' };
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

export const NOTAKER_WHISPER_PROMPT =
  'Ini adalah notulen rapat kerja POSDIGI dalam bahasa Indonesia dengan selingan bahasa Sunda dan bahasa Jawa. Istilah: OLINe, ODDY, POSDIGI, SeraPOS, PERKIM, monggo, teu acan, atos, ngapunten.';

export async function transcribeAudioBase64(
  base64: string,
  mimeType: string,
  cfg: HermesConfig,
  promptOverride?: string,
): Promise<string> {
  if ((!cfg.whisperSttUrl && !cfg.deepgramApiKey) || !base64) return '';
  const cleanBase64 = base64.replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(cleanBase64, 'base64');
  if (buf.length < 400) return '';

  // 1. Primary: Deepgram Nova-3 (Indonesian) when DEEPGRAM_API_KEY is configured
  if (cfg.deepgramApiKey && cfg.deepgramUrl) {
    const dgController = new AbortController();
    const dgTimer = setTimeout(() => dgController.abort(), 15000);
    try {
      const dgRes = await fetch(cfg.deepgramUrl, {
        method: 'POST',
        signal: dgController.signal,
        headers: {
          Authorization: `Token ${cfg.deepgramApiKey}`,
          'Content-Type': mimeType || 'audio/wav',
        },
        body: buf,
      });
      if (dgRes.ok) {
        const dgData = (await dgRes.json()) as {
          results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
        };
        const dgText = (dgData.results?.channels?.[0]?.alternatives?.[0]?.transcript || '').trim();
        return dgText;
      }
      console.warn(`[stt] deepgram HTTP ${dgRes.status}, falling back to Whisper`);
    } catch (err) {
      console.warn(
        `[stt] deepgram error (${err instanceof Error ? err.message : 'unknown'}), falling back to Whisper`,
      );
    } finally {
      clearTimeout(dgTimer);
    }
  }

  if (!cfg.whisperSttUrl) return '';

  const ext = mimeType.includes('wav')
    ? 'wav'
    : mimeType.includes('ogg')
      ? 'ogg'
      : mimeType.includes('mp4') || mimeType.includes('m4a')
        ? 'm4a'
        : 'webm';

  const targets: Array<{ url: string; apiKey: string; model: string; label: string }> = [
    {
      url: cfg.whisperSttUrl,
      apiKey: cfg.whisperApiKey || '',
      model: cfg.whisperModel || 'Systran/faster-whisper-small',
      label: 'primary',
    },
  ];
  if (cfg.whisperFallbackUrl && cfg.whisperFallbackUrl !== cfg.whisperSttUrl) {
    targets.push({
      url: cfg.whisperFallbackUrl,
      apiKey: cfg.whisperFallbackApiKey || '',
      model: cfg.whisperFallbackModel || 'Systran/faster-whisper-base',
      label: 'fallback',
    });
  }

  const silenceHallucinations = new Set([
    'terima kasih.',
    'terima kasih',
    'terima kasih kerana menonton.',
    'terima kasih kerana menonton',
    'terima kasih telah menonton.',
    'terima kasih telah menonton',
    'terima kasih sudah menonton.',
    'terima kasih sudah menonton',
    'sampai jumpa.',
    'sampai jumpa',
    'selamat tinggal.',
    'selamat tinggal',
    'buka semoga.',
    'buka semoga',
  ]);

  for (const target of targets) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const fd = new FormData();
      fd.append('file', new Blob([buf], { type: mimeType || 'audio/webm' }), `speech.${ext}`);
      fd.append('model', target.model);
      fd.append('language', 'id');
      fd.append('temperature', '0');
      fd.append(
        'prompt',
        promptOverride || 'Halo Olin, OLINe, cek server, status, jadwal, POSDIGI, bahasa Indonesia.',
      );

      const res = await fetch(target.url, {
        method: 'POST',
        signal: controller.signal,
        headers: target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {},
        body: fd,
      });
      if (!res.ok) {
        console.warn(`[stt] ${target.label} HTTP ${res.status} (${target.url}), trying next target if any`);
        continue;
      }

      const data = (await res.json()) as { text?: string };
      const text = (data.text || '').trim();
      const lower = text.toLowerCase();
      if (
        !text ||
        lower.includes('cek server, status, jadwal, posdigi, bahasa indonesia') ||
        silenceHallucinations.has(lower)
      ) {
        return '';
      }
      return text;
    } catch (err) {
      console.warn(
        `[stt] ${target.label} error (${err instanceof Error ? err.message : 'unknown'}), trying next target if any`,
      );
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  return '';
}

export const ANTI_GHOST_PHRASES = [
  'Sebentar ya, OLINe coba proses permintaan kamu.',
  'Tunggu sebentar ya, OLINe cek dulu.',
  'Baik, OLINe lihat dulu sebentar ya.',
];

const ttsPhraseCache = new Map<string, { audioBase64?: string; mimeType?: string }>();

export async function synthesizeCachedSpeech(
  text: string,
  cfg: HermesConfig,
): Promise<{ audioBase64?: string; mimeType?: string }> {
  const key = text.trim();
  const cached = ttsPhraseCache.get(key);
  if (cached?.audioBase64) return cached;
  const tts = await synthesizeSpeechBase64(key, cfg);
  if (tts.audioBase64 && key.length <= 120) {
    ttsPhraseCache.set(key, tts);
  }
  return tts;
}

export async function getAntiGhostSpeech(
  index: number,
  cfg: HermesConfig,
): Promise<{ text: string; audioBase64?: string; mimeType?: string }> {
  const phrase = ANTI_GHOST_PHRASES[Math.abs(index) % ANTI_GHOST_PHRASES.length];
  const tts = await synthesizeCachedSpeech(phrase, cfg);
  return { text: phrase, ...tts };
}

export function offlineFallbackReply(text: string): string {
  const low = text.toLowerCase();
  if (/(halo|hai|pagi|siang|sore|malam)/.test(low)) {
    return 'Halo! Saya OLIN, Digital Assistant resmi POSDIGI. Ada yang bisa saya bantu hari ini?';
  }
  if (/(cuaca|jam|tanggal|hari)/.test(low)) {
    const now = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    return `Sekarang pukul ${now} WIB. Saya siap membantu cek agenda atau informasi layanan POSDIGI lainnya.`;
  }
  if (/(siapa|perkenalkan)/.test(low)) {
    return 'Saya OLIN, Online Learning and Intelligence Node, asisten digital resmi POSDIGI.';
  }
  return 'Pesan Anda sudah saya terima. Saat ini mode offline aktif sambil menunggu koneksi penuh ke OLINe Gateway.';
}

const STAGE_CUE_TEXT_PATTERN =
  /(wajah|pipi|kemerahan|merona|berbinar|malu|senyum|tersenyum|tawa|tertawa|ketawa|ngakak|sedih|murung|pikir|berpikir|mikir|sapa|menyapa|lambai|melambai|angguk|mengangguk|hela|menghela|kedip|mengedip|kaget|terkejut|heran|terpana|membantu|persilakan|mempersilakan|blush|happy|smile|laugh|giggle|sad|think|thinking|greet|greeting|wave|nod|sigh|cheerful|excited|surprised|shocked|amazed|helpful|assist)/i;

const STAGE_CUE_TOKEN_PATTERN =
  /\*\*([^*\n]{1,120})\*\*|\*([^*\n]{1,120})\*|_([^_\n]{1,120})_|\[([^\]]{1,120})\](?!\()|\(([^)\n]{1,120})\)/g;

function emotionFromCueText(cue: string): OlinEmotion | null {
  const low = cue.toLowerCase();
  if (/(kaget|terkejut|heran|terpana|surprised|shocked|amazed)/.test(low)) return 'surprised';
  if (/(membantu|persilakan|mempersilakan|helpful|assist)/.test(low)) return 'helpful';
  if (/(tawa|tertawa|ketawa|ngakak|laugh|giggle)/.test(low)) return 'laugh';
  if (/(sapa|menyapa|lambai|melambai|greet|greeting|wave)/.test(low)) return 'greeting';
  if (/(sedih|murung|hela|menghela|sad|sigh)/.test(low)) return 'sad';
  if (/(pikir|berpikir|mikir|think|thinking)/.test(low)) return 'thinking';
  if (/(senyum|tersenyum|wajah|pipi|kemerahan|merona|berbinar|malu|blush|happy|smile|cheerful|excited)/.test(low)) {
    return 'happy';
  }
  return null;
}

export function extractEmotionAndCleanReply(rawReply: string): {
  emotion: OlinEmotion;
  text: string;
} {
  let cueEmotion: OlinEmotion | null = null;

  const stripped = (rawReply || '').replace(
    STAGE_CUE_TOKEN_PATTERN,
    (
      full,
      boldInner?: string,
      starInner?: string,
      underInner?: string,
      bracketInner?: string,
      parenInner?: string,
    ) => {
      const inner = (boldInner ?? starInner ?? underInner ?? bracketInner ?? parenInner ?? '').trim();
      if (!inner || !STAGE_CUE_TEXT_PATTERN.test(inner)) {
        return full;
      }
      if (!cueEmotion) {
        cueEmotion = emotionFromCueText(inner);
      }
      return ' ';
    },
  );

  const cleaned = stripped
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim();

  const emotion = cueEmotion ?? detectEmotion(cleaned || rawReply);
  return {
    emotion,
    text: cleaned || rawReply.trim(),
  };
}

export function detectEmotion(reply: string): OlinEmotion {
  const low = reply.toLowerCase();
  if (/(haha|hehe|wkwk|lucu|ketawa|tertawa|😂|🤣|😄)/i.test(low)) return 'laugh';
  if (/(\bwah\b|\bwow\b|\bastaga\b|\bkaget\b|\bserius\b|\bternyata\b|😮|😲|🤯|\?!)/i.test(low)) {
    return 'surprised';
  }
  if (/(\bsiap bantu\b|\bsilakan\b|\bberikut\b|\bcaranya\b|\blangkah\b|\bdengan senang hati\b)/i.test(low)) {
    return 'helpful';
  }
  if (/(halo|selamat|senang|berhasil|sukses|siap membantu|tersenyum|😊|😁)/.test(low)) return 'happy';
  if (/(maaf|gagal|terkendala|error|sedih|😢|😔)/.test(low)) return 'sad';
  if (/(cek|periksa|tunggu|analisis|berpikir|🤔)/.test(low)) return 'thinking';
  return 'neutral';
}

const MIN_SPOKEN_CHUNK_CHARS = 15;
const WAKE_WORD_PATTERN =
  /\b(?:(?:halo|hello|hai|hei|hey|beb|kak|mbak|tes)[\s,]+(?:oline|olyn|ollin|olen|olin|aliin|alin|bolin|holin|auline|auleen|oh\s+lin|lin)|(?:oline|olyn|ollin|olen|olin|aliin|alin|bolin|holin|auline|auleen|oh\s+lin))\b/i;

/**
 * Splits a multi-sentence reply into up to `maxChunks` natural spoken segments,
 * merging short fragments so each TTS chunk is meaningful.
 */
export function splitSentences(text: string, maxChunks = 3): string[] {
  const normalized = text.trim();
  if (!normalized) return [];

  const rawParts = normalized
    .split(/(?<=[.!?…]+["'”’)\]]*)\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawParts.length <= 1) return [normalized];

  const merged: string[] = [];
  let pending = '';
  for (const part of rawParts) {
    const combined = pending ? `${pending} ${part}` : part;
    if (combined.length < MIN_SPOKEN_CHUNK_CHARS) {
      pending = combined;
    } else {
      merged.push(combined);
      pending = '';
    }
  }
  if (pending) {
    if (merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${pending}`;
    } else {
      merged.push(pending);
    }
  }

  const limit = Math.max(1, Math.floor(maxChunks));
  if (merged.length <= limit) return merged;
  return [...merged.slice(0, limit - 1), merged.slice(limit - 1).join(' ')];
}

/**
 * Checks whether a transcript contains the "Olin" wake word and returns
 * the remaining spoken command with the wake-word phrase stripped.
 */
export function extractWakeWordCommand(transcript: string): { matched: boolean; command: string } {
  const trimmed = transcript.trim();
  if (!trimmed) return { matched: false, command: '' };

  const match = WAKE_WORD_PATTERN.exec(trimmed);
  if (!match) return { matched: false, command: '' };

  const before = trimmed
    .slice(0, match.index)
    .replace(/[\s,.:;!?-]+$/, '')
    .trim();
  const after = trimmed
    .slice(match.index + match[0].length)
    .replace(/^[\s,.:;!?-]+/, '')
    .trim();

  const command = [before, after].filter(Boolean).join(' ').trim();
  return { matched: true, command };
}
