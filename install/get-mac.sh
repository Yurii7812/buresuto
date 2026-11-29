#!/bin/sh
# BURESUTO を入れる・最新にする(Mac)。Releases のいちばん新しい完成品(.dmg)を「アプリケーション」に入れる。
#   curl -fsSL https://raw.githubusercontent.com/Yurii7812/buresuto/main/install/bootstrap.sh | sh
# 署名していないので、ダウンロードの印を外し、その場の印(アドホック署名)を付け直す(「壊れている」「開けません」と出ないように)。
# Mac は自動では更新しないので、新しい版が出たら同じ 1 行をもう一度
set -eu
say() { printf '%s\n' "$*"; }
[ "$(uname -s)" = Darwin ] || { say "Mac だけに対応しています"; exit 1; }
# いちばん新しい版の番号は、Releases の latest の転送先から読む(GitHub の API は問い合わせが多いと断られるので使わない)
GH="${BURESUTO_GH:-Yurii7812/buresuto}"
TAG=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$GH/releases/latest" | sed 's#.*/tag/##')
V=${TAG#v}
case "$TAG" in v[0-9]*) ;; *) say "いちばん新しい版が分かりません"; exit 1 ;; esac
# M1 以降は -arm64.dmg、Intel はそれ以外の .dmg
case "$(uname -m)" in arm64) F="BURESUTO-$V-arm64.dmg" ;; *) F="BURESUTO-$V.dmg" ;; esac
URL="https://github.com/$GH/releases/download/$TAG/$F"
APP=BURESUTO
# 旧名のタグに付いている DMG も、新しい URL から取得できる。
if ! curl -fsIL -o /dev/null "$URL"; then
  APP=BRESUTO
  URL="https://github.com/$GH/releases/download/$TAG/$APP-${F#BURESUTO-}"
fi
T=$(mktemp -d)
say "取得しています: $(basename "$URL")"
curl -fL --progress-bar -o "$T/b.dmg" "$URL"
if pgrep -x BURESUTO >/dev/null 2>&1 || pgrep -x BRESUTO >/dev/null 2>&1; then say "BURESUTO が動いています。閉じてから、もう一度実行してください"; exit 1; fi
MNT="$T/mnt"; mkdir -p "$MNT"
hdiutil attach -nobrowse -quiet -mountpoint "$MNT" "$T/b.dmg"
DEST=/Applications
[ -w "$DEST" ] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
test -d "$MNT/$APP.app"
rm -rf "$DEST/$APP.app"
cp -R "$MNT/$APP.app" "$DEST/"
if [ "$APP" = BURESUTO ]; then rm -rf "$DEST/BRESUTO.app"; fi
hdiutil detach -quiet "$MNT" || true
rm -rf "$T"
xattr -dr com.apple.quarantine "$DEST/$APP.app" 2>/dev/null || true
codesign --force --deep --sign - "$DEST/$APP.app" >/dev/null 2>&1 || say "(印の付け直しはできませんでした。開けないときは、右クリック →「開く」)"
say "入れました: $DEST/$APP.app(Launchpad・Spotlight から $APP で開けます)。新しい版が出たら、同じ 1 行をもう一度"
