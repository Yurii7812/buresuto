#!/bin/sh
# 既存の管理インストールに、リリースを待たずに新しい更新管理だけを導入する。
set -eu
DIR="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="${BURESUTO_ROOT:-$HOME/.local/share/buresuto}"
BIN="$HOME/.local/bin/buresuto"
UNIT="$HOME/.config/systemd/user/buresuto-updater.service"
[ -f "$ROOT/src/package.json" ] && [ ! -e "$ROOT/src/.git" ] || { echo "管理インストールが見つかりません" >&2; exit 1; }
[ -f "$BIN" ] && [ ! -L "$BIN" ] && grep -Fq 'APP="$ROOT/src"' "$BIN" || { echo "既存の管理ランチャーを確認できません" >&2; exit 1; }
command -v flock >/dev/null || { echo "util-linux (flock) が必要です" >&2; exit 1; }
if systemctl --user is-active --quiet buresuto-updater.service; then
  echo "自動更新サービスが動いています。更新処理中でないことを確認してから systemctl --user stop buresuto-updater.service を実行し、再実行してください。" >&2
  exit 1
fi
if pgrep -u "$(id -u)" -f '[/]tools/updater/updater\.mjs (update|watch)' >/dev/null; then echo "既存の更新プロセスが実行中です" >&2; exit 1; fi
mkdir -p "$ROOT/updater"
exec 9>"$ROOT/updater/update.lock"
flock -n 9 || { echo "別の更新が実行中です" >&2; exit 1; }
[ -f "$BIN.before-dev" ] || cp -p "$BIN" "$BIN.before-dev"
install -m 600 "$DIR/tools/updater/updater.mjs" "$ROOT/updater/updater.mjs.tmp"
mv "$ROOT/updater/updater.mjs.tmp" "$ROOT/updater/updater.mjs"
install -m 755 "$DIR/install/managed-launcher.sh" "$BIN.tmp"
mv "$BIN.tmp" "$BIN"
if [ -f "$UNIT" ]; then
  [ -f "$UNIT.before-dev" ] || cp -p "$UNIT" "$UNIT.before-dev"
  sed 's|/src/tools/updater/updater\.mjs" watch|/updater/updater.mjs" watch|' "$UNIT" > "$UNIT.tmp"
  mv "$UNIT.tmp" "$UNIT"
  systemctl --user daemon-reload
  if systemctl --user is-enabled --quiet buresuto-updater.service; then systemctl --user start buresuto-updater.service; fi
fi
echo "開発更新を有効にしました: buresuto --update-dev"
