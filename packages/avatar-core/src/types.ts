export type CompanionPlatform = 'tv' | 'desktop';

export type CompanionState = 'idle' | 'listening' | 'thinking' | 'speaking';

export type OlinEmotion =
  | 'neutral'
  | 'happy'
  | 'laugh'
  | 'sad'
  | 'angry'
  | 'annoyed'
  | 'thinking'
  | 'greeting'
  | 'surprised'
  | 'helpful';

export type VisemeName =
  | 'neutral'
  | 'aa'
  | 'ih'
  | 'ee'
  | 'ou'
  | 'oh'
  | 'mbp'
  | 'fv'
  | 'dental'
  | 'sz'
  | 'sh'
  | 'kg'
  | 'schwa'
  | 'rr';

export interface VisemeCue {
  time: number;
  viseme: VisemeName;
}

export interface WordAnchor {
  index: number;
  time: number;
  word: string;
}

export interface TimelineResult {
  cues: VisemeCue[];
  anchors: WordAnchor[];
  duration: number;
}

export interface WsEnvelope<T extends string = string, P = unknown> {
  type: T;
  sessionId: string;
  timestamp: string;
  payload: P;
}

export interface AuthUserInfo {
  phone: string;
  name?: string;
  role: 'superuser' | 'user';
  hermesSessionKey: string;
}

export type InboundMessage =
  | WsEnvelope<'hello', { platform: CompanionPlatform; deviceId: string; version: string; authToken?: string }>
  | WsEnvelope<'auth_redeem', { code: string; deviceId?: string }>
  | WsEnvelope<'wake', { source: 'wakeword' | 'dpad' | 'hotkey' | 'click' }>
  | WsEnvelope<'interrupt', Record<string, never>>
  | WsEnvelope<'text_input', { text: string; emotionHint?: OlinEmotion }>
  | WsEnvelope<
      'audio_chunk',
      { mimeType: string; base64: string; isFinal: boolean; requireWakeWord?: boolean }
    >
  | WsEnvelope<'ping', Record<string, never>>;

export type OutboundMessage =
  | WsEnvelope<'welcome', { sessionId: string; hermesTarget: string; online: boolean }>
  | WsEnvelope<'auth_required', { required: boolean; reason?: string }>
  | WsEnvelope<'auth_ok', { sessionToken: string; user: AuthUserInfo }>
  | WsEnvelope<'state', { state: CompanionState }>
  | WsEnvelope<'stt_final', { text: string }>
  | WsEnvelope<'expression', { emotion: OlinEmotion }>
  | WsEnvelope<'assistant_text', { text: string; emotion: OlinEmotion }>
  | WsEnvelope<
      'tts_chunk',
      {
        text: string;
        audioBase64?: string;
        mimeType?: string;
        cues: VisemeCue[];
        durationSec: number;
        isFinal: boolean;
      }
    >
  | WsEnvelope<'wake_window', { active: boolean; expiresInMs: number }>
  | WsEnvelope<'tv_widget', { title: string; body: string }>
  | WsEnvelope<
      'tv_action',
      {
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
      }
    >
  | WsEnvelope<'error', { code: string; message: string }>
  | WsEnvelope<'pong', Record<string, never>>;
