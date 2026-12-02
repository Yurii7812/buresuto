#!/bin/sh
# BURESUTO の更新管理を、systemd のユーザーサービスとして入れる(自分で 1 回だけ実行。2026-12-03 修正22)
#   入れる:    sh install-service.sh
#   やめる:    sh install-service.sh --remove
# install/get-linux.sh で入れた物(~/.local/share/buresuto/src)だけが対象。作業フォルダ(開発用)は、更新管理が触らない
set -eu
ROOT="${BURESUTO_ROOT:-$HOME/.local/share/buresuto}"
UNIT="$HOME/.config/systemd/user/buresuto-updater.service"
if [ "${1:-}" = "--remove" ]; then
  systemctl --user disable --now buresuto-updater.service 2>/dev/null || true
  rm -f "$UNIT"; systemctl --user daemon-reload; echo "やめました"; exit 0
fi
[ -f "$ROOT/src/tools/updater/updater.mjs" ] || { echo "$ROOT/src に更新管理がありません。buresuto --update で最新にしてから、もう一度実行してください" >&2; exit 1; }
NODE="$ROOT/node/bin/node"; [ -x "$NODE" ] || NODE="$(command -v node)"
mkdir -p "$(dirname "$UNIT")"
cat > "$UNIT" <<UNITFILE
[Unit]
Description=BURESUTO の更新管理(承認された新しい版を入れる)
After=network-online.target

[Service]
Type=simple
ExecStart=$NODE $ROOT/src/tools/updater/updater.mjs watch
Restart=on-failure
RestartSec=60

[Install]
WantedBy=default.target
UNITFILE
systemctl --user daemon-reload
systemctl --user enable --now buresuto-updater.service
echo "入れました。状況: $NODE $ROOT/src/tools/updater/updater.mjs status"
echo "設定(変えたいときだけ): ~/.config/buresuto-updater/config.json"
