#!/usr/bin/env bash
# Player numbers and feedback from the account server. Run on the VPS as root:
#   bash website/server/stats.sh             (last 14 days)
#   bash website/server/stats.sh 30          (last 30 days)
#   bash website/server/stats.sh feedback    (last 30 messages from players)
APP=/opt/gatewarden-accounts; DATA=/var/lib/gatewarden
[ -f "$APP/server.js" ] || { echo "Run  bash website/server/install.sh  first."; exit 1; }
grep -q -- "--stats" "$APP/server.js" || { echo "The installed server is old. Run  bash website/server/install.sh  first."; exit 1; }
if [ "$1" = "feedback" ]; then runuser -u gatewarden -- env GW_DATA_DIR="$DATA" "$(command -v node)" "$APP/server.js" --feedback "${2:-30}"
else runuser -u gatewarden -- env GW_DATA_DIR="$DATA" "$(command -v node)" "$APP/server.js" --stats "${1:-14}"; fi
