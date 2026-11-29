#!/bin/sh
# ランチャー(アプリの検索)から「BURESUTO」、端末から「buresuto」か「BURESUTO」で起動できるようにする
# (2026-11-27: 表示は大文字 BURESUTO、コマンドは小文字・大文字の両方、フォルダは小文字)
# (2026-11-26 に ThinkDraw から改名。前の thinkdraw のコマンド・ランチャー・アイコンは消す)
set -e
DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
chmod +x "$DIR/install/buresuto.sh"
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/512x512/apps"
cp "$DIR/assets/icon.png" "$HOME/.local/share/icons/hicolor/512x512/apps/buresuto.png"
# 絵の SVG は Qt(KDE)が正しく描けないことがあるので、PNG だけを各サイズで入れる
for s in 16 24 32 48 64 128 256; do
  mkdir -p "$HOME/.local/share/icons/hicolor/${s}x${s}/apps"
  rsvg-convert -w $s -h $s "$DIR/assets/icon.svg" -o "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/buresuto.png" 2>/dev/null || cp "$DIR/assets/icon.png" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/buresuto.png"
done
ln -sf "$DIR/install/buresuto.sh" "$HOME/.local/bin/buresuto"
ln -sf "$DIR/install/buresuto.sh" "$HOME/.local/bin/BURESUTO"
cat > "$HOME/.local/share/applications/buresuto.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=BURESUTO
GenericName=ブレスト・ノート
Comment=無限キャンバスに書き散らして、束ねて整理する
Exec="$HOME/.local/bin/buresuto" %U
Icon=buresuto
Terminal=false
Categories=Office;Utility;
Keywords=buresuto;BURESUTO;ブレスト;ノート;タロット;thinkdraw;
StartupNotify=true
StartupWMClass=buresuto
DESKTOP
# 以前のメニューとアイコンを消し、旧コマンドからも起動できるようにする。
for old in bresuto BRESUTO; do
  if [ -L "$HOME/.local/bin/$old" ] && [ "$(readlink "$HOME/.local/bin/$old")" = "$DIR/install/bresuto.sh" ]; then
    ln -sf "$DIR/install/buresuto.sh" "$HOME/.local/bin/$old"
  fi
done
rm -f "$HOME/.local/share/applications/bresuto.desktop"
for s in 16 24 32 48 64 128 256 512; do rm -f "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/bresuto.png"; done
# 前の名前(ThinkDraw)で入れた物を消す
rm -f "$HOME/.local/bin/thinkdraw" "$HOME/.local/share/applications/thinkdraw.desktop" "$HOME/.local/share/icons/hicolor/scalable/apps/thinkdraw.svg"
for s in 16 24 32 48 64 128 256 512; do rm -f "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/thinkdraw.png"; done
# index.theme が無いと失敗して古い一覧が残り、アイコンが変わらないので -f --ignore-theme-index
gtk-update-icon-cache -q -f --ignore-theme-index "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
kbuildsycoca6 >/dev/null 2>&1 || kbuildsycoca5 >/dev/null 2>&1 || true
echo "入れました: $HOME/.local/bin/buresuto・BURESUTO と buresuto.desktop"
