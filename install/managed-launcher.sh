#!/bin/sh
set -eu
ROOT="${BURESUTO_ROOT:-$HOME/.local/share/buresuto}"
APP="$ROOT/src"
if [ -d "$ROOT/node/bin" ]; then PATH="$ROOT/node/bin:$PATH"; export PATH; fi
UPDATER="$ROOT/updater/updater.mjs"
[ -f "$UPDATER" ] || UPDATER="$APP/tools/updater/updater.mjs"
case "${1:-}" in
  --update-dev)
    [ -f "$UPDATER" ] || { echo "更新管理が見つかりません" >&2; exit 1; }
    shift
    exec node "$UPDATER" update-dev --now "$@" ;;
  --update)
    if [ -f "$APP/tools/updater/updater.mjs" ] && [ ! -e "$APP/.git" ]; then exec node "$UPDATER" update --now --stable; fi
    if [ -f "$APP/install/get-linux.sh" ]; then exec sh "$APP/install/get-linux.sh"; fi
    exec sh -c 'curl -fsSL https://raw.githubusercontent.com/Yurii7812/buresuto/main/install/bootstrap.sh | sh' ;;
  --version) exec node -p 'require(process.argv[1]).version' "$APP/package.json" ;;
  --help|-h) printf '%s\n' 'buresuto             アプリを起動' 'buresuto --update    安定版に更新' 'buresuto --update-dev  main の検査済みコミットに更新(リリース不要)' 'buresuto --version   バージョンを表示'; exit 0 ;;
esac
[ -x "$APP/node_modules/electron/dist/electron" ] || {
  echo "アプリが見つかりません。次の 1 行で、入れ直してください:" >&2
  echo "  curl -fsSL https://raw.githubusercontent.com/Yurii7812/buresuto/main/install/bootstrap.sh | sh" >&2
  exit 1
}
exec "$APP/node_modules/electron/dist/electron" "$APP" "$@"
