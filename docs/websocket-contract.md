# WebSocket Contract — OLINe Companion (`v1.0`)

Kontrak komunikasi real-time antara client (**Android Smart TV `web-tv`** / **Desktop Floating `desktop-companion`**) dan **`gateway-bridge`** (adapter menuju `hermes-gateway` di `43.157.235.166`).

- **Endpoint default lokal:** `ws://127.0.0.1:8789/ws`
- **Format pesan:** JSON UTF-8 (`{ type, sessionId, timestamp, payload }`)

---

## 1. Client → Gateway (`Inbound`)

| `type` | Payload | Keterangan |
|---|---|---|
| `hello` | `{ platform: "tv" \| "desktop", deviceId: string, version: string }` | Handshake awal & registrasi perangkat |
| `wake` | `{ source: "wakeword" \| "dpad" \| "hotkey" \| "click" }` | Memicu OLIN masuk mode `listening` |
| `text_input` | `{ text: string, emotionHint?: Emotion }` | Mengirim pertanyaan/perintah teks langsung ke `hermes-gateway` |
| `audio_chunk` | `{ mimeType: string, base64: string, isFinal: boolean }` | Streaming audio mikrofon untuk STT |
| `ping` | `{}` | Keep-alive heartbeat |

---

## 2. Gateway → Client (`Outbound`)

| `type` | Payload | Keterangan |
|---|---|---|
| `welcome` | `{ sessionId: string, hermesTarget: string, online: boolean }` | Konfirmasi koneksi gateway |
| `state` | `{ state: "idle" \| "listening" \| "thinking" \| "speaking" }` | Mengubah pose & status visual OLIN |
| `stt_final` | `{ text: string }` | Hasil transkrip suara user untuk ditampilkan di subtitle |
| `expression` | `{ emotion: "neutral" \| "happy" \| "laugh" \| "sad" \| "angry" \| "annoyed" \| "thinking" \| "greeting" }` | Mengubah ekspresi & animasi OLIN |
| `assistant_text` | `{ text: string, emotion: Emotion }` | Teks jawaban lengkap dari `hermes-gateway` |
| `tts_chunk` | `{ text: string, audioBase64?: string, mimeType?: string, cues: VisemeCue[], durationSec: number, isFinal: boolean }` | Audio TTS + timeline viseme Bahasa Indonesia untuk `DynamicMouth` |
| `error` | `{ code: string, message: string }` | Notifikasi error ramah pengguna |
| `pong` | `{}` | Balasan heartbeat |
