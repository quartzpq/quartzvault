#!/usr/bin/env bash
# Install a Quartz seed node on a fresh Ubuntu/Debian server, as root.
#
#   curl -fsSL https://raw.githubusercontent.com/quartzpq/quartzvault/main/deploy/install-node.sh | bash -s -- --domain node.example.org
#
# Options
#   --domain D       public name of this node; sets up nginx + Let's Encrypt HTTPS (point DNS here first)
#   --email E        email for Let's Encrypt notices (optional)
#   --seeds URLS     comma-separated peers to sync from (default https://quartzpq.xyz)
#   --mine ADDRESS   also run a low-priority miner paying ADDRESS
#   --threads N      miner threads (default 1)
#   --port P         local port for the node (default 8787)
#   --repo URL       git repository (default https://github.com/quartzpq/quartzvault.git)
# Run it again to update the code; data/ is kept.
set -euo pipefail

DOMAIN="" EMAIL="" SEEDS="https://quartzpq.xyz" MINE="" THREADS=1 PORT=8787
REPO="https://github.com/quartzpq/quartzvault.git" DIR=/opt/quartz
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --seeds) SEEDS="$2"; shift 2 ;;
    --mine) MINE="$2"; shift 2 ;;
    --threads) THREADS="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
command -v apt-get >/dev/null || { echo "this script needs Ubuntu or Debian (apt)" >&2; exit 1; }
if [ -n "$MINE" ] && ! [[ "$MINE" =~ ^0x[0-9a-f]{64}$ ]]; then echo "--mine needs a Quartz address (0x + 64 lowercase hex)" >&2; exit 1; fi
if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]]; then echo "bad --domain" >&2; exit 1; fi
[[ "$PORT" =~ ^[0-9]+$ && "$THREADS" =~ ^[0-9]+$ ]] || { echo "--port and --threads must be numbers" >&2; exit 1; }

say "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates >/dev/null
[ -n "$DOMAIN" ] && apt-get install -y -qq nginx certbot python3-certbot-nginx >/dev/null

say "Node.js 22+"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node -v

say "code in $DIR"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone --depth 1 "$REPO" "$DIR"; fi
cd "$DIR"
if command -v npm >/dev/null; then npm ci --omit=dev --no-audit --no-fund
else
  # node without npm (some distro packages): use a throwaway npm, nothing installed globally
  tmp=$(mktemp -d); curl -fsSL https://registry.npmjs.org/npm/-/npm-10.9.2.tgz | tar -xz -C "$tmp"
  node "$tmp/package/bin/npm-cli.js" ci --omit=dev --no-audit --no-fund; rm -rf "$tmp"
fi
id qvlt >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin qvlt
mkdir -p "$DIR/data"; chown -R root:root "$DIR"; chown -R qvlt:qvlt "$DIR/data"; chmod 700 "$DIR/data"

say "service"
PUBLIC_URL=""; [ -n "$DOMAIN" ] && PUBLIC_URL="https://$DOMAIN"
cat > /etc/systemd/system/quartz.service <<UNIT
[Unit]
Description=Quartz post-quantum node
After=network-online.target
Wants=network-online.target

[Service]
User=qvlt
WorkingDirectory=$DIR
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=$PORT
Environment=SEEDS=$SEEDS
Environment=PUBLIC_URL=$PUBLIC_URL
Environment=TRUST_PROXY=$([ -n "$DOMAIN" ] && echo 1 || echo 0)
ExecStart=$(command -v node) node/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DIR/data

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable quartz >/dev/null 2>&1
systemctl restart quartz

if [ -n "$DOMAIN" ]; then
  say "nginx + HTTPS for $DOMAIN"
  cat > "/etc/nginx/sites-available/$DOMAIN" <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 5m;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
    }
}
NGINX
  ln -sf "/etc/nginx/sites-available/$DOMAIN" "/etc/nginx/sites-enabled/$DOMAIN"
  nginx -t && systemctl reload nginx
  if [ -n "$EMAIL" ]; then EM=(--email "$EMAIL"); else EM=(--register-unsafely-without-email); fi
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect "${EM[@]}" \
    || echo "!! certbot failed: check that $DOMAIN points at this server, then run: certbot --nginx -d $DOMAIN"
fi

if [ -n "$MINE" ]; then
  say "miner ($THREADS thread(s), low priority)"
  cat > /etc/systemd/system/quartz-miner.service <<UNIT
[Unit]
Description=Quartz miner
After=quartz.service
Requires=quartz.service

[Service]
User=qvlt
WorkingDirectory=$DIR
ExecStart=$(command -v node) tools/miner.js --address $MINE --node http://127.0.0.1:$PORT --threads $THREADS
Restart=always
RestartSec=5
Nice=19
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload; systemctl enable --now quartz-miner >/dev/null 2>&1; systemctl restart quartz-miner
fi

say "status"
sleep 5
systemctl is-active quartz
curl -fsS "http://127.0.0.1:$PORT/api/status" | grep -E '"network"|"height"|"peers"' || true
echo
echo "Logs:   journalctl -u quartz -f"
[ -n "$DOMAIN" ] && echo "Public: https://$DOMAIN  (peers: https://$DOMAIN/api/peers)"
echo "It syncs from $SEEDS; give it a minute to catch up."
