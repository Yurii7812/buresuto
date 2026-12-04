const test=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const fs=require("node:fs");
const path=require("node:path");
function load(){
  const event={addListener(){}};
  const ctx={URL,chrome:{runtime:{onInstalled:event,onStartup:event},alarms:{onAlarm:event},downloads:{onChanged:event}}};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,"extension/worker.js"),"utf8"),ctx);
  return ctx;
}
test("only the active non-private ChatGPT tab",()=>{
  const c=load();
  const tab={active:true,url:"https://chatgpt.com/c/123-abc",incognito:false,title:"unrelated title"};
  assert.equal(c.activeChatTab([tab]),tab);
  assert.equal(c.activeChatTab([{...tab,incognito:true}]),null);
  assert.equal(c.activeChatTab([{...tab,active:false}]),null);
  assert.equal(c.activeChatTab([{...tab,url:"https://example.com/c/123"}]),null);
  assert.equal(c.activeChatTab([]),null);
});
test("ordinary download button, index or most recent; ignore total and title",()=>{
  const c=load();
  const clicked=[];
  const groups=[0,1,2].map(i=>{
    const img={naturalWidth:512,naturalHeight:512,getClientRects:()=>[1]};
    const button={getClientRects:()=>[1],getAttribute:k=>k==="aria-label"?"Download image":null,click:()=>clicked.push(i)};
    return {closest:()=>null,querySelectorAll:s=>s==="img"?[img]:[button]};
  });
  c.document={querySelectorAll:()=>groups};
  c.getComputedStyle=()=>({visibility:"visible",display:"block"});
  assert.equal(c.downloadVisibleImage({imageIndex:1,imageCount:999,conversation:"wrong"}).ok,true);
  assert.equal(c.downloadVisibleImage({}).ok,true);
  assert.equal(c.downloadVisibleImage({imageIndex:9}).ok,false);
  assert.deepEqual(clicked,[1,2]);
});
