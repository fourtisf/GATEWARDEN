#!/bin/sh
# Gatewarden website visitor numbers from the nginx access log (no tracking script, no outside service).
# Run on the VPS:  sh /opt/gatewarden/website/scripts/stats.sh
# Counts unique visitors (by IP address) per day for the landing page and for the game page.
LOGS="/var/log/nginx/access.log /var/log/nginx/access.log.1"
echo "Tanggal        Pengunjung  BukaHalamanDepan  BukaGame"
cat $LOGS 2>/dev/null | awk '
  $9==200 || $9==304 {
    split($4,t,":"); d=substr(t[1],2);
    if ($7=="/" || $7=="/index.html") { home[d]++; ip[d" "$1]=1; days[d]=1 }
    else if ($7=="/play" || $7=="/play.html") { play[d]++; ip[d" "$1]=1; days[d]=1 }
  }
  END {
    for (k in ip) { split(k,a," "); u[a[1]]++ }
    for (d in days) printf "%-14s %-11d %-17d %d\n", d, u[d], home[d], play[d]
  }' | sort -t/ -k3n -k2M -k1n | tail -14
