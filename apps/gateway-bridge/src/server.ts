import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Ignore malformed .env
  }
}
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
  '.vrm': 'model/gltf-binary',
  '.glb': 'model/gltf-binary',
  '.json': 'application/json',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
import { buildTimeline, type OlinEmotion } from '@oline/avatar-core';
import { AuthError, AuthManager, normalizeWaPhone, type AuthUser } from './auth.js';
import {
  detectEmotion,
  extractEmotionAndCleanReply,
  extractWakeWordCommand,
  getAntiGhostSpeech,
  loadHermesConfig,
  NOTAKER_WHISPER_PROMPT,
  queryHermesGateway,
  splitSentences,
  synthesizeCachedSpeech,
  synthesizeSpeechBase64,
  transcribeAudioBase64,
  type HermesConfig,
} from './hermes.js';

function bridgeLog(tag: string, sessionId: string, detail: string): void {
  console.log(`[${new Date().toISOString()}] [gateway-bridge] [${tag}] (${sessionId}) ${detail}`);
}

const FOLLOW_UP_WINDOW_MS = 20_000;

export interface BridgeServerHandle {
  port: number;
  close: () => Promise<void>;
}

export interface BridgeServerOptions {
  authRequired?: boolean;
  dataDir?: string;
  authManager?: AuthManager;
  remoteSshHost?: string;
}

const API_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function sendJson(ws: WebSocket, type: string, sessionId: string, payload: unknown): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    JSON.stringify({
      type,
      sessionId,
      timestamp: new Date().toISOString(),
      payload,
    }),
  );
}

function sendApiJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, {
    ...API_CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(body));
}

function extractBearerToken(req: http.IncomingMessage): string {
  const header = req.headers.authorization;
  if (!header) return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 64 * 1024) {
      throw new AuthError(413, 'Payload terlalu besar.');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AuthError(400, 'Body JSON harus berupa object.');
    }
    return parsed as Record<string, any>;
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError(400, 'Body JSON tidak valid.');
  }
}

async function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  urlPath: string,
  auth: AuthManager,
): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.writeHead(204, API_CORS_HEADERS);
    res.end();
    return;
  }

  try {
    if (urlPath === '/api/auth/redeem' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await auth.redeemMagicCode(
        String(body.code || ''),
        body.deviceId ? String(body.deviceId) : undefined,
      );
      sendApiJson(res, 200, {
        ok: true,
        sessionToken: result.sessionToken,
        user: result.user,
      });
      return;
    }

    if (urlPath === '/api/auth/me' && method === 'GET') {
      const token = extractBearerToken(req);
      const session = auth.getSession(token);
      if (!session) {
        sendApiJson(res, 401, { ok: false, error: 'Sesi tidak valid atau belum login.' });
        return;
      }
      sendApiJson(res, 200, {
        ok: true,
        user: {
          phone: session.phone,
          ...(session.name ? { name: session.name } : {}),
          role: session.role,
          hermesSessionKey: session.hermesSessionKey,
        },
      });
      return;
    }

    if (urlPath === '/api/auth/logout' && method === 'POST') {
      const token = extractBearerToken(req);
      if (!token) {
        sendApiJson(res, 401, { ok: false, error: 'Token otorisasi wajib disertakan.' });
        return;
      }
      const revoked = auth.revokeSession(token);
      sendApiJson(res, 200, { ok: true, revoked });
      return;
    }

    sendApiJson(res, 404, { ok: false, error: 'Endpoint tidak ditemukan.' });
  } catch (err) {
    if (err instanceof AuthError) {
      sendApiJson(res, err.statusCode, { ok: false, error: err.message });
      return;
    }
    sendApiJson(res, 500, { ok: false, error: 'Terjadi kesalahan internal server.' });
  }
}

export function startBridgeServer(
  port = Number(process.env.PORT || 8789),
  host = process.env.HOST || '0.0.0.0',
  cfg: HermesConfig = loadHermesConfig(),
  options?: BridgeServerOptions,
): Promise<BridgeServerHandle> {
  const webTvDist = path.resolve(__dirname, '../../web-tv/dist');
  const authRequired =
    options?.authRequired ??
    cfg.authRequired ??
    process.env.OLINE_AUTH_REQUIRED !== 'false';
  const auth =
    options?.authManager ??
    new AuthManager({
      dataDir: options?.dataDir ?? process.env.OLINE_AUTH_DATA_DIR,
      remoteSshHost: options?.remoteSshHost,
    });
  const clientsByPhone = new Map<string, Set<{ ws: WebSocket; getSessionId: () => string }>>();
  const registerPhoneClient = (phone: string, entry: { ws: WebSocket; getSessionId: () => string }) => {
    let set = clientsByPhone.get(phone);
    if (!set) {
      set = new Set();
      clientsByPhone.set(phone, set);
    }
    set.add(entry);
  };
  const unregisterPhoneClient = (phone: string | undefined, entry: { ws: WebSocket; getSessionId: () => string }) => {
    if (!phone) return;
    const set = clientsByPhone.get(phone);
    if (!set) return;
    set.delete(entry);
    if (set.size === 0) clientsByPhone.delete(phone);
  };

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'oline-gateway-bridge',
          hermesTarget: cfg.baseUrl,
          authRequired,
        }),
      );
      return;
    }

    if (urlPath === '/api/notify' && req.method === 'POST') {
      const jsonHeaders = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) {
        const authHeader = String(req.headers.authorization || '');
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (token !== cfg.apiKey) {
          res.writeHead(401, jsonHeaders);
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }
      }
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      req.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes <= 256 * 1024) chunks.push(chunk);
      });
      req.on('end', () => {
        void (async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
              phone?: string;
              sessionKey?: string;
              text?: string;
              emotion?: OlinEmotion;
            };
            const rawSessionKey = String(body.sessionKey || '');
            if (rawSessionKey.includes(':group:') || rawSessionKey.includes('@g.us')) {
              res.writeHead(400, jsonHeaders);
              res.end(JSON.stringify({ ok: false, error: 'Notifikasi grup tidak diizinkan; hanya DM per-user.' }));
              return;
            }
            let rawPhone = String(body.phone || '');
            if (!rawPhone && rawSessionKey) {
              const dmMatch = rawSessionKey.match(/:dm:([0-9+]+)$/);
              if (dmMatch) rawPhone = dmMatch[1];
            }
            const targetPhone = normalizeWaPhone(rawPhone);
            if (!/^628\d{7,13}$/.test(targetPhone)) {
              res.writeHead(400, jsonHeaders);
              res.end(JSON.stringify({ ok: false, error: 'Nomor WhatsApp user (phone) tidak valid atau kosong.' }));
              return;
            }
            const rawText = String(body.text || '').trim();
            if (!rawText) {
              res.writeHead(400, jsonHeaders);
              res.end(JSON.stringify({ ok: false, error: 'Teks reminder tidak boleh kosong.' }));
              return;
            }
            const { emotion: parsedEmotion, text: cleanText } = extractEmotionAndCleanReply(rawText);
            const emotion = body.emotion || parsedEmotion || 'greeting';
            const targets = Array.from(clientsByPhone.get(targetPhone) ?? []).filter(
              (c) => c.ws.readyState === WebSocket.OPEN,
            );
            for (const target of targets) {
              void emitAssistantReply(target.ws, target.getSessionId(), cleanText, emotion);
            }
            bridgeLog('NOTIFY_USER', targetPhone, `delivered=${targets.length} len=${cleanText.length}`);
            res.writeHead(200, jsonHeaders);
            res.end(JSON.stringify({ ok: true, phone: targetPhone, deliveredClients: targets.length }));
          } catch {
            res.writeHead(400, jsonHeaders);
            res.end(JSON.stringify({ ok: false, error: 'Invalid request body' }));
          }
        })();
      });
      return;
    }

    if (urlPath === '/api/notaker/transcribe') {
      const origin = req.headers.origin;
      const corsHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }
      if (req.method === 'POST') {
        if (authRequired) {
          const authHeader = String(req.headers.authorization || '');
          const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
          if (!auth.getSession(token)) {
            res.writeHead(401, corsHeaders);
            res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
            return;
          }
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        req.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes <= 6 * 1024 * 1024) chunks.push(chunk);
        });
        req.on('end', () => {
          void (async () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
                base64?: string;
                mimeType?: string;
                speaker?: string;
                context?: string;
              };
              const base64 = String(body.base64 || '');
              const mimeType = String(body.mimeType || 'audio/wav');
              const speaker = String(body.speaker || 'Rapat');
              const extraContext = String(body.context || '').trim().slice(-180);
              const prompt = extraContext
                ? `${NOTAKER_WHISPER_PROMPT} Konteks sebelumnya: ${extraContext}`
                : NOTAKER_WHISPER_PROMPT;
              const text = base64
                ? await transcribeAudioBase64(base64, mimeType, cfg, prompt)
                : '';
              res.writeHead(200, corsHeaders);
              res.end(JSON.stringify({ ok: true, text, speaker }));
            } catch {
              res.writeHead(400, corsHeaders);
              res.end(JSON.stringify({ ok: false, error: 'Invalid request body' }));
            }
          })();
        });
        return;
      }
    }

    if (urlPath.startsWith('/api/')) {
      void handleApiRequest(req, res, urlPath, auth);
      return;
    }

    if (fs.existsSync(webTvDist)) {
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(webTvDist, rel);
      if (fullPath.startsWith(webTvDist) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  const turnGenMap = new WeakMap<WebSocket, number>();
  const getTurnGen = (sock: WebSocket) => turnGenMap.get(sock) ?? 0;
  const bumpTurnGen = (sock: WebSocket) => {
    const next = getTurnGen(sock) + 1;
    turnGenMap.set(sock, next);
    return next;
  };

  wss.on('connection', (ws) => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let sessionId = `sess-${Math.random().toString(36).slice(2, 10)}`;
    let activeUser: AuthUser | null = null;
    let followUpUntil = 0;
    const clientEntry = { ws, getSessionId: () => sessionId };
    ws.on('close', () => {
      unregisterPhoneClient(activeUser?.phone, clientEntry);
    });

    ws.on('message', async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg.sessionId) sessionId = String(msg.sessionId);

      if (msg.type === 'ping') {
        sendJson(ws, 'pong', sessionId, {});
        return;
      }

      if (msg.type === 'interrupt') {
        bumpTurnGen(ws);
        followUpUntil = Date.now() + FOLLOW_UP_WINDOW_MS;
        bridgeLog('INTERRUPT', sessionId, 'user barged in; extending follow-up 20s');
        sendJson(ws, 'state', sessionId, { state: 'listening' });
        sendJson(ws, 'wake_window', sessionId, {
          active: true,
          expiresInMs: FOLLOW_UP_WINDOW_MS,
        });
        return;
      }

      if (msg.type === 'hello') {
        const authToken = msg.payload?.authToken ? String(msg.payload.authToken) : '';
        const session = authToken ? auth.getSession(authToken) : null;
        if (session) {
          unregisterPhoneClient(activeUser?.phone, clientEntry);
          activeUser = {
            phone: session.phone,
            ...(session.name ? { name: session.name } : {}),
            role: session.role,
            hermesSessionKey: session.hermesSessionKey,
          };
          registerPhoneClient(activeUser.phone, clientEntry);
        } else {
          unregisterPhoneClient(activeUser?.phone, clientEntry);
          activeUser = null;
        }

        sendJson(ws, 'welcome', sessionId, {
          sessionId,
          hermesTarget: cfg.baseUrl,
          online: true,
        });

        if (activeUser && session) {
          sendJson(ws, 'auth_ok', sessionId, {
            sessionToken: session.token,
            user: activeUser,
          });
        } else if (authRequired) {
          sendJson(ws, 'auth_required', sessionId, {
            required: true,
            ...(authToken
              ? { reason: 'Sesi login tidak valid atau telah berakhir.' }
              : {}),
          });
        }
        return;
      }

      if (msg.type === 'auth_redeem') {
        const code = String(msg.payload?.code || '').trim();
        const deviceId = msg.payload?.deviceId ? String(msg.payload.deviceId) : undefined;
        try {
          const result = await auth.redeemMagicCode(code, deviceId);
          unregisterPhoneClient(activeUser?.phone, clientEntry);
          activeUser = result.user;
          registerPhoneClient(activeUser.phone, clientEntry);
          sendJson(ws, 'auth_ok', sessionId, {
            sessionToken: result.sessionToken,
            user: result.user,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Magic Code tidak valid.';
          sendJson(ws, 'auth_required', sessionId, {
            required: true,
            reason,
          });
        }
        return;
      }

      if (msg.type === 'wake') {
        sendJson(ws, 'state', sessionId, { state: 'listening' });
        sendJson(ws, 'expression', sessionId, { emotion: 'greeting' });
        return;
      }

      if (msg.type === 'text_input') {
        if (authRequired && !activeUser) {
          sendJson(ws, 'auth_required', sessionId, {
            required: true,
            reason: 'Silakan login dengan Magic Code terlebih dahulu.',
          });
          return;
        }
        const userText = String(msg.payload?.text || '').trim();
        if (!userText) return;
        await processUserTurn(ws, sessionId, userText, history, cfg, activeUser, false);
        return;
      }

      if (msg.type === 'audio_chunk') {
        if (authRequired && !activeUser) {
          sendJson(ws, 'auth_required', sessionId, {
            required: true,
            reason: 'Silakan login dengan Magic Code terlebih dahulu.',
          });
          return;
        }
        const base64 = String(msg.payload?.base64 || '').trim();
        const mimeType = String(msg.payload?.mimeType || 'audio/webm');
        const requireWakeWord = Boolean(msg.payload?.requireWakeWord);
        if (!base64) return;

        sendJson(ws, 'state', sessionId, { state: 'thinking' });
        sendJson(ws, 'expression', sessionId, { emotion: 'thinking' });
        const transcript = await transcribeAudioBase64(base64, mimeType, cfg);
        bridgeLog('STT', sessionId, transcript || '<empty>');
        if (!transcript) {
          sendJson(ws, 'state', sessionId, { state: 'idle' });
          sendJson(ws, 'expression', sessionId, { emotion: 'neutral' });
          return;
        }

        const now = Date.now();
        if (requireWakeWord && now > followUpUntil) {
          const { matched, command } = extractWakeWordCommand(transcript);
          if (!matched) {
            bridgeLog('WAKE_SKIP', sessionId, `no wake word in "${transcript}"`);
            sendJson(ws, 'state', sessionId, { state: 'idle' });
            sendJson(ws, 'expression', sessionId, { emotion: 'neutral' });
            sendJson(ws, 'wake_window', sessionId, { active: false, expiresInMs: 0 });
            return;
          }

          followUpUntil = Date.now() + FOLLOW_UP_WINDOW_MS;
          bridgeLog('WAKE_MATCH', sessionId, `command="${command}"`);
          sendJson(ws, 'wake_window', sessionId, {
            active: true,
            expiresInMs: FOLLOW_UP_WINDOW_MS,
          });

          if (!command) {
            await emitAssistantReply(ws, sessionId, 'Ya, ada yang bisa OLINe bantu?', 'greeting');
            return;
          }

          await processUserTurn(ws, sessionId, command, history, cfg, activeUser, true);
          return;
        }

        followUpUntil = Date.now() + FOLLOW_UP_WINDOW_MS;
        bridgeLog('FOLLOWUP_TURN', sessionId, `transcript="${transcript}"`);
        sendJson(ws, 'wake_window', sessionId, {
          active: true,
          expiresInMs: FOLLOW_UP_WINDOW_MS,
        });
        await processUserTurn(ws, sessionId, transcript, history, cfg, activeUser, true);
      }
    });
  });

  async function emitAssistantReply(
    ws: WebSocket,
    sessionId: string,
    reply: string,
    emotion: OlinEmotion,
    myGen?: number,
  ): Promise<void> {
    if (myGen !== undefined && myGen !== getTurnGen(ws)) return;

    const rawChunks = splitSentences(reply, 3);
    const chunks = rawChunks.length > 0 ? rawChunks : [reply];

    // Synthesize chunk #0 BEFORE emitting assistant_text/speaking so text, audio, and lipsync start together
    for (let idx = 0; idx < chunks.length; idx++) {
      if (ws.readyState !== WebSocket.OPEN) break;
      if (myGen !== undefined && myGen !== getTurnGen(ws)) break;
      const sentence = chunks[idx];
      const timeline = buildTimeline(sentence, cfg.ttsSpeed);
      const tts =
        idx === 0
          ? await synthesizeCachedSpeech(sentence, cfg)
          : await synthesizeSpeechBase64(sentence, cfg);
      if (ws.readyState !== WebSocket.OPEN) break;
      if (myGen !== undefined && myGen !== getTurnGen(ws)) break;

      if (idx === 0) {
        sendJson(ws, 'expression', sessionId, { emotion });
        sendJson(ws, 'assistant_text', sessionId, { text: reply, emotion });
        sendJson(ws, 'state', sessionId, { state: 'speaking' });
      }

      bridgeLog('TTS_CHUNK', sessionId, `idx=${idx}/${chunks.length - 1} bytes=${tts.audioBase64?.length ?? 0}`);
      sendJson(ws, 'tts_chunk', sessionId, {
        text: sentence,
        audioBase64: tts.audioBase64,
        mimeType: tts.mimeType,
        cues: timeline.cues,
        durationSec: timeline.duration,
        isFinal: idx === chunks.length - 1,
      });
    }
  }

  let antiGhostIdx = 0;

  async function processUserTurn(
    ws: WebSocket,
    sessionId: string,
    userText: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    hermesCfg: HermesConfig,
    activeUser: AuthUser | null,
    isVoiceTurn = false,
  ): Promise<void> {
    const myGen = bumpTurnGen(ws);
    sendJson(ws, 'stt_final', sessionId, { text: userText });

    const tvCmd = detectTvAction(userText);
    if (tvCmd) {
      sendJson(ws, 'tv_action', sessionId, tvCmd.payload);
      await emitAssistantReply(ws, sessionId, tvCmd.reply, 'helpful', myGen);
      sendJson(ws, 'state', sessionId, { state: 'idle' });
      sendJson(ws, 'wake_window', sessionId, { active: true, expiresInMs: 20000 });
      return;
    }

    sendJson(ws, 'state', sessionId, { state: 'thinking' });
    sendJson(ws, 'expression', sessionId, { emotion: 'thinking' });

    let replySettled = false;
    let antiGhostTimer: ReturnType<typeof setTimeout> | undefined;
    if (isVoiceTurn) {
      const idx = antiGhostIdx++;
      antiGhostTimer = setTimeout(() => {
        if (replySettled || myGen !== getTurnGen(ws) || ws.readyState !== WebSocket.OPEN) return;
        void getAntiGhostSpeech(idx, hermesCfg).then((filler) => {
          if (replySettled || myGen !== getTurnGen(ws) || ws.readyState !== WebSocket.OPEN) return;
          const timeline = buildTimeline(filler.text, hermesCfg.ttsSpeed);
          sendJson(ws, 'tts_chunk', sessionId, {
            text: filler.text,
            audioBase64: filler.audioBase64,
            mimeType: filler.mimeType,
            cues: timeline.cues,
            durationSec: timeline.duration,
            isFinal: false,
          });
        });
      }, 1200);
    }

    const effectivePrompt =
      userText.startsWith('Berikut transkrip mentah rapat POSDIGI') &&
      !userText.includes('google-docs-api')
        ? `${userText}\n\n[INSTRUKSI SISTEM]: Setelah menyusun MOM di atas, WAJIB otomatis buatkan dokumen Google Docs menggunakan skill google-docs-api / google-workspace (judul "MOM Rapat POSDIGI - ${new Date().toISOString().slice(0, 16).replace('T', ' ')}" atau sesuai topik rapat), atur akses link agar bisa dibuka, lalu sertakan link Google Docs (https://docs.google.com/...) di dalam jawaban Anda.`
        : userText;

    let reply = '';
    try {
      const res = await queryHermesGateway(
        effectivePrompt,
        history,
        hermesCfg,
        activeUser?.hermesSessionKey,
        activeUser,
      );
      reply = res.reply;
    } finally {
      replySettled = true;
      if (antiGhostTimer) clearTimeout(antiGhostTimer);
    }

    if (myGen !== getTurnGen(ws)) return;
    history.push({ role: 'user', content: userText });
    history.push({ role: 'assistant', content: reply });

    const { emotion, text: cleanReply } = extractEmotionAndCleanReply(reply);
    const widgetMatch = cleanReply.match(/\[\[WIDGET:([^|\]]+)\|([^\]]+)\]\]/i);
    const finalReply = widgetMatch
      ? cleanReply.replace(widgetMatch[0], '').trim()
      : cleanReply;

    if (widgetMatch) {
      sendJson(ws, 'tv_widget', sessionId, {
        title: widgetMatch[1].trim(),
        body: widgetMatch[2].trim(),
      });
    } else if (/\b(tampilkan|pasang|ubah|set|update)\s+(?:ke\s+|di\s+)?widget\b/i.test(userText)) {
      sendJson(ws, 'tv_widget', sessionId, {
        title: 'Info OLINe',
        body: finalReply,
      });
    }

    await emitAssistantReply(ws, sessionId, finalReply, emotion, myGen);
  }

  function detectTvAction(text: string): {
    payload: {
      action:
        | 'open_app'
        | 'youtube_search'
        | 'volume_up'
        | 'volume_down'
        | 'mute'
        | 'media_play_pause'
        | 'media_next'
        | 'media_prev';
      query?: string;
    };
    reply: string;
  } | null {
    const clean = text.trim();
    const low = clean.toLowerCase();

    const ytSearch =
      /^(?:tolong\s+)?(?:cari(?:kan)?|putar(?:kan)?|play|nonton)\s+(.+?)\s+di\s+youtube\b/i.exec(clean) ||
      /^(?:youtube)\s+(.+)$/i.exec(clean);
    if (ytSearch?.[1]) {
      const q = ytSearch[1].trim();
      return {
        payload: { action: 'youtube_search', query: q },
        reply: `Siap, OLINe carikan ${q} di YouTube ya.`,
      };
    }

    const openMatch = /^(?:tolong\s+)?(?:buka|open|jalankan)\s+(?:aplikasi\s+)?([a-z0-9 .+-]{2,30})$/i.exec(clean);
    if (openMatch?.[1]) {
      const appName = openMatch[1].trim();
      if (/youtube|netflix|spotify|disney|prime|vidio|vision|browser|chrome|pengaturan|settings/i.test(appName)) {
        return {
          payload: { action: 'open_app', query: appName },
          reply: `Siap, membuka ${appName} di TV ya.`,
        };
      }
    }

    if (/\b(besarkan|naikkan|kencangkan|tambah)\s+(suara|volume)\b|\bvolume up\b/i.test(low)) {
      return { payload: { action: 'volume_up' }, reply: 'Siap, volume dinaikkan.' };
    }
    if (/\b(kecilkan|turunkan|pelankan|kurangi)\s+(suara|volume)\b|\bvolume down\b/i.test(low)) {
      return { payload: { action: 'volume_down' }, reply: 'Siap, volume diturunkan.' };
    }
    if (/\b(mute|bisukan|senyap(?:kan)?|matikan suara)\b/i.test(low)) {
      return { payload: { action: 'mute' }, reply: 'Siap, mode senyap diaktifkan.' };
    }
    if (/^(?:pause|jeda|berhenti|lanjut(?:kan)?|play|putar)$/i.test(low)) {
      return { payload: { action: 'media_play_pause' }, reply: 'Siap.' };
    }
    if (/^(?:next|berikutnya|lewati|skip)$/i.test(low)) {
      return { payload: { action: 'media_next' }, reply: 'Siap, lanjut ke berikutnya.' };
    }
    if (/^(?:previous|sebelumnya|kembali)$/i.test(low)) {
      return { payload: { action: 'media_prev' }, reply: 'Siap, kembali ke sebelumnya.' };
    }
    return null;
  }

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        port: actualPort,
        close: () =>
          new Promise<void>((resClose) => {
            for (const client of wss.clients) {
              client.terminate();
            }
            wss.close(() => {
              server.close(() => resClose());
              if (typeof server.closeAllConnections === 'function') {
                server.closeAllConnections();
              }
            });
          }),
      });
    });
  });
}

// Run directly when executed as entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  startBridgeServer().then((handle) => {
    console.log(`[gateway-bridge] Listening on ws://127.0.0.1:${handle.port}/ws`);
  });
}
