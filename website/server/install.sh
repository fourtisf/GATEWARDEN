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

# Email for login codes: the mailbox that sends them (for example support@gatewarden.fun on Hostinger, or a Gmail address).
# Stored only on this server in $MAILENV (readable by root). Run "bash website/server/install.sh --mail" to change it.
MAILENV=/etc/gatewarden/mail.env
mkdir -p /etc/gatewarden
if [ "$1" = "--mail" ] || ! grep -q '^GW_SMTP_PASS=.\+' "$MAILENV" 2>/dev/null; then
  echo
  echo "Login codes are sent from your own mailbox."
  read -r -p "Email address that sends the codes [support@gatewarden.fun]: " GW_U
  GW_U="${GW_U:-support@gatewarden.fun}"
  case "$GW_U" in
    *@gmail.com) GW_H=smtp.gmail.com; echo "Gmail needs an App Password: https://myaccount.google.com/apppasswords" ;;
    *) GW_H=smtp.hostinger.com ;;
  esac
  read -r -p "Mail server [$GW_H]: " GW_H2
  GW_H="${GW_H2:-$GW_H}"
  read -r -s -p "Password of that mailbox (typing is hidden): " GW_P; echo
  case "$GW_P" in *"'"*) echo "That password contains a ' character, which cannot be stored. Change the mailbox password and run this again."; GW_P="" ;; esac
  if [ -n "$GW_U" ] && [ -n "$GW_P" ]; then
    ( umask 077; printf "GW_SMTP_USER='%s'\nGW_SMTP_PASS='%s'\nGW_SMTP_HOST='%s'\nGW_SMTP_PORT=465\n" "$GW_U" "$GW_P" "$GW_H" > "$MAILENV" )
    echo "Saved. The password you typed has ${#GW_P} characters (count them against the real one)."
  else
    echo "Skipped: login stays hidden in the game until this is filled in."
  fi
fi

# Payments (Midtrans). Run "bash website/server/install.sh --pay" to set or change them.
PAYENV=/etc/gatewarden/pay.env
if [ "$1" = "--paypal" ]; then
  echo
  echo "Payments through PayPal (US dollars). Get both values from developer.paypal.com -> Apps & Credentials -> your app."
  echo "Use the LIVE tab for real money, the SANDBOX tab for testing."
  read -r -p "PayPal Client ID: " GW_PI
  read -r -s -p "PayPal Secret (typing is hidden): " GW_PS; echo
  read -r -p "Are these LIVE credentials (real money)? [y/N]: " GW_PL
  read -r -p "Launch sale ends on (YYYY-MM-DD, or off) [2026-12-31]: " GW_SU
  GW_SU="${GW_SU:-2026-12-31}"
  case "$GW_PL" in y|Y) GW_PL=1 ;; *) GW_PL=0 ;; esac
  if [ -n "$GW_PI" ] && [ -n "$GW_PS" ]; then
    ( umask 077; printf "GW_PAYPAL_CLIENT_ID='%s'\nGW_PAYPAL_SECRET='%s'\nGW_PAYPAL_LIVE=%s\nGW_SALE_UNTIL=%s\nGW_SITE_URL=https://gatewarden.fun\n" "$GW_PI" "$GW_PS" "$GW_PL" "$GW_SU" > "$PAYENV" )
    echo "Saved. Client ID length: ${#GW_PI}, secret length: ${#GW_PS}. Mode: $([ "$GW_PL" = 1 ] && echo LIVE || echo sandbox)."
  else
    echo "Skipped: nothing changed."
  fi
fi
if [ "$1" = "--pay" ]; then
  echo
  echo "Payments use Midtrans. Get the Server Key from dashboard.midtrans.com -> Settings -> Access Keys."
  echo "In the same dashboard set Settings -> Payment -> Notification URL to:  https://gatewarden.fun/api/pay/midtrans"
  read -r -s -p "Midtrans Server Key (typing is hidden): " GW_K; echo
  read -r -p "Is this the PRODUCTION key (real money)? [y/N]: " GW_PR
  read -r -p "Launch sale ends on (YYYY-MM-DD, or off) [2026-12-31]: " GW_SU
  GW_SU="${GW_SU:-2026-12-31}"
  read -r -p "Rupiah per 1 US dollar (prices are in dollars, Midtrans charges Rupiah) [16500]: " GW_RT
  case "$GW_PR" in y|Y) GW_PR=1 ;; *) GW_PR=0 ;; esac
  if [ -n "$GW_K" ]; then
    ( umask 077; printf "GW_MIDTRANS_SERVER_KEY='%s'\nGW_MIDTRANS_PROD=%s\nGW_SALE_UNTIL=%s\nGW_USD_IDR=%s\nGW_SITE_URL=https://gatewarden.fun\n" "$GW_K" "$GW_PR" "$GW_SU" "${GW_RT:-16500}" > "$PAYENV" )
    echo "Saved. Key length: ${#GW_K} characters. Mode: $([ "$GW_PR" = 1 ] && echo PRODUCTION || echo sandbox)."
  else
    echo "Skipped: nothing changed."
  fi
fi

cat > /etc/systemd/system/gatewarden-accounts.service <<UNIT
[Unit]
Description=Gatewarden account server
After=network.target

[Service]
User=gatewarden
Environment=GW_DATA_DIR=$DATA
Environment=GW_PORT=8787
EnvironmentFile=-/etc/gatewarden/mail.env
EnvironmentFile=-/etc/gatewarden/pay.env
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
if ! curl -fsS http://127.0.0.1:8787/api/health >/dev/null; then echo "FAILED: see  journalctl -u gatewarden-accounts -n 30"; exit 1; fi
echo "OK: account server is running. Player data: $DATA/users.json (back this file up)."
if curl -fsS http://127.0.0.1:8787/api/health | grep -q '"pay":true'; then echo "Payments: ON"; else echo "Payments: off (turn on with:  bash website/server/install.sh --paypal   or   --pay for Midtrans)"; fi
if grep -q '^GW_SMTP_PASS=.\+' "$MAILENV" 2>/dev/null; then
  GW_U="$(grep '^GW_SMTP_USER=' "$MAILENV" | cut -d= -f2- | tr -d "'")"
  echo "Sending a test email to $GW_U ..."
  ( set -a; . "$MAILENV"; set +a; node "$APP/server.js" --test-mail "$GW_U" ) || echo "Email is NOT working yet. Fix it with:  bash website/server/install.sh --mail"
else
  echo "Email is not set up, so the game will not show the login button yet. Run:  bash website/server/install.sh --mail"
fi
