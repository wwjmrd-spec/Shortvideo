#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
PYTHON_BIN="$(which python3.11 || which python3)"
PLIST_DIR="$HOME/Library/LaunchAgents"
SERVER_PLIST="$PLIST_DIR/com.shortscut.server.plist"
TUNNEL_PLIST="$PLIST_DIR/com.shortscut.tunnel.plist"

mkdir -p "$PLIST_DIR"

echo "🎬 Setting up ShortsCut AI Always-On Service..."
echo "📁 App Directory: $APP_DIR"
echo "🐍 Python: $PYTHON_BIN"

# 1. Install cloudflared binary locally if missing (supports Intel amd64 & Apple Silicon arm64)
LOCAL_BIN="$APP_DIR/bin"
mkdir -p "$LOCAL_BIN"
if command -v cloudflared &>/dev/null; then
  CLOUDFLARED_BIN="$(which cloudflared)"
elif [ -x "$LOCAL_BIN/cloudflared" ]; then
  CLOUDFLARED_BIN="$LOCAL_BIN/cloudflared"
else
  ARCH="$(uname -m)"
  if [ "$ARCH" = "arm64" ]; then
    CF_TGZ="cloudflared-darwin-arm64.tgz"
  else
    CF_TGZ="cloudflared-darwin-amd64.tgz"
  fi
  echo "📦 Downloading official cloudflared ($CF_TGZ)..."
  curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/$CF_TGZ" -o "$LOCAL_BIN/$CF_TGZ"
  tar -xzf "$LOCAL_BIN/$CF_TGZ" -C "$LOCAL_BIN"
  rm -f "$LOCAL_BIN/$CF_TGZ"
  chmod +x "$LOCAL_BIN/cloudflared"
  CLOUDFLARED_BIN="$LOCAL_BIN/cloudflared"
fi
echo "🌐 cloudflared: $CLOUDFLARED_BIN"

# 2. Create macOS LaunchAgent for ShortsCut AI Flask server (auto-starts & auto-restarts)
cat > "$SERVER_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.shortscut.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PYTHON_BIN</string>
    <string>$APP_DIR/server.py</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$APP_DIR/server.log</string>
  <key>StandardErrorPath</key>
  <string>$APP_DIR/server.log</string>
</dict>
</plist>
EOF

# 3. Create macOS LaunchAgent for Cloudflare Tunnel (remote HTTPS access from any device)
if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  # Extract just the raw token in case the user pasted the full cloudflared command
  CLOUDFLARE_TUNNEL_TOKEN="${CLOUDFLARE_TUNNEL_TOKEN##* }"
  TUNNEL_ARGS="    <string>$CLOUDFLARED_BIN</string>
    <string>tunnel</string>
    <string>--no-autoupdate</string>
    <string>--protocol</string>
    <string>http2</string>
    <string>run</string>
    <string>--token</string>
    <string>$CLOUDFLARE_TUNNEL_TOKEN</string>"
  echo "🔒 Configuring PERMANENT Cloudflare Named Tunnel..."
else
  TUNNEL_ARGS="    <string>$CLOUDFLARED_BIN</string>
    <string>tunnel</string>
    <string>--no-autoupdate</string>
    <string>--protocol</string>
    <string>http2</string>
    <string>--url</string>
    <string>http://localhost:5555</string>"
  echo "⚡ Configuring Cloudflare Quick Tunnel (set CLOUDFLARE_TUNNEL_TOKEN for a fixed custom URL)..."
fi

cat > "$TUNNEL_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.shortscut.tunnel</string>
  <key>ProgramArguments</key>
  <array>
$TUNNEL_ARGS
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$APP_DIR/tunnel.log</string>
  <key>StandardErrorPath</key>
  <string>$APP_DIR/tunnel.log</string>
</dict>
</plist>
EOF

# Reload services cleanly (and remove any old capped ngrok LaunchAgent)
NGROK_PLIST="$PLIST_DIR/com.shortscut.ngrok.plist"
launchctl unload "$NGROK_PLIST" 2>/dev/null || true
rm -f "$NGROK_PLIST"
launchctl unload "$SERVER_PLIST" 2>/dev/null || true
launchctl unload "$TUNNEL_PLIST" 2>/dev/null || true

# Stop any stray manual server on port 5555
lsof -ti :5555 | xargs kill -9 2>/dev/null || true
rm -f "$APP_DIR/tunnel.log"
sleep 1

launchctl load -w "$SERVER_PLIST"
launchctl load -w "$TUNNEL_PLIST"

if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  echo "⏳ Connecting permanent Cloudflare Named Tunnel..."
  for i in $(seq 1 15); do
    if grep -q "Registered tunnel connection" "$APP_DIR/tunnel.log" 2>/dev/null; then
      echo ""
      echo "✅ ShortsCut AI Permanent Cloudflare Tunnel is LIVE & ALWAYS-ON!"
      echo "   Local URL:  http://localhost:5555"
      echo "   Public URL: Open your configured subdomain (e.g. https://shorts.yourdomain.com)"
      echo ""
      echo "🎉 Unlimited bandwidth, permanent URL, auto-starts on reboot (no Antigravity needed)."
      exit 0
    fi
    sleep 1
  done
  echo "✅ Services loaded! Check $APP_DIR/tunnel.log to verify tunnel connection."
  exit 0
fi

echo "⏳ Waiting for public HTTPS URL..."
for i in $(seq 1 15); do
  URL=$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$APP_DIR/tunnel.log" 2>/dev/null | tail -n 1 || true)
  if [ -n "$URL" ]; then
    echo ""
    echo "✅ ShortsCut AI is LIVE & ALWAYS-ON!"
    echo "   Local URL:  http://localhost:5555"
    echo "   Public URL: $URL"
    echo ""
    echo "📱 Open the Public URL on your phone or any device!"
    exit 0
  fi
  sleep 1
done

echo "✅ Services loaded! Check $APP_DIR/tunnel.log for your public URL."
