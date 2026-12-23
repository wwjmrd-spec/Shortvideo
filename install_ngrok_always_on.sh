#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  echo "Usage: bash install_ngrok_always_on.sh your-static-domain.ngrok-free.app"
  exit 1
fi

# Strip https:// or trailing slash if pasted
DOMAIN="${DOMAIN#https://}"
DOMAIN="${DOMAIN#http://}"
DOMAIN="${DOMAIN%/}"

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
NGROK_BIN="$(which ngrok)"
PLIST_DIR="$HOME/Library/LaunchAgents"
CF_PLIST="$PLIST_DIR/com.shortscut.tunnel.plist"
NGROK_PLIST="$PLIST_DIR/com.shortscut.ngrok.plist"

mkdir -p "$PLIST_DIR"

echo "🔒 Switching ShortsCut AI to PERMANENT ngrok static domain: https://$DOMAIN"

# Stop temporary Cloudflare Quick Tunnel so only ngrok runs
launchctl unload "$CF_PLIST" 2>/dev/null || true
rm -f "$CF_PLIST"

cat > "$NGROK_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.shortscut.ngrok</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NGROK_BIN</string>
    <string>http</string>
    <string>--url=$DOMAIN</string>
    <string>5555</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$APP_DIR/ngrok.log</string>
  <key>StandardErrorPath</key>
  <string>$APP_DIR/ngrok.log</string>
</dict>
</plist>
EOF

launchctl unload "$NGROK_PLIST" 2>/dev/null || true
launchctl load -w "$NGROK_PLIST"

echo ""
echo "✅ Permanent Always-On URL is LIVE!"
echo "   Permanent URL: https://$DOMAIN"
echo "   Local URL:     http://localhost:5555"
echo ""
echo "🎉 This exact URL will stay the same forever, even after Mac reboots (no Antigravity needed)."
