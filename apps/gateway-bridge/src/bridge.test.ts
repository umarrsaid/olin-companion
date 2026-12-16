import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
(globalThis as any).WebSocket ??= WebSocket;
import { OlinGatewayClient, type OutboundMessage } from '@oline/avatar-core';
import { AuthError, AuthManager, normalizeWaPhone, type ExecFileFn } from './auth.js';
import {
  detectEmotion,
  extractEmotionAndCleanReply,
  extractWakeWordCommand,
  loadHermesConfig,
  splitSentences,
} from './hermes.js';
import { startBridgeServer } from './server.js';

function createTempAuthDir(allowedConfig?: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oline-bridge-test-'));
  const defaultAllowed = {
    super_user: '6281223118683',
    allowed_users: [
      '6281223118683',
      '628111101318',
      '6281383300700',
      '6287743935637',
    ],
    call_authorized_users: {
      '6281223118683': 'Umang (Superuser)',
      '6281383300700': 'Kang Lukman',
    },
    amprok_users: {
      '6287743935637': {
        name: 'Riski',
        role: 'Dev Amprok',
      },
    },
  };
  fs.writeFileSync(
    path.join(dir, 'allowed_users.json'),
    JSON.stringify(allowedConfig ?? defaultAllowed, null, 2),
    'utf8',
  );
  return dir;
}

test('gateway-bridge WebSocket handshake, wake, and text_input -> tts_chunk flow', async () => {
  const tmpDir = createTempAuthDir();
  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: 'http://127.0.0.1:1/unreachable',
      fallbackUrl: undefined,
      apiKey: 'test',
      sessionKey: 'test',
      model: 'test',
      suaraTtsUrl: undefined,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
    },
    { authRequired: false, dataDir: tmpDir },
  );

  const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  const received: Array<{ type: string; payload: any }> = [];

  try {
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'hello',
            sessionId: 'test-sess',
            timestamp: new Date().toISOString(),
            payload: { platform: 'desktop', deviceId: 'mac-dev', version: '0.1.0' },
          }),
        );
        ws.send(
          JSON.stringify({
            type: 'text_input',
            sessionId: 'test-sess',
            timestamp: new Date().toISOString(),
            payload: { text: 'Halo OLIN' },
          }),
        );
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString('utf8'));
        received.push(msg);
        if (msg.type === 'tts_chunk' && msg.payload?.isFinal === true) resolve();
      });
    });

    const types = received.map((m) => m.type);
    assert.ok(types.includes('welcome'), 'should emit welcome');
    assert.ok(types.includes('stt_final'), 'should emit stt_final');
    assert.ok(types.includes('assistant_text'), 'should emit assistant_text');
    assert.ok(types.includes('tts_chunk'), 'should emit tts_chunk');

    const chunks = received.filter((m) => m.type === 'tts_chunk');
    assert.ok(chunks.length >= 1, 'should emit at least one tts_chunk');
    for (const chunk of chunks) {
      assert.ok(
        Array.isArray(chunk.payload.cues) && chunk.payload.cues.length > 0,
        'tts_chunk must carry viseme cues',
      );
    }
    assert.equal(chunks[chunks.length - 1].payload.isFinal, true);
  } finally {
    ws.close();
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectEmotion covers laugh, happy, sad, thinking, and neutral', () => {
  assert.equal(detectEmotion('Haha lucu banget sih!'), 'laugh');
  assert.equal(detectEmotion('Wkwk bikin ketawa 😂'), 'laugh');
  assert.equal(detectEmotion('Hehe mantap 🤣 😄'), 'laugh');
  assert.equal(detectEmotion('Halo, haha senang bertemu!'), 'laugh');

  assert.equal(detectEmotion('Halo! Selamat datang, senang siap membantu 😊'), 'happy');
  assert.equal(detectEmotion('Transaksi berhasil dan sukses.'), 'happy');

  assert.equal(detectEmotion('Maaf, permintaan gagal karena ada error.'), 'sad');
  assert.equal(detectEmotion('Mohon tunggu, sedang saya cek dan analisis dulu.'), 'thinking');
  assert.equal(detectEmotion('Baik, catatan sudah disimpan.'), 'neutral');
});

test('gateway-bridge audio_chunk with unreachable or empty STT returns state idle without crashing', async () => {
  const cases = [
    {
      sessionId: 'test-audio-unreachable',
      whisperSttUrl: 'http://127.0.0.1:1/unreachable',
      audioBytes: 512,
    },
    {
      sessionId: 'test-audio-empty',
      whisperSttUrl: undefined,
      audioBytes: 64,
    },
  ];

  for (const tc of cases) {
    const tmpDir = createTempAuthDir();
    const handle = await startBridgeServer(
      0,
      '127.0.0.1',
      {
        baseUrl: 'http://127.0.0.1:1/unreachable',
        fallbackUrl: undefined,
        apiKey: 'test',
        sessionKey: 'test',
        model: 'test',
        suaraTtsUrl: undefined,
        ttsVoice: 'id-ID-GadisNeural',
        ttsSpeed: 1.2,
        whisperSttUrl: tc.whisperSttUrl,
      },
      { authRequired: false, dataDir: tmpDir },
    );

    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    const received: Array<{ type: string; payload: any }> = [];

    try {
      await new Promise<void>((resolve, reject) => {
        ws.on('error', reject);
        ws.on('open', () => {
          ws.send(
            JSON.stringify({
              type: 'audio_chunk',
              sessionId: tc.sessionId,
              timestamp: new Date().toISOString(),
              payload: {
                mimeType: 'audio/webm',
                base64: Buffer.alloc(tc.audioBytes, 1).toString('base64'),
                isFinal: true,
              },
            }),
          );
        });
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8'));
          received.push(msg);
          if (msg.type === 'state' && msg.payload?.state === 'idle') {
            resolve();
          }
        });
      });

      const states = received.filter((m) => m.type === 'state').map((m) => m.payload?.state);
      assert.deepEqual(states, ['thinking', 'idle']);
      assert.equal(
        received.some(
          (m) => m.type === 'stt_final' || m.type === 'assistant_text' || m.type === 'tts_chunk',
        ),
        false,
      );
    } finally {
      ws.close();
      await handle.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('AuthManager normalizes Indonesian WA numbers, resolves names, and enforces single-use magic codes', async () => {
  assert.equal(normalizeWaPhone('0812-2311-8683'), '6281223118683');
  assert.equal(normalizeWaPhone('+62 813 8330 0700'), '6281383300700');
  assert.equal(normalizeWaPhone('6287743935637@s.whatsapp.net'), '6287743935637');

  const tmpDir = createTempAuthDir();
  try {
    const auth = new AuthManager({ dataDir: tmpDir, remoteSshHost: '' });

    const generated = auth.generateMagicCode({
      phone: '0813-8330-0700',
      createdBy: '6281223118683',
    });
    assert.match(generated.code, /^OLIN-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(generated.phone, '6281383300700');
    assert.equal(generated.name, 'Kang Lukman');
    assert.equal(generated.hermesSessionKey, 'agent:main:whatsapp:dm:6281383300700');

    const amprokCode = auth.generateMagicCode({
      phone: '087743935637',
      createdBy: '6281223118683',
    });
    assert.equal(amprokCode.name, 'Riski');

    const users = auth.listAllowedUsersWithStatus();
    const lukman = users.find((u) => u.phone === '6281383300700');
    assert.ok(lukman);
    assert.equal(lukman.hasPendingMagicCode, true);
    assert.equal(lukman.isSuperuser, false);

    // Redeem case-insensitively with whitespace
    const redeemed = await auth.redeemMagicCode(
      `  ${generated.code.toLowerCase()}  `,
      'tv-living-room',
    );
    assert.equal(redeemed.user.phone, '6281383300700');
    assert.equal(redeemed.user.name, 'Kang Lukman');
    assert.equal(redeemed.user.role, 'user');
    assert.equal(redeemed.user.hermesSessionKey, 'agent:main:whatsapp:dm:6281383300700');

    // Code is permanently burned after single use
    await assert.rejects(
      () => auth.redeemMagicCode(generated.code),
      /hangus|digunakan/i,
    );

    // Session lookup & logout
    const loadedSession = auth.getSession(redeemed.sessionToken);
    assert.ok(loadedSession);
    assert.equal(loadedSession.phone, '6281383300700');
    assert.equal(auth.revokeSession(redeemed.sessionToken), true);
    assert.equal(auth.getSession(redeemed.sessionToken), null);

    // Expired code is rejected
    const shortLived = auth.generateMagicCode({
      phone: '08111101318',
      createdBy: '6281223118683',
      ttlMinutes: 0.0001,
    });
    const magicCodesPath = path.join(tmpDir, 'magic_codes.json');
    const savedCodes = JSON.parse(fs.readFileSync(magicCodesPath, 'utf8'));
    const expTarget = savedCodes.find((c: any) => c.code === shortLived.code);
    expTarget.expiresAt = new Date(Date.now() - 10_000).toISOString();
    fs.writeFileSync(magicCodesPath, JSON.stringify(savedCodes, null, 2), 'utf8');
    await assert.rejects(() => auth.redeemMagicCode(shortLived.code), /kedaluwarsa/i);

    // Removing a user from allowed_users.json blocks pending code redemption
    const pendingForRemoved = auth.generateMagicCode({
      phone: '08111101318',
      createdBy: '6281223118683',
    });
    const allowedPath = path.join(tmpDir, 'allowed_users.json');
    const updatedAllowed = JSON.parse(fs.readFileSync(allowedPath, 'utf8'));
    updatedAllowed.allowed_users = updatedAllowed.allowed_users.filter(
      (p: string) => p !== '628111101318',
    );
    fs.writeFileSync(allowedPath, JSON.stringify(updatedAllowed, null, 2), 'utf8');
    await assert.rejects(
      () => auth.redeemMagicCode(pendingForRemoved.code),
      /tidak terdaftar/i,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AuthManager redeems remote magic codes via MAGIC_STORE_SSH / remoteSshHost and persists local session', async () => {
  const tmpDir = createTempAuthDir({
    super_user: '6281223118683',
    allowed_users: ['6281223118683'],
  });

  try {
    const sshCalls: Array<{ file: string; args: readonly string[] }> = [];
    const mockExecFile: ExecFileFn = (file, args, _options, callback) => {
      sshCalls.push({ file, args });
      const code = args[args.length - 1];
      if (code === 'OLIN-RMT123') {
        callback(
          null,
          JSON.stringify({
            ok: true,
            phone: '6285117008744',
            name: 'Rina Remote',
            role: 'user',
            hermesSessionKey: 'agent:main:whatsapp:dm:6285117008744',
          }),
          '',
        );
        return;
      }
      if (code === 'OLIN-USED99') {
        callback(
          new Error('remote exit 1'),
          JSON.stringify({ ok: false, error: 'Kode magic sudah digunakan.' }),
          '',
        );
        return;
      }
      if (code === 'OLIN-DOWN01') {
        callback(new Error('ssh timeout'), '', 'Connection timed out');
        return;
      }
      callback(null, JSON.stringify({ ok: false }), '');
    };

    const auth = new AuthManager({
      dataDir: tmpDir,
      env: { MAGIC_STORE_SSH: 'root@43.157.235.166' },
      execFileFn: mockExecFile,
    });
    assert.equal(auth.remoteSshHost, 'root@43.157.235.166');

    // Local magic code is redeemed locally without invoking SSH
    const localCode = auth.generateMagicCode({
      phone: '6281223118683',
      createdBy: '6281223118683',
    });
    const localRedeemed = await auth.redeemMagicCode(localCode.code, 'local-dev');
    assert.equal(localRedeemed.user.role, 'superuser');
    assert.equal(sshCalls.length, 0);

    // Invalid character pattern is rejected before SSH invocation
    await assert.rejects(
      () => auth.redeemMagicCode('OLIN-BAD;rm'),
      /tidak ditemukan|tidak valid/i,
    );
    assert.equal(sshCalls.length, 0);

    // Remote redeem hits ssh with exact non-shell argument array and persists session
    const remoteRedeemed = await auth.redeemMagicCode('  olin-rmt123  ', 'tv-lobby');
    assert.equal(sshCalls.length, 1);
    assert.equal(sshCalls[0].file, 'ssh');
    assert.deepEqual(sshCalls[0].args, [
      '-o',
      'ConnectTimeout=8',
      '-o',
      'BatchMode=yes',
      'root@43.157.235.166',
      'python3',
      '/opt/data/oline_companion_auth/magic_code.py',
      'redeem',
      'OLIN-RMT123',
    ]);
    assert.equal(remoteRedeemed.user.phone, '6285117008744');
    assert.equal(remoteRedeemed.user.name, 'Rina Remote');
    assert.equal(remoteRedeemed.user.role, 'user');
    assert.equal(
      remoteRedeemed.user.hermesSessionKey,
      'agent:main:whatsapp:dm:6285117008744',
    );

    // Session is persisted locally in sessions.json and retrievable via getSession
    const sessionsJson = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'sessions.json'), 'utf8'),
    );
    const saved = sessionsJson.find((s: any) => s.token === remoteRedeemed.sessionToken);
    assert.ok(saved);
    assert.equal(saved.deviceId, 'tv-lobby');
    assert.equal(saved.phone, '6285117008744');
    assert.equal(auth.getSession(remoteRedeemed.sessionToken)?.phone, '6285117008744');

    // Remote { ok: false, error } throws 401 AuthError even when exit code is non-zero
    await assert.rejects(
      () => auth.redeemMagicCode('OLIN-USED99'),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 401 &&
        err.message === 'Kode magic sudah digunakan.',
    );

    // Remote { ok: false } without error falls back to default 401 message
    await assert.rejects(
      () => auth.redeemMagicCode('OLIN-NONE00'),
      (err: unknown) =>
        err instanceof AuthError &&
        err.statusCode === 401 &&
        err.message === 'Magic code tidak valid.',
    );

    // SSH transport error without JSON raises 502 AuthError
    await assert.rejects(
      () => auth.redeemMagicCode('OLIN-DOWN01'),
      (err: unknown) => err instanceof AuthError && err.statusCode === 502,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP Auth API removes generation endpoints (404), enforces single-use redeem, session me/logout, and CORS', async () => {
  const tmpDir = createTempAuthDir();
  const auth = new AuthManager({ dataDir: tmpDir, remoteSshHost: '' });
  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: 'http://127.0.0.1:1/unreachable',
      fallbackUrl: undefined,
      apiKey: 'super-api-key',
      sessionKey: 'agent:main:whatsapp:dm:6281223118683',
      model: 'test',
      suaraTtsUrl: undefined,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
    },
    { authRequired: true, dataDir: tmpDir, authManager: auth },
  );

  const baseUrl = `http://127.0.0.1:${handle.port}`;

  try {
    // 1. CORS preflight
    const preflight = await fetch(`${baseUrl}/api/auth/redeem`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

    // 2. Removed endpoints MUST return 404 even with apiKey or superuser token
    const removedGenWithApiKey = await fetch(`${baseUrl}/api/auth/magic-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer super-api-key',
      },
      body: JSON.stringify({ phone: '081223118683' }),
    });
    assert.equal(removedGenWithApiKey.status, 404);

    const removedAllowedWithApiKey = await fetch(`${baseUrl}/api/auth/allowed-users`, {
      headers: { Authorization: 'Bearer super-api-key' },
    });
    assert.equal(removedAllowedWithApiKey.status, 404);

    // 3. Superuser redeems magic code generated internally (simulating WA DM Superuser store)
    const superGenerated = auth.generateMagicCode({
      phone: '081223118683',
      createdBy: '6281223118683',
    });
    const superRedeemRes = await fetch(`${baseUrl}/api/auth/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: superGenerated.code, deviceId: 'mac-umang' }),
    });
    assert.equal(superRedeemRes.status, 200);
    const superRedeemJson = (await superRedeemRes.json()) as any;
    assert.equal(superRedeemJson.user.role, 'superuser');
    assert.equal(
      superRedeemJson.user.hermesSessionKey,
      'agent:main:whatsapp:dm:6281223118683',
    );
    const superToken = superRedeemJson.sessionToken as string;

    // Removed endpoints also return 404 for superuser Bearer token
    const removedGenWithSuperToken = await fetch(`${baseUrl}/api/auth/magic-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superToken}`,
      },
      body: JSON.stringify({ phone: '08111101318' }),
    });
    assert.equal(removedGenWithSuperToken.status, 404);

    const removedAllowedWithSuperToken = await fetch(`${baseUrl}/api/auth/allowed-users`, {
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(removedAllowedWithSuperToken.status, 404);

    // 4. Regular user redeems code
    const userGenerated = auth.generateMagicCode({
      phone: '08111101318',
      createdBy: '6281223118683',
    });
    const redeemRes = await fetch(`${baseUrl}/api/auth/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: userGenerated.code, deviceId: 'tv-kamar' }),
    });
    assert.equal(redeemRes.status, 200);
    const redeemJson = (await redeemRes.json()) as any;
    assert.equal(redeemJson.ok, true);
    assert.equal(redeemJson.user.role, 'user');
    assert.equal(redeemJson.user.hermesSessionKey, 'agent:main:whatsapp:dm:628111101318');
    const userToken = redeemJson.sessionToken as string;

    // 5. Re-using the same magic code MUST fail (burned/hangus)
    const reuseRes = await fetch(`${baseUrl}/api/auth/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: userGenerated.code }),
    });
    assert.equal(reuseRes.status, 401);

    // 6. Unknown magic code fails with 401
    const unknownRes = await fetch(`${baseUrl}/api/auth/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'OLIN-XXXXXX' }),
    });
    assert.equal(unknownRes.status, 401);

    // 7. GET /api/auth/me works, logout revokes session
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as any;
    assert.equal(meJson.user.phone, '628111101318');

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(logoutRes.status, 200);

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(meAfterLogout.status, 401);
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WebSocket auth_redeem, hello authToken, single-use burn, and per-user hermesSessionKey routing', async () => {
  const tmpDir = createTempAuthDir();
  const capturedSessionKeys: string[] = [];
  const capturedUserTexts: string[] = [];

  // Mock hermes-gateway HTTP server
  const mockHermes = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const sessionKey = String(req.headers['x-hermes-session-key'] || '');
    capturedSessionKeys.push(sessionKey);
    const lastUser = [...(body.messages || [])].reverse().find((m: any) => m.role === 'user');
    capturedUserTexts.push(String(lastUser?.content || ''));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: `Halo, konteks WA Anda aktif (${sessionKey}).` } }],
      }),
    );
  });

  await new Promise<void>((resolve) => mockHermes.listen(0, '127.0.0.1', () => resolve()));
  const hermesPort = (mockHermes.address() as any).port;

  const auth = new AuthManager({ dataDir: tmpDir, remoteSshHost: '' });
  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: `http://127.0.0.1:${hermesPort}/v1`,
      fallbackUrl: undefined,
      apiKey: 'super-api-key',
      sessionKey: 'agent:main:whatsapp:dm:6281223118683',
      model: 'test',
      suaraTtsUrl: undefined,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
    },
    { authRequired: true, dataDir: tmpDir, authManager: auth },
  );

  // Generate codes via AuthManager (simulating codes stored on WhatsApp DM Superuser store)
  const riskiCode = auth.generateMagicCode({
    phone: '087743935637',
    createdBy: '6281223118683',
  });
  const lukmanCode = auth.generateMagicCode({
    phone: '081383300700',
    createdBy: '6281223118683',
  });
  const umangCode = auth.generateMagicCode({
    phone: '6281223118683',
    createdBy: '6281223118683',
  });
  const umangSession = await auth.redeemMagicCode(umangCode.code, 'umang-desktop');

  const wsUser = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  let wsSuper: WebSocket | null = null;

  try {
    const userMessages: Array<{ type: string; payload: any }> = [];

    const openWs = (ws: WebSocket) =>
      new Promise<void>((resolve, reject) => {
        if (ws.readyState === WebSocket.OPEN) {
          resolve();
          return;
        }
        ws.once('error', reject);
        ws.once('open', () => resolve());
      });

    const waitForMessage = (
      msgs: Array<{ type: string; payload: any }>,
      ws: WebSocket,
      predicate: (m: { type: string; payload: any }) => boolean,
      fromIndex = 0,
    ) =>
      new Promise<{ type: string; payload: any }>((resolve, reject) => {
        const existing = msgs.slice(fromIndex).find(predicate);
        if (existing) {
          resolve(existing);
          return;
        }
        const timer = setTimeout(
          () => reject(new Error(`Timeout waiting for WS message. Got: ${JSON.stringify(msgs)}`)),
          4000,
        );
        const onMsg = (raw: any) => {
          const parsed = JSON.parse(raw.toString('utf8'));
          if (predicate(parsed)) {
            clearTimeout(timer);
            ws.off('message', onMsg);
            resolve(parsed);
          }
        };
        ws.on('message', onMsg);
      });

    wsUser.on('message', (raw) => {
      userMessages.push(JSON.parse(raw.toString('utf8')));
    });

    await openWs(wsUser);

    // 1. Hello without authToken receives welcome + auth_required
    wsUser.send(
      JSON.stringify({
        type: 'hello',
        sessionId: 'riski-sess',
        timestamp: new Date().toISOString(),
        payload: { platform: 'desktop', deviceId: 'riski-laptop', version: '0.1.0' },
      }),
    );
    await waitForMessage(userMessages, wsUser, (m) => m.type === 'auth_required');

    // 2. Unauthenticated text_input and audio_chunk are blocked
    let beforeCount = userMessages.length;
    wsUser.send(
      JSON.stringify({
        type: 'text_input',
        sessionId: 'riski-sess',
        timestamp: new Date().toISOString(),
        payload: { text: 'Halo sebelum login' },
      }),
    );
    await waitForMessage(
      userMessages,
      wsUser,
      (m) => m.type === 'auth_required' && Boolean(m.payload?.reason),
      beforeCount,
    );

    beforeCount = userMessages.length;
    wsUser.send(
      JSON.stringify({
        type: 'audio_chunk',
        sessionId: 'riski-sess',
        timestamp: new Date().toISOString(),
        payload: {
          mimeType: 'audio/webm',
          base64: Buffer.alloc(64, 1).toString('base64'),
          isFinal: true,
        },
      }),
    );
    await waitForMessage(
      userMessages,
      wsUser,
      (m) => m.type === 'auth_required' && Boolean(m.payload?.reason),
      beforeCount,
    );
    assert.equal(capturedUserTexts.length, 0, 'Unauthenticated input must not reach Hermes');

    // 3. Redeem magic code via WS auth_redeem -> auth_ok
    wsUser.send(
      JSON.stringify({
        type: 'auth_redeem',
        sessionId: 'riski-sess',
        timestamp: new Date().toISOString(),
        payload: { code: riskiCode.code, deviceId: 'riski-laptop' },
      }),
    );
    const authOkMsg = await waitForMessage(userMessages, wsUser, (m) => m.type === 'auth_ok');
    assert.equal(authOkMsg.payload.user.phone, '6287743935637');
    assert.equal(authOkMsg.payload.user.name, 'Riski');
    assert.equal(
      authOkMsg.payload.user.hermesSessionKey,
      'agent:main:whatsapp:dm:6287743935637',
    );

    // 3b. Re-using the same code via WS fails with auth_required reason
    beforeCount = userMessages.length;
    wsUser.send(
      JSON.stringify({
        type: 'auth_redeem',
        sessionId: 'riski-sess',
        timestamp: new Date().toISOString(),
        payload: { code: riskiCode.code, deviceId: 'riski-laptop' },
      }),
    );
    const reuseWsMsg = await waitForMessage(
      userMessages,
      wsUser,
      (m) => m.type === 'auth_required' && Boolean(m.payload?.reason),
      beforeCount,
    );
    assert.match(String(reuseWsMsg.payload.reason), /hangus|digunakan/i);

    // 4. Send authenticated text_input -> routed with Riski's WA session key
    wsUser.send(
      JSON.stringify({
        type: 'text_input',
        sessionId: 'riski-sess',
        timestamp: new Date().toISOString(),
        payload: { text: 'Cek progres Amprok' },
      }),
    );
    await waitForMessage(userMessages, wsUser, (m) => m.type === 'tts_chunk');
    assert.deepEqual(capturedSessionKeys, ['agent:main:whatsapp:dm:6287743935637']);
    assert.deepEqual(capturedUserTexts, ['Cek progres Amprok']);

    // 5. Superuser connects with authToken in hello and chats using Umang's session key
    wsSuper = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    const superMessages: Array<{ type: string; payload: any }> = [];
    wsSuper.on('message', (raw) => {
      superMessages.push(JSON.parse(raw.toString('utf8')));
    });
    await openWs(wsSuper);

    wsSuper.send(
      JSON.stringify({
        type: 'hello',
        sessionId: 'umang-sess',
        timestamp: new Date().toISOString(),
        payload: {
          platform: 'desktop',
          deviceId: 'umang-mac',
          version: '0.1.0',
          authToken: umangSession.sessionToken,
        },
      }),
    );
    const superAuthOk = await waitForMessage(superMessages, wsSuper, (m) => m.type === 'auth_ok');
    assert.equal(superAuthOk.payload.user.role, 'superuser');

    wsSuper.send(
      JSON.stringify({
        type: 'text_input',
        sessionId: 'umang-sess',
        timestamp: new Date().toISOString(),
        payload: { text: '/magic 081383300700' },
      }),
    );
    const superChatReply = await waitForMessage(
      superMessages,
      wsSuper,
      (m) => m.type === 'tts_chunk',
    );
    assert.match(
      String(superChatReply.payload.text),
      /agent:main:whatsapp:dm:6281223118683/,
    );
    assert.deepEqual(capturedSessionKeys, [
      'agent:main:whatsapp:dm:6287743935637',
      'agent:main:whatsapp:dm:6281223118683',
    ]);
    assert.deepEqual(capturedUserTexts, ['Cek progres Amprok', '/magic 081383300700']);

    // 6. Redeem magic code via OlinGatewayClient and verify auto hello authToken reconnect
    const clientMsgs: OutboundMessage[] = [];
    const client = new OlinGatewayClient({
      url: `ws://127.0.0.1:${handle.port}/ws`,
      platform: 'tv',
      deviceId: 'tv-lukman',
      onMessage: (msg) => {
        clientMsgs.push(msg);
      },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('OlinGatewayClient auth_required timeout')), 3000);
        const interval = setInterval(() => {
          if (clientMsgs.some((m) => m.type === 'auth_required')) {
            clearInterval(interval);
            clearTimeout(timer);
            resolve();
          }
        }, 10);
      });

      client.redeemMagicCode(lukmanCode.code);
      const clientAuthOk = await new Promise<Extract<OutboundMessage, { type: 'auth_ok' }>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('OlinGatewayClient auth_ok timeout')), 3000);
        const interval = setInterval(() => {
          const hit = clientMsgs.find((m): m is Extract<OutboundMessage, { type: 'auth_ok' }> => m.type === 'auth_ok');
          if (hit) {
            clearInterval(interval);
            clearTimeout(timer);
            resolve(hit);
          }
        }, 10);
      });
      assert.equal(clientAuthOk.payload.user.phone, '6281383300700');
      assert.equal(clientAuthOk.payload.user.name, 'Kang Lukman');
      assert.equal(clientAuthOk.payload.user.hermesSessionKey, 'agent:main:whatsapp:dm:6281383300700');
      client.setAuthToken(clientAuthOk.payload.sessionToken);

      // Reconnecting with saved authToken automatically authenticates via hello
      const reconnectedMsgs: OutboundMessage[] = [];
      const reconnectedClient = new OlinGatewayClient({
        url: `ws://127.0.0.1:${handle.port}/ws`,
        platform: 'tv',
        deviceId: 'tv-lukman',
        authToken: clientAuthOk.payload.sessionToken,
        onMessage: (msg) => {
          reconnectedMsgs.push(msg);
        },
      });
      try {
        const autoAuth = await new Promise<Extract<OutboundMessage, { type: 'auth_ok' }>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('OlinGatewayClient auto hello auth_ok timeout')), 3000);
          const interval = setInterval(() => {
            const hit = reconnectedMsgs.find((m): m is Extract<OutboundMessage, { type: 'auth_ok' }> => m.type === 'auth_ok');
            if (hit) {
              clearInterval(interval);
              clearTimeout(timer);
              resolve(hit);
            }
          }, 10);
        });
        assert.equal(autoAuth.payload.user.phone, '6281383300700');
      } finally {
        reconnectedClient.dispose();
      }
    } finally {
      client.dispose();
    }
  } finally {
    wsUser.close();
    wsSuper?.close();
    await handle.close();
    await new Promise<void>((resolve) => {
      mockHermes.close(() => resolve());
      if (typeof mockHermes.closeAllConnections === 'function') {
        mockHermes.closeAllConnections();
      }
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('loadHermesConfig omits hardcoded secrets and opts into self-signed TLS only when explicit', () => {
  const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;

  try {
    const defaultCfg = loadHermesConfig({});
    assert.equal(defaultCfg.apiKey, '');
    assert.equal(defaultCfg.whisperApiKey, '');
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);

    loadHermesConfig({ HERMES_ALLOW_SELF_SIGNED_TLS: 'false' });
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);

    const customCfg = loadHermesConfig({
      HERMES_API_KEY: 'env-hermes-key',
      WHISPER_API_KEY: 'env-whisper-key',
      HERMES_ALLOW_SELF_SIGNED_TLS: 'true',
    });
    assert.equal(customCfg.apiKey, 'env-hermes-key');
    assert.equal(customCfg.whisperApiKey, 'env-whisper-key');
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
  } finally {
    if (prevTls === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls;
    }
  }
});

test('extractWakeWordCommand matches OLIN variants and strips wake-word prefix', () => {
  assert.deepEqual(extractWakeWordCommand('Halo Olin, cek server'), {
    matched: true,
    command: 'cek server',
  });
  assert.deepEqual(extractWakeWordCommand('Hai Olin tolong cek cuaca hari ini'), {
    matched: true,
    command: 'tolong cek cuaca hari ini',
  });
  assert.deepEqual(extractWakeWordCommand('Hei OLINe: status gateway?'), {
    matched: true,
    command: 'status gateway?',
  });
  assert.deepEqual(extractWakeWordCommand('Olyn, jam berapa sekarang?'), {
    matched: true,
    command: 'jam berapa sekarang?',
  });
  assert.deepEqual(extractWakeWordCommand('Olin'), { matched: true, command: '' });
  assert.deepEqual(extractWakeWordCommand('Halo Olin!'), { matched: true, command: '' });
  assert.deepEqual(extractWakeWordCommand('tolong cek server sekarang'), {
    matched: false,
    command: '',
  });
  assert.deepEqual(extractWakeWordCommand('sedang main violin di rumah'), {
    matched: false,
    command: '',
  });
});

test('splitSentences splits multi-sentence text into up to 3 chunks and merges tiny fragments', () => {
  assert.deepEqual(splitSentences('   '), []);
  assert.deepEqual(splitSentences('Versi 1.2.3 di hermes.umang.my.id aktif.'), [
    'Versi 1.2.3 di hermes.umang.my.id aktif.',
  ]);
  assert.deepEqual(
    splitSentences('Halo! Server utama berjalan normal. Semua layanan siap digunakan.'),
    ['Halo! Server utama berjalan normal.', 'Semua layanan siap digunakan.'],
  );
  assert.deepEqual(
    splitSentences(
      'Server utama berjalan sangat normal. Basis data dalam kondisi sehat. Semua endpoint merespons cepat. Tidak ada gangguan layanan.',
      3,
    ),
    [
      'Server utama berjalan sangat normal.',
      'Basis data dalam kondisi sehat.',
      'Semua endpoint merespons cepat. Tidak ada gangguan layanan.',
    ],
  );
});

test('gateway-bridge streams multi-sentence tts_chunk with isFinal false then true', async () => {
  const tmpDir = createTempAuthDir();
  const ttsInputs: string[] = [];

  const mockHermes = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                'Server utama berjalan dengan lancar. Basis data dalam kondisi sehat. Semua layanan siap digunakan sekarang.',
            },
          },
        ],
      }),
    );
  });

  const mockTts = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    ttsInputs.push(String(body.input || ''));
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
    res.end(Buffer.alloc(256, 7));
  });

  await Promise.all([
    new Promise<void>((resolve) => mockHermes.listen(0, '127.0.0.1', () => resolve())),
    new Promise<void>((resolve) => mockTts.listen(0, '127.0.0.1', () => resolve())),
  ]);
  const hermesPort = (mockHermes.address() as any).port;
  const ttsPort = (mockTts.address() as any).port;

  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: `http://127.0.0.1:${hermesPort}/v1`,
      fallbackUrl: undefined,
      apiKey: 'test-key',
      sessionKey: 'test-sess',
      model: 'test-model',
      suaraTtsUrl: `http://127.0.0.1:${ttsPort}/v1/audio/speech`,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
    },
    { authRequired: false, dataDir: tmpDir },
  );

  const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  const received: Array<{ type: string; payload: any }> = [];

  try {
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'text_input',
            sessionId: 'stream-sess',
            timestamp: new Date().toISOString(),
            payload: { text: 'Cek seluruh layanan' },
          }),
        );
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString('utf8'));
        received.push(msg);
        if (msg.type === 'tts_chunk' && msg.payload?.isFinal === true) {
          resolve();
        }
      });
    });

    const ttsChunks = received.filter((m) => m.type === 'tts_chunk');
    assert.equal(ttsChunks.length, 3);
    assert.deepEqual(
      ttsChunks.map((c) => c.payload.isFinal),
      [false, false, true],
    );
    assert.deepEqual(
      ttsChunks.map((c) => c.payload.text),
      [
        'Server utama berjalan dengan lancar.',
        'Basis data dalam kondisi sehat.',
        'Semua layanan siap digunakan sekarang.',
      ],
    );
    assert.deepEqual(ttsInputs, [
      'Server utama berjalan dengan lancar.',
      'Basis data dalam kondisi sehat.',
      'Semua layanan siap digunakan sekarang.',
    ]);
    for (const chunk of ttsChunks) {
      assert.ok(chunk.payload.audioBase64, 'each chunk should carry synthesized audio');
      assert.ok(Array.isArray(chunk.payload.cues) && chunk.payload.cues.length > 0);
    }

    const assistantTextIdx = received.findIndex((m) => m.type === 'assistant_text');
    const firstChunkIdx = received.findIndex((m) => m.type === 'tts_chunk');
    assert.ok(assistantTextIdx !== -1 && assistantTextIdx < firstChunkIdx);
  } finally {
    ws.close();
    await handle.close();
    await Promise.all([
      new Promise<void>((resolve) => mockHermes.close(() => resolve())),
      new Promise<void>((resolve) => mockTts.close(() => resolve())),
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('gateway-bridge audio_chunk enforces wake-word gate and 20s follow-up window', async () => {
  const tmpDir = createTempAuthDir();
  const sttQueue = [
    'tolong cek cuaca hari ini',
    'Halo Olin',
    'cek server produksi',
    'Halo Olin, cek status layanan',
  ];
  const hermesQueries: string[] = [];

  const mockStt = http.createServer((_req, res) => {
    const nextText = sttQueue.shift() ?? '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: nextText }));
  });

  const mockHermes = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const lastUser = [...(body.messages || [])].reverse().find((m: any) => m.role === 'user');
    hermesQueries.push(String(lastUser?.content || ''));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'Semua layanan berjalan baik.' } }],
      }),
    );
  });

  await Promise.all([
    new Promise<void>((resolve) => mockStt.listen(0, '127.0.0.1', () => resolve())),
    new Promise<void>((resolve) => mockHermes.listen(0, '127.0.0.1', () => resolve())),
  ]);
  const sttPort = (mockStt.address() as any).port;
  const hermesPort = (mockHermes.address() as any).port;

  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: `http://127.0.0.1:${hermesPort}/v1`,
      fallbackUrl: undefined,
      apiKey: 'test-key',
      sessionKey: 'test-sess',
      model: 'test-model',
      suaraTtsUrl: undefined,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
      whisperSttUrl: `http://127.0.0.1:${sttPort}/v1/audio/transcriptions`,
    },
    { authRequired: false, dataDir: tmpDir },
  );

  const audioBase64 = Buffer.alloc(512, 1).toString('base64');
  const sendAudioTurn = (
    ws: WebSocket,
    msgs: Array<{ type: string; payload: any }>,
    stopPred: (m: { type: string; payload: any }) => boolean,
  ) => {
    const startIdx = msgs.length;
    ws.send(
      JSON.stringify({
        type: 'audio_chunk',
        sessionId: 'wake-sess',
        timestamp: new Date().toISOString(),
        payload: {
          mimeType: 'audio/webm',
          base64: audioBase64,
          isFinal: true,
          requireWakeWord: true,
        },
      }),
    );
    return new Promise<Array<{ type: string; payload: any }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS turn timeout')), 4000);
      const check = () => {
        const slice = msgs.slice(startIdx);
        if (slice.some(stopPred)) {
          clearTimeout(timer);
          ws.off('message', check);
          resolve(slice);
        }
      };
      ws.on('message', check);
    });
  };

  const ws1 = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  let ws2: WebSocket | undefined;

  try {
    const msgs1: Array<{ type: string; payload: any }> = [];
    ws1.on('message', (d) => msgs1.push(JSON.parse(d.toString('utf8'))));
    await new Promise<void>((resolve, reject) => {
      ws1.once('error', reject);
      ws1.once('open', () => resolve());
    });

    // 1. Speech without wake word is ignored and closes wake_window
    const turn1 = await sendAudioTurn(ws1, msgs1, (m) => m.type === 'wake_window');
    assert.ok(turn1.some((m) => m.type === 'state' && m.payload.state === 'idle'));
    assert.deepEqual(
      turn1.find((m) => m.type === 'wake_window')?.payload,
      { active: false, expiresInMs: 0 },
    );
    assert.equal(hermesQueries.length, 0);

    // 2. Wake word alone greets user and opens 20s follow-up window
    const turn2 = await sendAudioTurn(
      ws1,
      msgs1,
      (m) => m.type === 'tts_chunk' && m.payload?.isFinal === true,
    );
    assert.deepEqual(
      turn2.find((m) => m.type === 'wake_window')?.payload,
      { active: true, expiresInMs: 20_000 },
    );
    assert.equal(
      turn2.filter((m) => m.type === 'expression').at(-1)?.payload?.emotion,
      'greeting',
    );
    assert.equal(
      turn2.find((m) => m.type === 'assistant_text')?.payload?.text,
      'Ya, ada yang bisa OLINe bantu?',
    );
    assert.equal(hermesQueries.length, 0);

    // 3. Follow-up speech within 20s does NOT require wake word again
    const turn3 = await sendAudioTurn(
      ws1,
      msgs1,
      (m) => m.type === 'tts_chunk' && m.payload?.isFinal === true,
    );
    assert.deepEqual(
      turn3.find((m) => m.type === 'wake_window')?.payload,
      { active: true, expiresInMs: 20_000 },
    );
    assert.equal(turn3.find((m) => m.type === 'stt_final')?.payload?.text, 'cek server produksi');
    assert.deepEqual(hermesQueries, ['cek server produksi']);

    // 4. Fresh connection with wake word + inline command strips prefix before calling Hermes
    ws2 = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
    const msgs2: Array<{ type: string; payload: any }> = [];
    ws2.on('message', (d) => msgs2.push(JSON.parse(d.toString('utf8'))));
    await new Promise<void>((resolve, reject) => {
      ws2!.once('error', reject);
      ws2!.once('open', () => resolve());
    });
    const turn4 = await sendAudioTurn(
      ws2,
      msgs2,
      (m) => m.type === 'tts_chunk' && m.payload?.isFinal === true,
    );
    assert.deepEqual(
      turn4.find((m) => m.type === 'wake_window')?.payload,
      { active: true, expiresInMs: 20_000 },
    );
    assert.equal(turn4.find((m) => m.type === 'stt_final')?.payload?.text, 'cek status layanan');
    assert.deepEqual(hermesQueries, ['cek server produksi', 'cek status layanan']);
  } finally {
    ws1.close();
    ws2?.close();
    await handle.close();
    await Promise.all([
      new Promise<void>((resolve) => mockStt.close(() => resolve())),
      new Promise<void>((resolve) => mockHermes.close(() => resolve())),
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractEmotionAndCleanReply strips stage-direction cues into avatar emotions while preserving markdown', () => {
  const happyRes = extractEmotionAndCleanReply('*tersenyum ramah* Halo **Umang**, server aman!');
  assert.equal(happyRes.emotion, 'happy');
  assert.equal(happyRes.text, 'Halo **Umang**, server aman!');

  const laughRes = extractEmotionAndCleanReply('Wah lucu sekali (tertawa kecil) cek [panduan](https://posdigi.co.id).');
  assert.equal(laughRes.emotion, 'laugh');
  assert.equal(laughRes.text, 'Wah lucu sekali cek [panduan](https://posdigi.co.id).');

  const thinkRes = extractEmotionAndCleanReply('[berpikir] Sebentar ya, saya cek dulu.');
  assert.equal(thinkRes.emotion, 'thinking');
  assert.equal(thinkRes.text, 'Sebentar ya, saya cek dulu.');

  const blushRes = extractEmotionAndCleanReply('*wajah tersenyum, pipi kemerahan* Halo Kak Umang!');
  assert.equal(blushRes.emotion, 'happy');
  assert.equal(blushRes.text, 'Halo Kak Umang!');

  const surprisedRes = extractEmotionAndCleanReply('(kaget) Wah, ternyata servernya sudah pulih!');
  assert.equal(surprisedRes.emotion, 'surprised');
  assert.equal(surprisedRes.text, 'Wah, ternyata servernya sudah pulih!');

  const helpfulRes = extractEmotionAndCleanReply('*mempersilakan* Silakan dicoba langkah berikut ya Kak.');
  assert.equal(helpfulRes.emotion, 'helpful');
  assert.equal(helpfulRes.text, 'Silakan dicoba langkah berikut ya Kak.');
});

test('gateway-bridge interrupt cancels active streaming reply and opens follow-up window', async () => {
  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: 'http://127.0.0.1:1/unreachable',
      fallbackUrl: undefined,
      apiKey: 'test',
      sessionKey: 'test',
      model: 'test',
      suaraTtsUrl: undefined,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
    },
    { authRequired: false },
  );

  const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  const received: Array<{ type: string; payload: any }> = [];

  try {
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'interrupt',
            sessionId: 'barge-sess',
            timestamp: new Date().toISOString(),
            payload: {},
          }),
        );
      });
      ws.on('message', (d) => {
        const msg = JSON.parse(d.toString('utf8'));
        received.push(msg);
        if (msg.type === 'wake_window') resolve();
      });
    });

    assert.ok(received.some((m) => m.type === 'state' && m.payload?.state === 'listening'));
    assert.deepEqual(
      received.find((m) => m.type === 'wake_window')?.payload,
      { active: true, expiresInMs: 20_000 },
    );
  } finally {
    ws.close();
    await handle.close();
  }
});

test('POST /api/notify delivers per-user DM reminders only to target user and blocks group targets', async () => {
  const tmpDir = createTempAuthDir();
  const auth = new AuthManager({ dataDir: tmpDir, remoteSshHost: '' });
  const handle = await startBridgeServer(
    0,
    '127.0.0.1',
    {
      baseUrl: 'http://127.0.0.1:1/unreachable',
      fallbackUrl: undefined,
      apiKey: 'notify-secret',
      sessionKey: 'agent:main:whatsapp:dm:6281223118683',
      model: 'test',
      suaraTtsUrl: undefined,
      ttsVoice: 'id-ID-GadisNeural',
      ttsSpeed: 1.2,
    },
    { authRequired: true, dataDir: tmpDir, authManager: auth },
  );

  const ws1 = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  const ws2 = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`);
  const recv1: Array<{ type: string; payload: any }> = [];
  const recv2: Array<{ type: string; payload: any }> = [];

  try {
    const c1 = auth.generateMagicCode({ phone: '081223118683', createdBy: '6281223118683' });
    const c2 = auth.generateMagicCode({ phone: '081383300700', createdBy: '6281223118683' });
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        ws1.on('error', reject);
        ws1.on('open', () => {
          ws1.send(JSON.stringify({ type: 'auth_redeem', sessionId: 'u1', timestamp: new Date().toISOString(), payload: { code: c1.code } }));
        });
        ws1.on('message', (d) => {
          const m = JSON.parse(d.toString('utf8'));
          recv1.push(m);
          if (m.type === 'auth_ok') resolve();
        });
      }),
      new Promise<void>((resolve, reject) => {
        ws2.on('error', reject);
        ws2.on('open', () => {
          ws2.send(JSON.stringify({ type: 'auth_redeem', sessionId: 'u2', timestamp: new Date().toISOString(), payload: { code: c2.code } }));
        });
        ws2.on('message', (d) => {
          const m = JSON.parse(d.toString('utf8'));
          recv2.push(m);
          if (m.type === 'auth_ok') resolve();
        });
      }),
    ]);

    const baseUrl = `http://127.0.0.1:${handle.port}`;

    // Group sessionKey must be rejected
    const grpRes = await fetch(`${baseUrl}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer notify-secret' },
      body: JSON.stringify({ sessionKey: 'agent:main:whatsapp:group:120363000@g.us', text: 'Test grup' }),
    });
    assert.equal(grpRes.status, 400);

    // Per-user DM reminder must deliver only to ws1
    const notifyDone = new Promise<void>((resolve) => {
      ws1.on('message', (d) => {
        const m = JSON.parse(d.toString('utf8'));
        recv1.push(m);
        if (m.type === 'tts_chunk' && m.payload?.isFinal) resolve();
      });
    });

    const okRes = await fetch(`${baseUrl}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer notify-secret' },
      body: JSON.stringify({ phone: '081223118683', text: 'Waktunya meeting POSDIGI jam 14:00.' }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as any;
    assert.equal(okJson.deliveredClients, 1);

    await notifyDone;
    assert.ok(recv1.some((m) => m.type === 'assistant_text' && m.payload?.text.includes('meeting POSDIGI')));
    assert.ok(!recv2.some((m) => m.type === 'assistant_text'));
  } finally {
    ws1.close();
    ws2.close();
    await handle.close();
  }
});

test('transcribeAudioBase64 falls back to server Whisper when primary Groq STT returns 429/quota error', async () => {
  const { transcribeAudioBase64, loadHermesConfig } = await import('./hermes.js');
  let primaryHits = 0;
  let fallbackHits = 0;

  const primaryServer = http.createServer((_req, res) => {
    primaryHits++;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit or quota exceeded' } }));
  });
  const fallbackServer = http.createServer((_req, res) => {
    fallbackHits++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: 'Halo Olin cek server' }));
  });

  await Promise.all([
    new Promise<void>((resolve) => primaryServer.listen(0, '127.0.0.1', () => resolve())),
    new Promise<void>((resolve) => fallbackServer.listen(0, '127.0.0.1', () => resolve())),
  ]);

  try {
    const pPort = (primaryServer.address() as any).port;
    const fPort = (fallbackServer.address() as any).port;
    const cfg = loadHermesConfig({
      WHISPER_STT_URL: `http://127.0.0.1:${pPort}/v1/audio/transcriptions`,
      WHISPER_API_KEY: 'gsk-expired-or-empty',
      WHISPER_MODEL: 'whisper-large-v3-turbo',
      WHISPER_FALLBACK_URL: `http://127.0.0.1:${fPort}/v1/audio/transcriptions`,
      WHISPER_FALLBACK_MODEL: 'Systran/faster-whisper-base',
    });

    const audioBase64 = Buffer.alloc(600, 1).toString('base64');
    const text = await transcribeAudioBase64(audioBase64, 'audio/wav', cfg);
    assert.equal(primaryHits, 1);
    assert.equal(fallbackHits, 1);
    assert.equal(text, 'Halo Olin cek server');
  } finally {
    primaryServer.close();
    fallbackServer.close();
  }
});

test('transcribeAudioBase64 uses Deepgram nova-3 primary and falls back to Whisper on Deepgram error', async () => {
  const { transcribeAudioBase64, loadHermesConfig } = await import('./hermes.js');
  let dgMode: 'ok' | 'err' = 'ok';
  let dgAuth = '';

  const dgServer = http.createServer((req, res) => {
    dgAuth = String(req.headers.authorization || '');
    if (dgMode === 'ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          results: { channels: [{ alternatives: [{ transcript: 'Halo Olin buka YouTube.' }] }] },
        }),
      );
    } else {
      res.writeHead(402, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ err_code: 'INSUFFICIENT_FUNDS' }));
    }
  });
  const whisperServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: 'Fallback whisper ok' }));
  });

  await Promise.all([
    new Promise<void>((resolve) => dgServer.listen(0, '127.0.0.1', () => resolve())),
    new Promise<void>((resolve) => whisperServer.listen(0, '127.0.0.1', () => resolve())),
  ]);

  try {
    const dgPort = (dgServer.address() as any).port;
    const wPort = (whisperServer.address() as any).port;
    const cfg = loadHermesConfig({
      DEEPGRAM_API_KEY: 'dg-test-key',
      DEEPGRAM_STT_URL: `http://127.0.0.1:${dgPort}/v1/listen?model=nova-3&language=id`,
      WHISPER_STT_URL: `http://127.0.0.1:${wPort}/v1/audio/transcriptions`,
    });

    const audioBase64 = Buffer.alloc(600, 1).toString('base64');
    const okText = await transcribeAudioBase64(audioBase64, 'audio/wav', cfg);
    assert.equal(dgAuth, 'Token dg-test-key');
    assert.equal(okText, 'Halo Olin buka YouTube.');

    dgMode = 'err';
    const fbText = await transcribeAudioBase64(audioBase64, 'audio/wav', cfg);
    assert.equal(fbText, 'Fallback whisper ok');
  } finally {
    dgServer.close();
    whisperServer.close();
  }
});
