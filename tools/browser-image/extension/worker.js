// Never read image URLs, cookies, page network requests or private ChatGPT APIs.
// Only use a visible ordinary download control in a precisely identified open conversation.
const HOST = "jp.buresuto.browser_image";
const native = (m) => chrome.runtime.sendNativeMessage(HOST,m);
const origins = new Set(["https://chatgpt.com","https://chat.openai.com"]);
const conversationPath = (s) => {
  try { const u = new URL(s); return origins.has(u.origin) && /^\/c\/[a-zA-Z0-9-]+\/?$/.test(u.pathname) ? u.origin+u.pathname.replace(/\/$/,"") : null; }
  catch { return null; }
};
const notify = async (msg, badge="", stage="unknown") => {
  await chrome.action.setBadgeText({text:badge});
  await chrome.action.setTitle({title:"BURESUTO: "+msg});
  // Report only fixed diagnostic codes, never tab URLs, filenames or conversation text.
  try { await native({op:"status",stage}); } catch {}
};
function downloadVisibleImage(job) {
  const visible = e => !!e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).display !== "none";
  const labels = new Set(["download image","download","画像をダウンロード","画像のダウンロード","ダウンロード","save image","画像を保存"]);
  const messages = [...document.querySelectorAll('[data-message-author-role="assistant"]')];
  const groups = messages.map(m => {
    const imgs = [...m.querySelectorAll("img")].filter(i=>visible(i)&&i.naturalWidth>=256&&i.naturalHeight>=256);
    const buttons = [...m.querySelectorAll("button, a[download]")].filter(b=>{
      const label=(b.getAttribute("aria-label")||b.getAttribute("title")||b.textContent||"").trim().toLowerCase();
      return visible(b)&&!b.disabled&&b.getAttribute("aria-disabled")!=="true"&&labels.has(label);
    });
    return {imgs,buttons};
  }).filter(g=>g.imgs.length>0);
  if(groups.length!==job.imageCount) return {ok:false,reason:"表示中の画像数が指定と異なる",stage:"image_count_mismatch"};
  const g=groups[job.imageIndex];
  if(!g||g.imgs.length!==1||g.buttons.length!==1) return {ok:false,reason:"対象画像の通常ダウンロードボタンを一意に確認できない",stage:"download_button_missing"};
  // If the site/browser refuses this normal UI action, do not fall back to private URLs.
  g.buttons[0].click();
  return {ok:true};
}
let busy=false;
async function poll(){
  if(busy)return; busy=true;
  try{
    const result=await native({op:"list"});
    if(!result.ok)throw Error(result.error);
    const jobs=result.jobs;
    if(!jobs.length){await notify("待機中","","idle");return;}
    const state=(await chrome.storage.local.get("attempts")).attempts||{};
    const tabs=await chrome.tabs.query({url:["https://chatgpt.com/*","https://chat.openai.com/*"]});
    for(const j of jobs){
      const titleMatches=t=>t.title===j.conversation||t.title===j.conversation+" - ChatGPT"||t.title==="ChatGPT - "+j.conversation;
      const matches=tabs.filter(t=>conversationPath(t.url)&&(j.sourceUrl?conversationPath(t.url)===conversationPath(j.sourceUrl):titleMatches(t)));
      const attempt=state[j.id];
      // Completed ordinary downloads only; verify actual local content in the native host.
      if(attempt){
        const recent=await chrome.downloads.search({state:"complete",startedAfter:new Date(attempt.at-1000).toISOString(),limit:30});
        for(const d of recent){
          if(d.incognito||conversationPath(d.referrer)!==attempt.source||d.fileSize!==j.bytes||!d.exists)continue;
          const r=await native({op:"import",id:j.id,filename:d.filename});
          if(r.ok){delete state[j.id];await chrome.storage.local.set({attempts:state});await notify("原本保存完了","OK","completed");return;}
        }
        await notify("通常の保存結果を確認中（拒否・不一致時は再試行しない）","!","download_unverified");
        continue;
      }
      if(matches.length!==1){await notify("指定した会話が開かれていないか曖昧です","!","conversation_not_unique");continue;}
      const t=matches[0];
      // Record the attempt before clicking, so service-worker restarts never repeat a download.
      state[j.id]={at:Date.now(),source:conversationPath(t.url)};
      await chrome.storage.local.set({attempts:state});
      const [r]=await chrome.scripting.executeScript({target:{tabId:t.id},func:downloadVisibleImage,args:[j]});
      if(!r?.result?.ok){
        delete state[j.id];await chrome.storage.local.set({attempts:state});
        await notify(r?.result?.reason||"対象を確認できない","!",r?.result?.stage||"target_missing");continue;
      }
      await notify("通常の保存を開始しました","…","download_requested");return;
    }
  }catch(e){await notify(String(e.message||e),"!","extension_error");}finally{busy=false;}
}
chrome.runtime.onInstalled.addListener(()=>{chrome.alarms.create("buresuto",{periodInMinutes:0.5});void poll();});
chrome.runtime.onStartup.addListener(()=>{chrome.alarms.create("buresuto",{periodInMinutes:0.5});void poll();});
chrome.alarms.onAlarm.addListener(a=>{if(a.name==="buresuto")void poll();});
chrome.downloads.onChanged.addListener(d=>{if(d.state?.current==="complete")void poll();});
