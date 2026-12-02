#!/usr/bin/env bash
# Give Diamonds to one player account. Run on the VPS as root:
#   bash website/server/gift.sh GW-123456 5000      (Diamonds)
#   bash website/server/gift.sh GW-123456 vip       (30 days of Gate Membership)
set -e
ID="$1"; N="$2"
if [ -z "$ID" ] || [ -z "$N" ]; then echo "Usage: bash website/server/gift.sh GW-123456 5000"; exit 1; fi
APP=/opt/gatewarden-accounts; DATA=/var/lib/gatewarden
[ -f "$APP/server.js" ] || { echo "Run  bash website/server/install.sh  first."; exit 1; }
grep -q -- "--gift" "$APP/server.js" || { echo "The installed server is old. Run  bash website/server/install.sh  first."; exit 1; }
systemctl stop gatewarden-accounts
runuser -u gatewarden -- env GW_DATA_DIR="$DATA" "$(command -v node)" "$APP/server.js" --gift "$ID" "$N" || true
systemctl start gatewarden-accounts
echo "Service is running again."
