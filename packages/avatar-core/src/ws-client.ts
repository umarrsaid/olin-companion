import type { CompanionPlatform, InboundMessage, OlinEmotion, OutboundMessage } from './types.js';

export interface GatewayClientOptions {
  url: string;
  platform: CompanionPlatform;
  deviceId: string;
  version?: string;
  authToken?: string;
  onStatusChange?: (connected: boolean) => void;
  onMessage?: (msg: OutboundMessage) => void;
}

export class OlinGatewayClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private sessionId = `sess-${Math.random().toString(36).slice(2, 10)}`;

  constructor(private opts: GatewayClientOptions) {
    this.connect();
  }

  public connect(newUrl?: string): void {
    if (newUrl) this.opts.url = newUrl;
    if (this.disposed) return;
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
    }

    const ws = new WebSocket(this.opts.url);
    this.ws = ws;

    ws.onopen = () => {
      this.opts.onStatusChange?.(true);
      this.send('hello', {
        platform: this.opts.platform,
        deviceId: this.opts.deviceId,
        version: this.opts.version ?? '0.1.0',
        ...(this.opts.authToken ? { authToken: this.opts.authToken } : {}),
      });
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as OutboundMessage;
        this.opts.onMessage?.(msg);
      } catch {
        // Ignore malformed packets
      }
    };

    ws.onclose = () => {
      this.opts.onStatusChange?.(false);
      if (!this.disposed) {
        this.reconnectTimer = globalThis.setTimeout(() => this.connect(), 2500);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  public setAuthToken(token?: string): void {
    this.opts.authToken = token;
  }

  public redeemMagicCode(code: string): void {
    this.send('auth_redeem', { code, deviceId: this.opts.deviceId });
  }

  public wake(source: 'wakeword' | 'dpad' | 'hotkey' | 'click' = 'click'): void {
    this.send('wake', { source });
  }

  public interrupt(): void {
    this.send('interrupt', {});
  }

  public sendText(text: string, emotionHint?: OlinEmotion): void {
    this.send('text_input', { text, emotionHint });
  }

  public sendAudio(
    base64: string,
    mimeType = 'audio/webm',
    isFinal = true,
    requireWakeWord = false,
  ): void {
    this.send('audio_chunk', { base64, mimeType, isFinal, requireWakeWord });
  }

  private send<T extends InboundMessage['type']>(
    type: T,
    payload: Extract<InboundMessage, { type: T }>['payload'],
  ): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type,
        sessionId: this.sessionId,
        timestamp: new Date().toISOString(),
        payload,
      }),
    );
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }
}
