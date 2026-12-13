# OLINe Gateway Bridge (`@oline/gateway-bridge`)

WebSocket (`/ws`), Auth API (`/api/auth/*`), healthcheck (`/health`), and Smart TV web static server (`apps/web-tv/dist`) running on port `8789`.

## 1. Docker Build & Run

Build from the **monorepo root** (`OLINE-AI-Companion/`):

```bash
docker build -f apps/gateway-bridge/Dockerfile -t oline-gateway-bridge:latest .
```

Create a production `.env` file (see section 3) and prepare persistent storage for sessions/magic codes:

```bash
mkdir -p ./bridge-data
```

Run the container:

```bash
docker run -d \
  --name oline-gateway-bridge \
  --restart unless-stopped \
  -p 127.0.0.1:8789:8789 \
  --env-file apps/gateway-bridge/.env \
  -e OLINE_AUTH_DATA_DIR=/app/data \
  -v "$(pwd)/bridge-data:/app/data" \
  -v /opt/data/confidential/allowed_users.json:/opt/data/confidential/allowed_users.json:ro \
  oline-gateway-bridge:latest
```

Verify health:

```bash
curl -fsS http://127.0.0.1:8789/health
```

## 2. `docker-compose.yml` Snippet

Place at the monorepo root (`OLINE-AI-Companion/docker-compose.yml`) or adapt `context` / `env_file` paths for your host (e.g. `43.157.235.166`):

```yaml
services:
  oline-gateway-bridge:
    build:
      context: .
      dockerfile: apps/gateway-bridge/Dockerfile
    image: oline-gateway-bridge:latest
    container_name: oline-gateway-bridge
    restart: unless-stopped
    ports:
      - "127.0.0.1:8789:8789"
    env_file:
      - apps/gateway-bridge/.env
    environment:
      PORT: "8789"
      HOST: "0.0.0.0"
      OLINE_AUTH_DATA_DIR: /app/data
    volumes:
      - ./bridge-data:/app/data
      - /opt/data/confidential/allowed_users.json:/opt/data/confidential/allowed_users.json:ro
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8789/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      start_period: 10s
      retries: 3
```

```bash
docker compose up -d --build
```

## 3. Environment Variables (`.env`)

Copy `apps/gateway-bridge/.env.example` to `apps/gateway-bridge/.env` and set production values:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8789` | HTTP & WebSocket listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `OLINE_AUTH_REQUIRED` | `true` | Require Magic Code auth (`false` to disable) |
| `OLINE_AUTH_DATA_DIR` | `apps/gateway-bridge/data` | Persistent dir for `sessions.json` / `magic_codes.json` |
| `HERMES_BASE_URL` | `https://43.157.235.166/v1` | Primary Hermes OpenAI-compatible base URL |
| `HERMES_FALLBACK_URL` | `https://hermes.umang.my.id/v1` | Fallback Hermes base URL |
| `HERMES_API_KEY` | `""` | Bearer token for Hermes Gateway |
| `HERMES_SESSION_KEY` | `agent:main:whatsapp:dm:6281223118683` | Default Hermes session key |
| `HERMES_MODEL` | `gpt-5.6` | Target LLM model ID |
| `HERMES_ALLOW_SELF_SIGNED_TLS` | `false` | Set `true` if upstream uses a self-signed cert |
| `SUARA_TTS_URL` | `https://suara.umang.my.id/v1/audio/speech` | TTS endpoint |
| `TTS_VOICE` | `id-ID-GadisNeural` | TTS voice ID |
| `TTS_SPEED` | `1.2` | Speech rate |
| `WHISPER_STT_URL` | `https://hermes.umang.my.id/v1/audio/transcriptions` | Whisper STT endpoint |
| `WHISPER_API_KEY` | `""` | Optional Whisper bearer token |
| `WHISPER_MODEL` | `Systran/faster-whisper-base` | Whisper model name |
| `HERMES_SUPER_USER` | `6281223118683` | Superuser WhatsApp number |
| `HERMES_ALLOWED_USERS` | `""` | Fallback comma-separated allowed phones if `allowed_users.json` is not mounted |
| `MAGIC_STORE_SSH` | *(unset)* | Optional SSH target (e.g. `user@43.157.235.166`) for remote Magic Code redeem |

## 4. Nginx Reverse Proxy (`wss://` + TLS)

Proxy WebSocket `/ws`, auth API `/api/`, `/health`, and Smart TV web UI `/` to `127.0.0.1:8789`:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name olin.umang.my.id;

    ssl_certificate     /etc/letsencrypt/live/olin.umang.my.id/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/olin.umang.my.id/privkey.pem;

    client_max_body_size 16m;

    location /ws {
        proxy_pass http://127.0.0.1:8789;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:8789;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
