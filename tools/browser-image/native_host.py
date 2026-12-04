#!/usr/bin/env python3
"""Local-only, hash-checked import of explicitly requested ordinary browser downloads."""
import base64, hashlib, json, os, pathlib, re, stat, struct, sys, urllib.request, urllib.parse
import fcntl
from datetime import datetime, timezone
import time

HOME=pathlib.Path.home()
BASE=HOME/".config/buresuto-browser"
CONFIG=BASE/"config.json"
APP_CONFIG=HOME/".config/buresuto/config.json"
MAX=15*1024*1024
PREFIX="BURESUTO_BROWSER_PENDING"
def extension_origin():
    manifest=json.loads((pathlib.Path(__file__).resolve().parent/"extension/manifest.json").read_text())
    digest=hashlib.sha256(base64.b64decode(manifest["key"],validate=True)).hexdigest()[:32]
    return "chrome-extension://"+"".join(chr(97+int(c,16)) for c in digest)+"/"
ID=re.compile(r"^[a-zA-Z0-9_-]{1,80}$")
SHA=re.compile(r"^[a-f0-9]{64}$")
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
OPENER=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
def read_json(p): return json.loads(p.read_text(encoding="utf-8"))
def cfg():
    c=read_json(CONFIG); a=read_json(APP_CONFIG)
    if not ID.fullmatch(c["queue"]) or not a.get("aiToken"): raise ValueError("ローカルAI接続が未設定")
    if str(pathlib.Path(a["lastFolder"]).resolve())!=c["vault"]: raise ValueError("保管フォルダが変更されています")
    return c,a
def http(a,path,body,content_type):
    req=urllib.request.Request("http://127.0.0.1:47731"+path,data=body,headers={"Content-Type":content_type,"Authorization":"Bearer "+a["aiToken"]})
    with OPENER.open(req,timeout=90) as r: return json.loads(r.read())
def call(a,name,args):
    res=http(a,"/mcp",json.dumps({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}).encode(),"application/json")
    r=res.get("result",{})
    if r.get("isError") or not r.get("content"): raise ValueError("BURESUTOの操作に失敗")
    return json.loads(r["content"][0]["text"])
STAGES={
    "host_connected":"ローカルホスト接続成功",
    "idle":"保存指示なし",
    "conversation_not_unique":"対象の会話を一意に特定できない",
    "image_count_mismatch":"表示中の画像数が指定と異なる",
    "download_button_missing":"通常の保存ボタンを一意に特定できない",
    "target_missing":"対象を確認できない",
    "download_requested":"通常のダウンロードを依頼済み",
    "download_unverified":"通常のダウンロード結果を検証できない",
    "completed":"原本の保存完了",
    "extension_error":"拡張機能でエラー",
}
def report(c,a,stage,board=None):
    if stage not in STAGES: raise ValueError("不正な診断状態")
    if board is None: board=call(a,"read_board",{"board_id":c["queue"],"include_bodies":True})
    matches=[i for i in board.get("items",[]) if i.get("type")=="note" and i.get("title")=="BURESUTO_BROWSER_STATUS"]
    if len(matches)!=1: return
    item=matches[0]
    try: previous=json.loads(item.get("body","{}"))
    except (TypeError,ValueError): previous={}
    now=int(time.time())
    if previous.get("stage")==stage and now-previous.get("timestamp",0)<300: return
    if stage=="host_connected" and previous.get("stage") in STAGES and now-previous.get("timestamp",0)<300: return
    body={"stage":stage,"description":STAGES[stage],"at":datetime.now(timezone.utc).isoformat(),"timestamp":now}
    call(a,"update_items",{"updates":[{"id":item["id"],"body":json.dumps(body,ensure_ascii=False)}]})
def jobs(c,a,board=None):
    b=board if board is not None else call(a,"read_board",{"board_id":c["queue"],"include_bodies":True})
    out=[]
    for item in b.get("items",[]):
        if item.get("type")!="note" or item.get("title")!=PREFIX: continue
        try:
            j=json.loads(item["body"])
            if not ID.fullmatch(j["boardId"]) or not SHA.fullmatch(j["sha256"]): continue
            if not isinstance(j["bytes"],int) or not 0<j["bytes"]<=MAX: continue
            if not isinstance(j["title"],str) or not 0<len(j["title"])<=120: continue
            if not isinstance(j["conversation"],str) or not 0<len(j["conversation"])<=200: continue
            if not isinstance(j["imageIndex"],int) or not isinstance(j["imageCount"],int) or not 0<=j["imageIndex"]<j["imageCount"]<=100: continue
            if not ID.fullmatch(item["id"]): continue
            source=j.get("sourceUrl","")
            if source and not re.fullmatch(r"https://(?:chatgpt\.com|chat\.openai\.com)/c/[A-Za-z0-9-]+/?",source): continue
            out.append({**{k:j[k] for k in ("boardId","sha256","bytes","title","conversation","imageIndex","imageCount")},"sourceUrl":source,"id":item["id"]})
        except (KeyError,ValueError,TypeError): continue
    return out[:32]
def verified(path,root,expected_bytes,expected_sha):
    p=pathlib.Path(path)
    # Never permit paths outside the explicitly configured download/vault directory.
    if not p.is_absolute() or p.parent.resolve()!=root.resolve() or p.is_symlink(): raise ValueError("保存先が許可されたフォルダ外")
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,"rb") as f:
        s=os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_size!=expected_bytes or s.st_size>MAX: raise ValueError("原本サイズ不一致")
        data=f.read(MAX+1)
    if len(data)!=expected_bytes or hashlib.sha256(data).hexdigest()!=expected_sha: raise ValueError("原本SHA-256不一致")
    if data.startswith(b"\x89PNG\r\n\x1a\n"): return data,"png"
    if data.startswith(b"\xff\xd8\xff"): return data,"jpg"
    raise ValueError("PNG/JPEG原本ではない")
def mark(a,j):
    call(a,"update_items",{"updates":[{"id":j["id"],"title":"BURESUTO_BROWSER_DONE","body":json.dumps(j,ensure_ascii=False)}]})
def execute(m):
    c,a=cfg()
    if m.get("op")=="status":
        report(c,a,m.get("stage"))
        return {"ok":True}
    if m.get("op")=="list":
        b=call(a,"read_board",{"board_id":c["queue"],"include_bodies":True})
        report(c,a,"host_connected",b)
        return {"ok":True,"jobs":jobs(c,a,b)}
    if m.get("op")!="import": raise ValueError("操作が許可されていない")
    with (BASE/"import.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        matches=[j for j in jobs(c,a) if j["id"]==m.get("id")]
        if len(matches)!=1: raise ValueError("保存指示が見つからない")
        j=matches[0]
        data,ext=verified(m["filename"],pathlib.Path(c["downloads"]),j["bytes"],j["sha256"])
        vault=pathlib.Path(c["vault"])
        board=call(a,"read_board",{"board_id":j["boardId"]})
        # Retry safe: previous successful import can be recognized by its exact digest.
        for item in board.get("items",[]):
            asset=item.get("file","")
            if item.get("title")==j["title"] and asset.startswith("assets/") and pathlib.Path(asset).name.endswith("browser-"+j["sha256"]+"."+ext):
                verified(str(vault/asset),vault/"assets",j["bytes"],j["sha256"])
                mark(a,j); return {"ok":True,"id":item["id"],"sha256":j["sha256"]}
        upload=http(a,"/upload?"+urllib.parse.urlencode({"name":"browser-"+j["sha256"]+"."+ext}),data,"image/"+("jpeg" if ext=="jpg" else "png"))
        rel=upload["asset"]
        if not re.fullmatch(r"assets/[^/]+",rel): raise ValueError("不正な添付パス")
        verified(str(vault/rel),vault/"assets",j["bytes"],j["sha256"])
        # Check vault has not changed while the import was in flight.
        cfg()
        r=call(a,"add_items",{"board_id":j["boardId"],"items":[{"title":j["title"],"image_asset":rel}]})
        mark(a,j)
        return {"ok":True,"added":r.get("added",[]),"sha256":j["sha256"],"bytes":j["bytes"]}
def main():
    if len(sys.argv)<2 or sys.argv[1]!=extension_origin(): return
    while True:
        h=sys.stdin.buffer.read(4)
        if len(h)!=4: return
        n=struct.unpack("=I",h)[0]
        if n>65536: return
        body=sys.stdin.buffer.read(n)
        if len(body)!=n: return
        try: r=execute(json.loads(body))
        except Exception as e: r={"ok":False,"error":str(e) if isinstance(e,ValueError) else "ローカル取り込みに失敗"}
        out=json.dumps(r,ensure_ascii=False).encode()
        sys.stdout.buffer.write(struct.pack("=I",len(out))+out);sys.stdout.buffer.flush()
def diagnose():
    try:
        c,a=cfg()
        b=call(a,"read_board",{"board_id":c["queue"],"include_bodies":True})
        print("OK: ローカルホスト → BURESUTO")
        print("保存待ち:",len(jobs(c,a,b)))
        print("拡張ID:",extension_origin().split("/")[2])
        print("この診断はブラウザ接続そのものは確認しません。")
    except Exception as e:
        print("NG: ローカルホスト → BURESUTO:",str(e) if isinstance(e,ValueError) else type(e).__name__)
        sys.exit(1)
if __name__=="__main__":
    if sys.argv[1:]==["--diagnose"]: diagnose()
    else: main()
