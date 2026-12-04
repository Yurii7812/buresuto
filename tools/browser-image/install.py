#!/usr/bin/env python3
"""One-time local installation. Chrome extension is loaded by the user once."""
import argparse, json, os, pathlib, re, shutil, subprocess
p=argparse.ArgumentParser()
p.add_argument("--queue",required=True)
p.add_argument("--downloads")
args=p.parse_args()
if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}",args.queue): p.error("invalid queue id")
home=pathlib.Path.home()
source=pathlib.Path(__file__).resolve().parent
dest=home/".local/share/buresuto-browser"
conf=home/".config/buresuto-browser"
a=json.loads((home/".config/buresuto/config.json").read_text())
if not a.get("aiToken") or not a.get("lastFolder"): p.error("BURESUTOのAI接続と保管フォルダを設定してください")
if args.downloads: downloads=pathlib.Path(args.downloads)
else:
    try: downloads=pathlib.Path(subprocess.check_output(["xdg-user-dir","DOWNLOAD"],text=True).strip())
    except (OSError,subprocess.CalledProcessError): downloads=home/"Downloads"
if not downloads.is_dir(): p.error("ダウンロードフォルダが存在しません")
dest.mkdir(parents=True,exist_ok=True)
conf.mkdir(parents=True,exist_ok=True,mode=0o700)
shutil.copytree(source/"extension",dest/"extension",dirs_exist_ok=True)
shutil.copy2(source/"native_host.py",dest/"native_host.py")
(dest/"native_host.py").chmod(0o700)
config=conf/"config.json"
config.write_text(json.dumps({"queue":args.queue,"vault":str(pathlib.Path(a["lastFolder"]).resolve()),"downloads":str(downloads.resolve())}))
config.chmod(0o600)
m={"name":"jp.buresuto.browser_image","description":"BURESUTO hash-checked local browser image import","path":str(dest/"native_host.py"),"type":"stdio","allowed_origins":["chrome-extension://okaegfiejoidinnbfgdaggkdagbegpml/"]}
for browser in ("google-chrome","chromium","google-chrome-beta","google-chrome-unstable"):
    d=home/".config"/browser/"NativeMessagingHosts";d.mkdir(parents=True,exist_ok=True)
    (d/"jp.buresuto.browser_image.json").write_text(json.dumps(m))
print("Chrome/Chromiumの chrome://extensions でデベロッパーモードを有効にし、次のフォルダを一度だけ「パッケージ化されていない拡張機能を読み込む」で選択:")
print(dest/"extension")
