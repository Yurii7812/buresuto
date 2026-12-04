#!/bin/sh
# BURESUTO の更新管理を、systemd のユーザーサービスとして入れる(自分で 1 回だけ実行。2026-12-03 修正22)
#   入れる:    sh install-service.sh
#   やめる:    sh install-service.sh --remove
# install/get-linux.sh で入れた物(~/.local/share/buresuto/src)だけが対象。作業フォルダ(開発用)は、更新管理が触らない
set -eu
ROOT="${BURESUTO_ROOT:-$HOME/.local/share/buresuto}"
UNIT="$HOME/.config/systemd/user/buresuto-updater.service"
GATEWAY_UNIT="$HOME/.config/systemd/user/buresuto-gateway.service"
GATEWAY_PATH="$HOME/.config/systemd/user/buresuto-gateway.path"
if [ "${1:-}" = "--remove" ]; then
  systemctl --user disable --now buresuto-gateway.path 2>/dev/null || true
  systemctl --user disable --now buresuto-gateway.service 2>/dev/null || true
  systemctl --user disable --now buresuto-updater.service 2>/dev/null || true
  rm -f "$UNIT" "$GATEWAY_UNIT" "$GATEWAY_PATH"; systemctl --user daemon-reload; echo "やめました"; exit 0
fi
[ -f "$ROOT/src/tools/updater/updater.mjs" ] || { echo "$ROOT/src に更新管理がありません。buresuto --update で最新にしてから、もう一度実行してください" >&2; exit 1; }
[ ! -e "$ROOT/src/.git" ] || { echo "開発用の Git 作業フォルダは更新管理に登録できません" >&2; exit 1; }
NODE="$ROOT/node/bin/node"; [ -x "$NODE" ] || NODE="$(command -v node)"
mkdir -p "$(dirname "$UNIT")" "$ROOT/updater"
[ -f "$ROOT/updater/updater.mjs" ] || install -m 600 "$ROOT/src/tools/updater/updater.mjs" "$ROOT/updater/updater.mjs"
cat > "$UNIT" <<UNITFILE
[Unit]
Description=BURESUTO の更新管理(承認された新しい版を入れる)
After=network-online.target

[Service]
Type=simple
Environment="PATH=$ROOT/node/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
ExecStart="$NODE" "$ROOT/updater/updater.mjs" watch
Restart=on-failure
RestartSec=60

[Install]
WantedBy=default.target
UNITFILE
# 本体の更新で src を入れ替えても接続を維持するため、独立した場所で動かす。
mkdir -p "$ROOT/gateway"
cat > "$GATEWAY_UNIT" <<UNITFILE
[Unit]
Description=BURESUTO の MCP・スマホ用ゲートウェイ
After=network-online.target

[Service]
Type=simple
ExecStartPre=-/usr/bin/install -m 600 "$ROOT/src/dist/main/gateway.js" "$ROOT/gateway/gateway.js"
ExecStart="$NODE" "$ROOT/gateway/gateway.js"
Restart=on-failure
RestartSec=10
UMask=0077

UNITFILE
cat > "$GATEWAY_PATH" <<UNITFILE
[Unit]
Description=BURESUTO のゲートウェイの初回起動

[Path]
PathExists=$ROOT/src/dist/main/gateway.js

[Install]
WantedBy=default.target
UNITFILE
systemctl --user daemon-reload
systemctl --user enable --now buresuto-gateway.path buresuto-updater.service
echo "入れました。状況: $NODE $ROOT/src/tools/updater/updater.mjs status"
echo "設定(変えたいときだけ): ~/.config/buresuto-updater/config.json"
