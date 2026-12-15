import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const downloadsDir = args[0] || 'staging/downloads';
const manifestIdx = args.indexOf('--manifest');
const manifestPath = manifestIdx >= 0 ? args[manifestIdx + 1] : '';

const version = process.env.VERSION || '0.1.0';
const base = 'https://olin-ai.asisten.umang.my.id/downloads';

const files = fs.existsSync(downloadsDir) ? fs.readdirSync(downloadsDir).sort() : [];
const pick = (re) => files.find((f) => re.test(f));

const macDmg = pick(/\.dmg$/i);
const macZip = pick(/\.zip$/i);
const winSetup = pick(/Setup.*\.exe$/i);
const winPortable = pick(/portable.*\.exe$/i);
const linuxAppImage = pick(/\.AppImage$/i);
const apk = pick(/\.apk$/i);

const macZipUrl = macZip ? `${base}/${encodeURIComponent(macZip)}` : `${base}/`;
const extractVer = (name) => (name || '').match(/(\d+\.\d+\.\d+)/)?.[1] || '';
const cmpSemver = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
};
const macVersion = extractVer(macDmg || macZip) || version;
const winVersion = extractVer(winSetup || winPortable) || version;
const tvVersion = extractVer(apk) || version;
const effectiveVersion = [version, macVersion, winVersion, tvVersion]
  .filter(Boolean)
  .sort(cmpSemver)
  .pop() || version;

const installMacSh = `#!/usr/bin/env bash
set -euo pipefail
ZIP_URL="${macZipUrl}"
TMP_ZIP="/tmp/oline-assistant-latest.zip"
echo "Mengunduh OLINe Assistant v${macVersion} untuk macOS..."
curl -fL --progress-bar "$ZIP_URL" -o "$TMP_ZIP"
pkill -f "OLINe Assistant" >/dev/null 2>&1 || true
rm -rf "/Applications/OLINe Assistant.app"
ditto -xk "$TMP_ZIP" /Applications/
rm -f "$TMP_ZIP"
xattr -cr "/Applications/OLINe Assistant.app"
echo "Selesai! Membuka OLINe Assistant..."
open -a "/Applications/OLINe Assistant.app"
`;

fs.writeFileSync(path.join(downloadsDir, 'install-mac.sh'), installMacSh, { mode: 0o755 });

const linkItem = (label, file) =>
  file
    ? `<a class="btn" href="${base}/${encodeURIComponent(file)}">${label} <span>(${file})</span></a>`
    : '';

const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Download OLINe Assistant — POSDIGI</title>
  <style>
    :root { --navy:#002d5b; --orange:#e45b18; --bg:#f4f7fb; --card:#ffffff; --border:#dce5f0; }
    * { box-sizing:border-box; }
    body { margin:0; font:14px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:#0f172a; }
    header { background:var(--navy); color:#fff; padding:24px 20px; }
    .wrap { max-width:880px; margin:0 auto; }
    header h1 { margin:0; font-size:22px; }
    header p { margin:4px 0 0; opacity:.85; font-size:13px; }
    main { padding:20px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px 20px; margin-bottom:16px; box-shadow:0 4px 16px rgba(0,45,91,.06); }
    h2 { margin:0 0 10px; font-size:16px; color:var(--navy); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:10px; }
    .btn { display:block; text-decoration:none; background:#f8fafc; border:1px solid var(--border); color:var(--navy); padding:11px 14px; border-radius:12px; font-weight:700; }
    .btn:hover { border-color:var(--orange); background:#fff7f2; }
    .btn span { display:block; font-size:11px; font-weight:500; color:#64748b; margin-top:2px; word-break:break-all; }
    .cmd-box { position:relative; background:#0b1526; color:#e2e8f0; border-radius:12px; padding:12px 76px 12px 14px; font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; overflow-x:auto; margin:8px 0 12px; }
    .copy-btn { position:absolute; top:8px; right:8px; border:0; border-radius:8px; background:var(--orange); color:#fff; padding:5px 10px; font-size:11px; font-weight:700; cursor:pointer; }
    .note { font-size:12.5px; color:#475569; margin:6px 0; }
    code { background:#e2e8f0; padding:1px 5px; border-radius:5px; font-size:12px; }
  </style>
</head>
<body>
  <header>
    <div class="wrap">
      <h1>OLINe Assistant — Download Center (v${effectiveVersion})</h1>
      <p>PT Pos Finansial Indonesia (POSDIGI) · <a href="/version.json" style="color:#ffd4b8">version.json</a></p>
    </div>
  </header>
  <main class="wrap">
    <section class="card">
      <h2>Installer Resmi</h2>
      <div class="grid">
        ${linkItem('macOS Apple Silicon (.dmg)', macDmg)}
        ${linkItem('macOS Archive (.zip)', macZip)}
        ${linkItem('Windows Installer (.exe)', winSetup)}
        ${linkItem('Windows Portable (.exe)', winPortable)}
        ${linkItem('Android / Google TV (.apk)', apk)}
      </div>
    </section>

    <section class="card">
      <h2>README Instalasi macOS (Atasi Error "is damaged and can't be opened")</h2>
      <p class="note">Karena build macOS internal belum memakai sertifikat Apple Developer ID, file <code>.dmg</code> yang diunduh lewat browser diberi karantina oleh Gatekeeper. Gunakan salah satu cara berikut di <strong>Terminal</strong>:</p>
      <p class="note"><strong>1. Install otomatis 1 baris via curl (direkomendasikan):</strong></p>
      <div class="cmd-box"><code id="cmd-curl" style="background:none;padding:0;color:inherit">curl -fsSL ${base}/install-mac.sh | bash</code><button class="copy-btn" onclick="copyCmd('cmd-curl', this)">Copy</button></div>

      <p class="note"><strong>2. Atau jika sudah terlanjur download &amp; drag <code>.dmg</code> dari browser:</strong></p>
      <div class="cmd-box"><code id="cmd-xattr" style="background:none;padding:0;color:inherit">xattr -cr "/Applications/OLINe Assistant.app"</code><button class="copy-btn" onclick="copyCmd('cmd-xattr', this)">Copy</button></div>
    </section>
  </main>
  <script>
    function copyCmd(id, btn) {
      const txt = document.getElementById(id).textContent;
      navigator.clipboard.writeText(txt).then(() => {
        const old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => btn.textContent = old, 1500);
      });
    }
  </script>
</body>
</html>
`;

fs.writeFileSync(path.join(downloadsDir, 'index.html'), html, 'utf8');

if (manifestPath) {
  let prev = {};
  try {
    prev = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    // Ignore missing/invalid previous manifest
  }
  const tvVerMatch = (apk || '').match(/(\d+\.\d+\.\d+)/);
  const runCode = Number(process.env.VERSION_CODE || prev?.androidTv?.versionCode || 1);
  const manifest = {
    version: effectiveVersion,
    releaseDate: new Date().toISOString(),
    notes: process.env.NOTES || prev.notes || `Release v${version}`,
    desktop: {
      mac: {
        ...(macDmg ? { url: `${base}/${encodeURIComponent(macDmg)}` } : {}),
        ...(macZip ? { zipUrl: `${base}/${encodeURIComponent(macZip)}` } : {}),
      },
      win: {
        ...(winSetup ? { url: `${base}/${encodeURIComponent(winSetup)}` } : {}),
      },
      linux: {
        ...(linuxAppImage ? { url: `${base}/${encodeURIComponent(linuxAppImage)}` } : {}),
      },
    },
    androidTv: {
      versionCode: runCode,
      versionName: tvVerMatch ? tvVerMatch[1] : version,
      ...(apk ? { apkUrl: `${base}/${encodeURIComponent(apk)}` } : {}),
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}

console.log('Generated index.html and install-mac.sh in', downloadsDir);
