import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('olinDesktop', {
  setUiState: (state: { menuOpen: boolean; bubbleOpen: boolean; notakerOpen?: boolean }) => {
    ipcRenderer.send('olin:set-ui-state', state);
  },
  moveBy: (dx: number, dy: number) => {
    ipcRenderer.send('olin:move-by', { dx, dy });
  },
  startDrag: () => {
    ipcRenderer.send('olin:drag-start');
  },
  endDrag: () => {
    ipcRenderer.send('olin:drag-end');
  },
  resizeBy: (deltaW: number) => {
    ipcRenderer.send('olin:resize-by', deltaW);
  },
  setSizePreset: (width: number) => {
    ipcRenderer.send('olin:set-size', width);
  },
  openContextMenu: () => {
    ipcRenderer.send('olin:context-menu');
  },
  hideWindow: () => {
    ipcRenderer.send('olin:hide');
  },
  quitApp: () => {
    ipcRenderer.send('olin:quit-app');
  },
  confirmLogout: (): Promise<boolean> => ipcRenderer.invoke('olin:confirm-logout'),
  onToggleLiveMic: (cb: () => void) => {
    ipcRenderer.on('olin:toggle-live-mic', () => cb());
  },
  onStopSpeaking: (cb: () => void) => {
    ipcRenderer.on('olin:stop-speaking', () => cb());
  },
  onDockSide: (cb: (side: 'left' | 'right') => void) => {
    ipcRenderer.on('olin:dock-side', (_ev, side) => cb(side));
  },
  log: (tag: string, detail: string) => {
    ipcRenderer.send('olin:log', { tag, detail });
  },
  getPlatform: () => process.platform,
  getVersion: (): Promise<string> => ipcRenderer.invoke('olin:get-version'),
  checkUpdate: (): Promise<{
    ok: boolean;
    currentVersion: string;
    latestVersion?: string;
    updateAvailable?: boolean;
    notes?: string;
    downloadUrl?: string;
  }> => ipcRenderer.invoke('olin:check-update'),
  openExternal: (url: string) => {
    ipcRenderer.send('olin:open-external', url);
  },
  openPermissionSettings: (kind: 'mic' | 'screen-audio' | 'sound-mixer'): Promise<boolean> =>
    ipcRenderer.invoke('olin:open-permission-settings', kind),
  installUpdate: (url: string): Promise<{ ok: boolean; path?: string; autoRestart?: boolean; error?: string }> =>
    ipcRenderer.invoke('olin:install-update', url),
  onUpdateProgress: (cb: (pct: number) => void) => {
    ipcRenderer.on('olin:update-progress', (_ev, pct: number) => cb(pct));
  },
  getSessionTokenSync: (): string | null => ipcRenderer.sendSync('olin:get-session-token-sync') as string | null,
  setSessionToken: (token: string | null) => {
    ipcRenderer.send('olin:set-session-token', token);
  },
  notakerStartSession: (): Promise<string> => ipcRenderer.invoke('olin:notaker-start-session'),
  notakerSaveSegment: (payload: {
    meetingId: string;
    segId: string;
    speaker: string;
    base64: string;
  }): Promise<boolean> => ipcRenderer.invoke('olin:notaker-save-segment', payload),
  notakerMarkSynced: (payload: {
    meetingId: string;
    segId: string;
    speaker: string;
    text: string;
  }): Promise<boolean> => ipcRenderer.invoke('olin:notaker-mark-synced', payload),
  notakerListPending: (): Promise<
    Array<{ meetingId: string; segId: string; speaker: 'Saya' | 'Peserta'; base64: string }>
  > => ipcRenderer.invoke('olin:notaker-list-pending'),
  notakerFinishSession: (meetingId: string): Promise<{ pendingCount: number }> =>
    ipcRenderer.invoke('olin:notaker-finish-session', meetingId),
});
