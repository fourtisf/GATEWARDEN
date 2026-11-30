#!/usr/bin/env bash
# Installs the Gatewarden account server on the VPS (run as root from the repo: bash website/server/install.sh).
# Safe to run again after every "git pull": it only updates the program, never the player data.
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
APP=/opt/gatewarden-accounts
DATA=/var/lib/gatewarden
NGX=/etc/nginx/sites-available/gatewarden

if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'parseInt(process.versions.node)')" -lt 18 ]; then
  echo "Installing Node.js..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

mkdir -p "$APP" "$DATA"
cp "$SRC/server.js" "$APP/server.js"
id gatewarden >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin gatewarden
chown -R gatewarden:gatewarden "$DATA"
chmod 700 "$DATA"

cat > /etc/systemd/system/gatewarden-accounts.service <<UNIT
[Unit]
Description=Gatewarden account server
After=network.target

[Service]
User=gatewarden
Environment=GW_DATA_DIR=$DATA
Environment=GW_PORT=8787
ExecStart=$(command -v node) $APP/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable gatewarden-accounts >/dev/null 2>&1
systemctl restart gatewarden-accounts

# nginx: forward /api/ to the server. Added once, in place, so the HTTPS lines certbot wrote stay untouched.
if [ -f "$NGX" ] && ! grep -q 'location /api/' "$NGX"; then
  cp "$NGX" "$NGX.bak-accounts"
  python3 - "$NGX" <<'PY'
import sys,re
p=sys.argv[1]; s=open(p).read()
blk="location /api/ {\n        proxy_pass http://127.0.0.1:8787;\n        proxy_set_header X-Real-IP $remote_addr;\n        client_max_body_size 1m;\n    }\n\n    "
s,n=re.subn(r'location\s+/\s*\{', lambda m: blk+m.group(0), s)
open(p,'w').write(s); print("nginx: added /api/ to",n,"server block(s)")
PY
  if nginx -t; then systemctl reload nginx; else cp "$NGX.bak-accounts" "$NGX"; echo "nginx test failed, config restored"; exit 1; fi
fi

for i in 1 2 3 4 5; do curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1 && break; node -e 'setTimeout(()=>{},1000)'; done
if curl -fsS http://127.0.0.1:8787/api/health >/dev/null; then echo "OK: account server is running. Player data: $DATA/users.json (back this file up)."; else echo "FAILED: see  journalctl -u gatewarden-accounts -n 30"; exit 1; fi
