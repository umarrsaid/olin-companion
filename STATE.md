# OLINE-AI-Companion — Project State

**Status**: Live Production Deploy di `https://companion.asisten.umang.my.id` & Terverifikasi QA (`14/14` tests pass)
**Workspace**: `/Users/umang/ROOCODE/OLINE-AI-Companion`

## Checklist Modul & Deliverables

- [x] **Avatar Asset (`OLIN-2D-v19`)**
  - Defringe & perbaikan tekstur via `tools/vrm-builder/defringe_v19.py` (`3.01 MB`, terpasang di `apps/web-tv/public/models/` & `apps/desktop-companion/public/models/`)
- [x] **Core Avatar Engine (`packages/avatar-core`)**
  - `types.ts`, `lipsync.ts`, `dynamic-mouth.ts`, `ws-client.ts` (`sendAudio(..., requireWakeWord)`, `wake_window`, `authToken`, `redeemMagicCode()`)
  - `olin-stage.ts`: **Sequential Audio Queue Playback** (`speakQueue`) untuk memutar `tts_chunk` streaming berurutan tanpa saling memotong
- [x] **Standby Conversation & Streaming TTS (`apps/gateway-bridge`)**
  - **Wake-Word `"Olin"` Gate** (`extractWakeWordCommand()`) + **20-Second Follow-Up Conversation Window** (`followUpUntil` & event `wake_window`)
  - **Streaming TTS Per-Kalimat** (`splitSentences()` -> `tts_chunk` `isFinal: false -> true`) melalui `olin_voice_router.py` di `hermes-gateway` (`id-ID-GadisNeural`, speed `1.20` / `+20%`) + **Whisper STT** (`hermes-whisper`)
  - **Security Hardening**: `HERMES_ALLOW_SELF_SIGNED_TLS === 'true'` opt-in, tanpa hardcoded production secret fallback
  - **Production Deploy Ready**: `apps/gateway-bridge/Dockerfile` (multi-stage `node:22-alpine`, non-root, `/health`) & `apps/gateway-bridge/README.md`
  - Unit & integration tests `npm run test:bridge`: **14/14 PASS**
- [x] **Production Server Deploy (`43.157.235.166` — `companion.asisten.umang.my.id`)**
  - `apps/gateway-bridge` mendukung `LOCAL_MAGIC_SCRIPT` & `LOCAL_DOCKER_TTS=true` untuk eksekusi lokal di server tanpa SSH hop
  - Berjalan persisten via `oline-gateway-bridge.service` (`127.0.0.1:8789`), diproksi Nginx + SSL Let's Encrypt (`https://companion.asisten.umang.my.id` / `wss://companion.asisten.umang.my.id/ws`)
  - `apps/desktop-companion` & `apps/web-tv` default mengarah ke `companion.asisten.umang.my.id` (bisa override via `localStorage` / `VITE_BRIDGE_*`)
- [x] **Magic Code Auth (Khusus DM WA Superuser di Server `43.157.235.166`)**
  - `/opt/data/oline_companion_auth/magic_code.py` (`generate`, `reset`, `redeem`) & skill `/opt/data/skills/posdigi/oline-companion-magic-code/SKILL.md`, otomatis sinkron ke `uteke-serve`, sekali pakai, konteks terikat ke `agent:main:whatsapp:dm:<phone>`
- [x] **Desktop Floating Companion (`apps/desktop-companion`)**
  - Formatter chat **SeraPOS** (`chat-format.ts`), indikator `OLINe sedang memproses`
  - AssistiveTouch pill menu (`🔑 Login`/`👤 Profil`, `Chat`, `Standby Mic`, `Resize -/+`, `Move ↑←→↓`), auto-flip `dockSide`, serta indikator mic 3-state (Oranye Standby -> Biru Bergelombang saat mendengar suara -> Hijau/Teal saat Follow-up 20 detik aktif)
- [x] **Smart TV Web UI (`apps/web-tv`) & Android TV (`apps/android-tv`)**
  - Layout 1080p/720p, D-Pad `Posisi & Ukuran OLINe`, `#tv-auth-overlay` Magic Code login; source Kotlin Android TV siap compile di Android Studio / mesin dengan Gradle CLI
