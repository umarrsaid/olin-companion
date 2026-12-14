import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let uiState = { menuOpen: false, bubbleOpen: false, notakerOpen: false };
let lastIgnored: boolean | null = null;
let dockSide: 'right' | 'left' = 'right';

// Native main-process drag state (smooth on macOS, Windows, Linux)
let isDragging = false;
let dragOffsetX = 0;
let dragOffsetY = 0;

const ASPECT = 0.88; // width=540 -> height=475 (left half: bubble/menu, right half: OLIN)
const MIN_W = 360;
const MAX_W = 840;

function setWindowWidth(targetW: number): void {
  if (!mainWindow) return;
  const w = Math.max(MIN_W, Math.min(MAX_W, Math.round(targetW)));
  const h = Math.round(w * ASPECT);
  const [oldX, oldY] = mainWindow.getPosition();
  const [oldW, oldH] = mainWindow.getSize();
  // Anchor bottom-right when OLINe is on right, bottom-left when OLINe is on left
  const newX = dockSide === 'right' ? Math.round(oldX + (oldW - w)) : oldX;
  const newY = Math.round(oldY + (oldH - h));
  mainWindow.setSize(w, h);
  mainWindow.setPosition(newX, newY);
}

function updateDockSide(): void {
  if (!mainWindow) return;
  const b = mainWindow.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const avatarCenterX = b.x + (dockSide === 'right' ? b.width * 0.75 : b.width * 0.25);
  const relScreenX = (avatarCenterX - wa.x) / Math.max(1, wa.width);

  let nextSide: 'right' | 'left' = dockSide;
  if (dockSide === 'right' && (relScreenX < 0.42 || b.x < wa.x + 12)) {
    nextSide = 'left';
  } else if (dockSide === 'left' && (relScreenX > 0.58 || b.x + b.width > wa.x + wa.width - 12)) {
    nextSide = 'right';
  }

  if (nextSide !== dockSide) {
    const shiftX = nextSide === 'left' ? Math.round(b.width * 0.5) : -Math.round(b.width * 0.5);
    dockSide = nextSide;
    mainWindow.setPosition(b.x + shiftX, b.y);
    mainWindow.webContents.send('olin:dock-side', dockSide);
  }
}

function buildContextMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: 'Stop Lipsync / Suara',
      click: () => mainWindow?.webContents.send('olin:stop-speaking'),
    },
    {
      label: 'Live Mic Standby (Cmd/Ctrl+Shift+M)',
      click: () => mainWindow?.webContents.send('olin:toggle-live-mic'),
    },
    {
      label: 'Ukuran OLINe',
      submenu: [
        { label: 'Kecil (400px)', click: () => setWindowWidth(400) },
        { label: 'Sedang (540px)', click: () => setWindowWidth(540) },
        { label: 'Besar (700px)', click: () => setWindowWidth(700) },
      ],
    },
    {
      label: 'Always on Top',
      type: 'checkbox',
      checked: mainWindow?.isAlwaysOnTop() ?? true,
      click: (item) => {
        mainWindow?.setAlwaysOnTop(item.checked, 'floating');
      },
    },
    {
      label: 'Tampilkan / Sembunyikan (Cmd/Ctrl+Shift+O)',
      click: () => toggleVisibility(),
    },
    { type: 'separator' },
    { label: 'Keluar', role: 'quit' },
  ]);
}

function startCursorAndDragLoop(): void {
  setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
    const pt = screen.getCursorScreenPoint();

    if (isDragging) {
      mainWindow.setPosition(Math.round(pt.x - dragOffsetX), Math.round(pt.y - dragOffsetY));
      if (lastIgnored !== false) {
        lastIgnored = false;
        mainWindow.setIgnoreMouseEvents(false);
      }
      return;
    }

    const b = mainWindow.getBounds();
    const relX = (pt.x - b.x) / Math.max(1, b.width);
    const relY = (pt.y - b.y) / Math.max(1, b.height);
    const insideWin = relX >= 0 && relX <= 1 && relY >= 0 && relY <= 1;

    // OLIN stands on the active half; when menu or bubble is open,
    // allow clicks anywhere inside the window so buttons/inputs are never click-through.
    const inAvatarX = dockSide === 'right' ? relX >= 0.54 && relX <= 0.96 : relX >= 0.04 && relX <= 0.46;
    const overAvatar = insideWin && inAvatarX && relY >= 0.04 && relY <= 0.98;
    const overUi = insideWin && (uiState.menuOpen || uiState.bubbleOpen || uiState.notakerOpen);

    const shouldIgnore = !(overAvatar || overUi);
    if (shouldIgnore !== lastIgnored) {
      lastIgnored = shouldIgnore;
      mainWindow.setIgnoreMouseEvents(shouldIgnore);
    }
  }, 16);
}

function createFloatingWindow(): void {
  const { width: workW, height: workH } = screen.getPrimaryDisplay().workAreaSize;
  const winW = 540;
  const winH = Math.round(winW * ASPECT);

  mainWindow = new BrowserWindow({
    width: winW,
    height: winH,
    x: Math.max(0, workW - winW - 20),
    y: Math.max(0, workH - winH - 16),
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    hasShadow: false,
    resizable: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') {
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(
      permission === 'media' ||
        permission === 'display-capture' ||
        permission === 'notifications',
    );
  });

  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    void desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
      if (sources.length > 0) {
        callback({ video: sources[0], audio: 'loopback' });
      } else {
        callback({});
      }
    }).catch(() => callback({}));
  });

  const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
  void mainWindow.loadFile(distIndex);
  startCursorAndDragLoop();
}

function createTray(): void {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#002D5B"/><circle cx="8" cy="8" r="4" fill="#E45B18"/></svg>`;
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  tray = new Tray(icon);
  tray.setToolTip('OLINe Assistant — POSDIGI');
  tray.setContextMenu(buildContextMenu());
  tray.on('click', () => toggleVisibility());
}

function toggleVisibility(): void {
  if (!mainWindow) return;
  if (mainWindow.isVisible()) mainWindow.hide();
  else mainWindow.show();
}

ipcMain.on('olin:set-ui-state', (_ev, nextState: { menuOpen: boolean; bubbleOpen: boolean; notakerOpen?: boolean }) => {
  uiState = {
    menuOpen: Boolean(nextState.menuOpen),
    bubbleOpen: Boolean(nextState.bubbleOpen),
    notakerOpen: Boolean(nextState.notakerOpen),
  };
});

ipcMain.on('olin:move-by', (_ev, delta: { dx: number; dy: number }) => {
  if (!mainWindow) return;
  const [x, y] = mainWindow.getPosition();
  mainWindow.setPosition(Math.round(x + delta.dx), Math.round(y + delta.dy));
  updateDockSide();
});

ipcMain.on('olin:drag-start', () => {
  if (!mainWindow) return;
  const pt = screen.getCursorScreenPoint();
  const [wx, wy] = mainWindow.getPosition();
  dragOffsetX = pt.x - wx;
  dragOffsetY = pt.y - wy;
  isDragging = true;
});

ipcMain.on('olin:drag-end', () => {
  isDragging = false;
  updateDockSide();
});

ipcMain.on('olin:resize-by', (_ev, deltaW: number) => {
  if (!mainWindow) return;
  const [curW] = mainWindow.getSize();
  setWindowWidth(curW + deltaW);
});

ipcMain.on('olin:set-size', (_ev, width: number) => {
  setWindowWidth(width);
});

ipcMain.on('olin:context-menu', () => {
  if (!mainWindow) return;
  buildContextMenu().popup({ window: mainWindow });
});

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

ipcMain.handle('olin:get-version', () => app.getVersion());

ipcMain.handle('olin:check-update', async () => {
  const currentVersion = app.getVersion();
  try {
    const res = await fetch('https://olin-ai.asisten.umang.my.id/version.json', { cache: 'no-store' });
    if (!res.ok) return { ok: false, currentVersion };
    const data = (await res.json()) as {
      version?: string;
      releaseDate?: string;
      notes?: string;
      desktop?: {
        mac?: { url?: string };
        win?: { url?: string };
        linux?: { url?: string };
      };
    };
    const latestVersion = String(data.version || currentVersion);
    const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
    const downloadUrl =
      process.platform === 'darwin'
        ? data.desktop?.mac?.url
        : process.platform === 'win32'
          ? data.desktop?.win?.url
          : data.desktop?.linux?.url;
    return {
      ok: true,
      currentVersion,
      latestVersion,
      updateAvailable,
      releaseDate: data.releaseDate,
      notes: data.notes,
      downloadUrl: downloadUrl || 'https://olin-ai.asisten.umang.my.id/downloads/',
    };
  } catch {
    return { ok: false, currentVersion };
  }
});

ipcMain.on('olin:open-external', (_ev, url: string) => {
  if (typeof url === 'string' && /^https:\/\//i.test(url)) {
    void shell.openExternal(url);
  }
});

ipcMain.handle(
  'olin:open-permission-settings',
  async (_ev, kind: 'mic' | 'screen-audio' | 'sound-mixer'): Promise<boolean> => {
    const targets: Partial<Record<NodeJS.Platform, Record<string, string>>> = {
      darwin: {
        mic: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
        'screen-audio': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        'sound-mixer': 'x-apple.systempreferences:com.apple.Sound-Settings.extension',
      },
      win32: {
        mic: 'ms-settings:privacy-microphone',
        'sound-mixer': 'ms-settings:apps-volume',
        'screen-audio': 'ms-settings:sound',
      },
    };
    const uri = targets[process.platform]?.[kind];
    if (!uri) return false;
    try {
      await shell.openExternal(uri);
      return true;
    } catch {
      return false;
    }
  },
);

ipcMain.handle('olin:install-update', async (_ev, downloadUrl: string) => {
  if (typeof downloadUrl !== 'string' || !downloadUrl.startsWith('https://olin-ai.asisten.umang.my.id/')) {
    return { ok: false, error: 'URL update tidak valid.' };
  }
  try {
    const res = await fetch(downloadUrl);
    if (!res.ok || !res.body) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const total = Number(res.headers.get('content-length') || 0);
    const filename = path.basename(new URL(downloadUrl).pathname) || 'oline-update.bin';
    const destDir = process.platform === 'win32' ? app.getPath('temp') : app.getPath('downloads');
    const destPath = path.join(destDir, decodeURIComponent(filename));

    const fileStream = fs.createWriteStream(destPath);
    const reader = res.body.getReader();
    let received = 0;
    let lastPct = -1;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        fileStream.write(Buffer.from(value));
        received += value.byteLength;
        if (total > 0) {
          const pct = Math.min(100, Math.round((received / total) * 100));
          if (pct !== lastPct && (pct % 5 === 0 || pct === 100)) {
            lastPct = pct;
            mainWindow?.webContents.send('olin:update-progress', pct);
          }
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      fileStream.end(() => resolve());
      fileStream.on('error', reject);
    });

    if (process.platform === 'win32' && destPath.toLowerCase().endsWith('.exe')) {
      const child = spawn(destPath, ['/S'], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => app.quit(), 400);
      return { ok: true, path: destPath, autoRestart: true };
    }

    await shell.openPath(destPath);
    return { ok: true, path: destPath, autoRestart: false };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Gagal mengunduh update.' };
  }
});

ipcMain.on('olin:hide', () => {
  mainWindow?.hide();
});

ipcMain.on('olin:quit-app', () => {
  app.quit();
});

ipcMain.handle('olin:confirm-logout', async (): Promise<boolean> => {
  const opts = {
    type: 'warning' as const,
    title: 'Konfirmasi Logout',
    message: 'Anda yakin ingin Logout dari OLINe Assistant?',
    detail:
      'Sesi login Anda akan dihapus dan Anda harus memasukkan Kode Magic lagi saat masuk kembali.',
    buttons: ['Batal', 'Ya, Logout'],
    defaultId: 0,
    cancelId: 0,
  };
  const res = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts);
  return res.response === 1;
});

// Persist auth session token in Electron userData so app upgrades never wipe login state.
function getSessionFilePath(): string {
  return path.join(app.getPath('userData'), 'session.json');
}

ipcMain.on('olin:get-session-token-sync', (ev) => {
  try {
    const raw = fs.readFileSync(getSessionFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as { sessionToken?: string };
    ev.returnValue = typeof parsed?.sessionToken === 'string' && parsed.sessionToken ? parsed.sessionToken : null;
  } catch {
    ev.returnValue = null;
  }
});

ipcMain.on('olin:set-session-token', (_ev, token: string | null) => {
  const filePath = getSessionFilePath();
  try {
    if (typeof token === 'string' && token.trim()) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify({ sessionToken: token.trim(), updatedAt: new Date().toISOString() }), 'utf8');
    } else if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore disk write errors; localStorage fallback remains active
  }
});

// Durable Notaker local backup + offline sync queue under userData/notaker-backups
function getNotakerBackupRoot(): string {
  return path.join(app.getPath('userData'), 'notaker-backups');
}

function safeMeetingDir(meetingId: string): string | null {
  const clean = String(meetingId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) return null;
  return path.join(getNotakerBackupRoot(), clean);
}

ipcMain.handle('olin:notaker-start-session', (): string => {
  const meetingId = `meeting-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const dir = safeMeetingDir(meetingId)!;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({ meetingId, startedAt: new Date().toISOString(), status: 'recording', entries: [] }, null, 2),
    'utf8',
  );
  return meetingId;
});

ipcMain.handle(
  'olin:notaker-save-segment',
  (_ev, payload: { meetingId: string; segId: string; speaker: string; base64: string }): boolean => {
    const dir = safeMeetingDir(payload.meetingId);
    if (!dir || !payload.base64) return false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const cleanSeg = String(payload.segId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const cleanSpk = payload.speaker === 'Peserta' ? 'Peserta' : 'Saya';
      const wavPath = path.join(dir, `${cleanSeg}__${cleanSpk}.wav`);
      fs.writeFileSync(wavPath, Buffer.from(payload.base64, 'base64'));
      return true;
    } catch {
      return false;
    }
  },
);

ipcMain.handle(
  'olin:notaker-mark-synced',
  (_ev, payload: { meetingId: string; segId: string; speaker: string; text: string }): boolean => {
    const dir = safeMeetingDir(payload.meetingId);
    if (!dir) return false;
    try {
      const cleanSeg = String(payload.segId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const cleanSpk = payload.speaker === 'Peserta' ? 'Peserta' : 'Saya';
      const wavPath = path.join(dir, `${cleanSeg}__${cleanSpk}.wav`);
      if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);

      const cleanText = String(payload.text || '').trim();
      if (cleanText) {
        const metaPath = path.join(dir, 'meta.json');
        let meta: { meetingId: string; startedAt: string; status: string; entries: Array<{ id: string; speaker: string; text: string; createdAt: string }> } = {
          meetingId: payload.meetingId,
          startedAt: new Date().toISOString(),
          status: 'recording',
          entries: [],
        };
        if (fs.existsSync(metaPath)) {
          meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as typeof meta;
        }
        meta.entries.push({ id: cleanSeg, speaker: cleanSpk, text: cleanText, createdAt: new Date().toISOString() });
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
        fs.appendFileSync(path.join(dir, 'transcript.txt'), `[${cleanSpk}] ${cleanText}\n`, 'utf8');
      }
      return true;
    } catch {
      return false;
    }
  },
);

ipcMain.handle(
  'olin:notaker-list-pending',
  (): Array<{ meetingId: string; segId: string; speaker: 'Saya' | 'Peserta'; base64: string }> => {
    const root = getNotakerBackupRoot();
    if (!fs.existsSync(root)) return [];
    const out: Array<{ meetingId: string; segId: string; speaker: 'Saya' | 'Peserta'; base64: string }> = [];
    try {
      for (const meetingId of fs.readdirSync(root).sort()) {
        const dir = path.join(root, meetingId);
        if (!fs.statSync(dir).isDirectory()) continue;
        for (const file of fs.readdirSync(dir).sort()) {
          if (!file.endsWith('.wav')) continue;
          const m = /^(.+)__(Saya|Peserta)\.wav$/.exec(file);
          if (!m) continue;
          const base64 = fs.readFileSync(path.join(dir, file)).toString('base64');
          out.push({ meetingId, segId: m[1], speaker: m[2] as 'Saya' | 'Peserta', base64 });
        }
      }
    } catch {
      // Ignore partial read errors
    }
    return out;
  },
);

ipcMain.handle('olin:notaker-finish-session', (_ev, meetingId: string): { pendingCount: number } => {
  const dir = safeMeetingDir(meetingId);
  if (!dir || !fs.existsSync(dir)) return { pendingCount: 0 };
  try {
    const pendingCount = fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).length;
    const metaPath = path.join(dir, 'meta.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
      meta.status = pendingCount === 0 ? 'synced' : 'pending_sync';
      meta.endedAt = new Date().toISOString();
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
    }
    return { pendingCount };
  } catch {
    return { pendingCount: 0 };
  }
});

const companionLogDir = path.join(app.getPath('logs'));
const companionLogFile = path.join(companionLogDir, 'companion.log');
function writeCompanionLog(source: string, tag: string, detail: string): void {
  const line = `[${new Date().toISOString()}] [${source}] [${tag}] ${detail}\n`;
  process.stdout.write(line);
  try {
    fs.mkdirSync(companionLogDir, { recursive: true });
    fs.appendFileSync(companionLogFile, line, 'utf8');
  } catch {
    // Ignore file write errors
  }
}

ipcMain.on('olin:log', (_ev, payload: { tag?: string; detail?: string }) => {
  writeCompanionLog('renderer', String(payload?.tag || 'INFO'), String(payload?.detail || ''));
});

if (process.platform === 'darwin') {
  app.commandLine.appendSwitch(
    'enable-features',
    'MacCatapSystemAudioLoopback,MacSckSystemAudioLoopbackOverride',
  );
}

app.whenReady().then(() => {
  createFloatingWindow();
  createTray();
  globalShortcut.register('CommandOrControl+Shift+O', toggleVisibility);
  globalShortcut.register('CommandOrControl+Shift+M', () => {
    mainWindow?.webContents.send('olin:toggle-live-mic');
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createFloatingWindow();
    else mainWindow?.show();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
