// DOM regression with synthetic editor handshake and real isolated queue SQL. Not visual or authenticated-cloud QA.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../src/index.js'),'utf8');
const catalogue=JSON.parse(fs.readFileSync(path.join(__dirname,'../../data/flickr-gallery.json'),'utf8'));
const apiSource=source.slice(source.indexOf('const MAX_SNAPSHOT_BYTES'),source.indexOf('async function uploadAsset('));
const queueSource=source.slice(source.indexOf('async function enqueuePageRequest('),source.indexOf('// Immutable original printed-programme reference JPEGs.'));
const vivSource=source.slice(source.indexOf('const VIV_OWNER='),source.indexOf('async function vivFlickrOriginal('));
const portalStart=source.indexOf('function fullDesignerTrialPortal()'),portalEnd=source.indexOf('\nfunction referenceMigrationPortal()',portalStart);
const portal=source.slice(portalStart,portalEnd);
const qaFetch=async()=>({ok:true,headers:{get:()=>null},text:async()=>JSON.stringify(catalogue)});
const api=new Function('vivCatalogueSnapshot','fetch','editorialLexicon',apiSource+queueSource+vivSource+portal+';return {readIssue,saveIssue,requireIssue,enqueuePageRequest,listPageRequests,applyPageRequest,vivFlickrDiscovery,fullDesignerTrialPortal,json,failure}')(catalogue,qaFetch,new Set());
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE programme_issues(id TEXT PRIMARY KEY,title TEXT,status TEXT,current_version INT,created_at TEXT,updated_at TEXT);CREATE TABLE issue_revisions(id TEXT PRIMARY KEY,issue_id TEXT,version INT,snapshot_json TEXT,summary TEXT,actor TEXT,created_at TEXT,UNIQUE(issue_id,version));CREATE TABLE activity_events(id TEXT PRIMARY KEY,issue_id TEXT,revision_id TEXT,actor TEXT,action TEXT,target_page_id TEXT,target_layer_id TEXT,before_json TEXT,after_json TEXT,detail_json TEXT,created_at TEXT)`);
const wrap=(sql,args=[])=>({bind:(...params)=>wrap(sql,params),first:async()=>db.prepare(sql).get(...args)||null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}}),_run:()=>db.prepare(sql).run(...args)});
const env={DB:{prepare:wrap,batch:async seq=>{db.exec('BEGIN');try{const r=seq.map(x=>x._run());db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}}};
const owner='owner@example.invalid',id='work_00000000000000000000000000000001',cover='issue-20261114-p01',p35='qa-sponsor-page';
const layer=(id,name,text,y)=>({id,name,type:'text',text,x:10,y,w:575,h:25,font:12,align:'left',color:'#ffda00',fill:'#000',fontFamily:'Antonio',weight:700,z:10});
const document={migrationState:'CLOUD_EDIT_TRIAL',pages:[{id:cover,name:'Cover – QA only',include:true,mode:'editable',layers:[{id:'qa-bg',name:'Background',type:'shape',x:0,y:0,w:595,h:842,fill:'#252525',z:0},{id:'qa-photo',name:'Fixture photo placeholder',type:'shape',x:25,y:100,w:545,h:540,fill:'#4e4e4e',z:1},{id:'custom-1794908008608',name:'Opponent Logo',type:'image',x:25,y:25,w:50,h:50,fit:'contain',src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a76UAAAAASUVORK5CYII=',z:5},{id:'paste-1794912511559-ml76c-0',...layer('paste-1794912511559-ml76c-0','Fixture','TIVERTON TOWN V WILLAND ROVERS',745)},{...layer('qa-competition','Competition','SOUTHERN LEAGUE DIVISION ONE SOUTH',770)},{...layer('custom-1794912718026','Date KO Time','Sat 26 Dec | 12PM KO | Slee Blackwell Solicitors Stadium',795)},{...layer('custom-1794912287252','Issue number','26/27 · No. 17',40)},{...layer('custom-1794909005287','Cover player','JACOB WELLINGTON',65)}]},...Array.from({length:33},(_,i)=>({id:'qa-page-'+(i+2),name:'QA page '+(i+2),include:true,mode:'editable',layers:[]})),{id:p35,name:'Your Tivvy · sponsor QA',include:true,mode:'editable',layers:[layer('qa-sponsor','Sponsor','ROSS & JAX SWEENEY, AND SCOUSE JOHN',200)]}]};
const start='2026-12-29T13:40:00Z';
db.prepare('INSERT INTO programme_issues VALUES(?,?,?,?,?,?)').run(id,'QA ONLY · throwaway Issue 18','draft',24,start,start);
db.prepare('INSERT INTO issue_revisions VALUES(?,?,?,?,?,?,?)').run('qa-rev-24',id,24,JSON.stringify(document),'QA fixture',owner,start);
const native='<!doctype html><title>QA synthetic iframe</title>';
const {JSDOM,VirtualConsole}=require("jsdom");
const vc=new VirtualConsole();let unexpected=[];vc.on("jsdomError",e=>unexpected.push(e.message));
const origin="http://qa.invalid",route="/api/issues/"+id;
const dispatch=async(input,opts={})=>{
 const u=new URL(input,origin),request=new Request(u,{method:opts.method||"GET",body:opts.body}),body=opts.body;
 let r;
 if(u.pathname==='/full-designer')r=api.fullDesignerTrialPortal();
 else if(u.pathname==='/full-editor-frame')r=new Response(native,{headers:{'Content-Type':'text/html; charset=utf-8'}});
 else if(u.pathname==='/api/me')r=api.json({ok:true,role:'admin',email:owner});
 else if(u.pathname==='/api/issues')r=api.json({ok:true,issues:[{id,title:'QA ONLY · throwaway Issue 18',current_version:(await api.requireIssue(env,id)).current_version}]});
 else if(u.pathname==='/api/editorial/lexicon')r=api.json({ok:true,words:[],rules:[]});
 else if(u.pathname===route+'/reference-pages')r=api.json({ok:true,pages:[]});
 else if(u.pathname===route+'/revision-state'){const issue=await api.requireIssue(env,id);const v=issue.current_version;const verify=u.searchParams.get('verify_version');const stored=db.prepare('SELECT snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?').get(id,v);r=api.json({ok:true,issue,version:v,...(verify===String(v)?{sha256:require('node:crypto').createHash('sha256').update(stored.snapshot_json).digest('hex')}:{})});}
 else if(u.pathname===route+'/page-requests')r=request.method==='POST'?await api.enqueuePageRequest(env,owner,id,request):await api.listPageRequests(env,id,owner);
 else if(u.pathname.startsWith(route+'/page-requests/')&&u.pathname.endsWith('/apply'))r=await api.applyPageRequest(env,owner,id,u.pathname.split('/').at(-2));
 else if(u.pathname===route)r=request.method==='PUT'?await api.saveIssue(env,owner,id,request):await api.readIssue(env,id);
 else if(u.pathname==='/api/sources/viv')r=await api.vivFlickrDiscovery(u);
 else if(u.pathname==='/api/library/assets')r=api.json({ok:true,items:[{id:'00000000-0000-0000-0000-000000000099',status:'active',title:'Shaftesbury crest',sha256:'a'.repeat(64),mime_type:'image/png',byte_size:100}]});
 else if(u.pathname==='/api/sources/programme-fixture')r=api.json({ok:true,queriedDate:'2027-01-09',data:{matchday:{date:'2027-01-09',status:'ok',source:'Southern League public match API',checkedAt:new Date().toISOString(),featured:{id:'qa-fixture',home:'Tiverton Town',away:'Shaftesbury',competition:'onesouth',status:'NotKickedOff',kickoff:'15:00'},matches:[]}}});
 else r=api.failure('QA fixture route not present',404);

 return r;
};
(async()=>{
 const html=await api.fullDesignerTrialPortal().text();
 const dom=new JSDOM(html,{url:origin+"/full-designer?issue="+id,runScripts:"dangerously",pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
  w.fetch=dispatch;w.structuredClone=structuredClone;Object.defineProperty(w.crypto,"subtle",{value:crypto.subtle});w.crypto.randomUUID=()=>crypto.randomUUID();w.confirm=()=>true;w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true};w.HTMLDialogElement.prototype.close=function(){this.open=false};
  w.TextEncoder=TextEncoder;w.TextDecoder=TextDecoder;
 }});
 const w=dom.window,d=w.document,$=id=>d.getElementById(id);const wait=async(fn,n="condition")=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,20))}throw Error("Timed out "+n+"; "+$("state").textContent+"; "+unexpected.slice(-4).join("; "))};
 function frameLoaded(pageId){const f=$("frame").contentWindow;for(const type of ["tivvy-v3-ready","tivvy-cloud-loaded"])w.dispatchEvent(new w.MessageEvent("message",{origin,source:f,data:{type,cloudIssue:id,pageId}}))}
 try{
 await wait(()=>$("frame").src.includes("page="+cover),"issue loaded");
 frameLoaded(cover);
 await wait(()=>$("state").textContent.includes("Original full V3 editor loaded"),"editor handshake");
 $("assistantOpen").click();$("assistantInput").value="Can you centre the three lines of text at the bottom";$("assistantQueue").click();
 await wait(()=>$("assistantQueueLog").textContent.includes("Ready for review"),"request queued");
 assert.equal(db.prepare("SELECT count(*) n FROM activity_events WHERE action='page.request'").get().n,1);
 const queued=JSON.parse(db.prepare("SELECT detail_json FROM activity_events WHERE action='page.request'").get().detail_json);assert.equal(queued.page_name,"Cover – QA only");
 const sponsor=d.querySelector("button[data-page='"+p35+"']");sponsor.click();
 await wait(()=>$("frame").src.includes("page="+p35),"page 35 selected");frameLoaded(p35);
 await wait(()=>$("state").textContent.includes("Original full V3 editor loaded"),"page35 loaded");
 $("assistantQueueRefresh").click();await wait(()=>$("assistantQueueLog").textContent.includes("APPLY COVER FOOTER"),"queued cover visible on p35");
 const apply=Array.from($("assistantQueueLog").querySelectorAll("button")).find(b=>b.textContent.includes("APPLY COVER FOOTER"));apply.click();
 await wait(()=>$("assistantLog").textContent.includes("Applied · Cover"),"applied receipt");
 assert.equal($("pages").value,p35);
 const latest=await(await api.readIssue(env,id)).json();assert.equal(latest.version,25);assert.deepEqual(latest.document.pages[34],document.pages[34]);assert.equal(latest.document.pages[0].layers.filter(l=>l.align==="center").length,3);
 console.log("PASS: actual generated Ask Tivvy panel queued on Cover, navigated to p35, applied scoped request, displayed v25 receipt and retained p35. DOM emulation with synthetic native iframe handshake (not visual browser QA).");
 // Test actual generated photo controls and the real catalogue.
 d.querySelector("button[data-page='"+cover+"']").click();await wait(()=>$("frame").src.includes("page="+cover),"cover again");frameLoaded(cover);
 $("assistantClose").click();$("productionOpen").click();$("productionDate").value="2027-01-09";$("productionDate").dispatchEvent(new w.Event("change"));$("coverIssue").value="18";$("coverIssue").dispatchEvent(new w.Event("input"));$("coverPreview").click();
 await wait(()=>$("coverDiff").textContent.includes("Sat 9 Jan | 3PM KO | Slee Blackwell Solicitors Stadium"),"compact cover preview");
 assert.equal($("coverApply").disabled,false);assert.equal((await api.requireIssue(env,id)).current_version,25);
 $("productionClose").click();
 console.log("PASS: compact date and issue preview in generated production panel; no revision written.");
 w.dispatchEvent(new w.MessageEvent("message",{origin,source:$("frame").contentWindow,data:{type:"tivvy-cloud-artwork-picker",cloudIssue:id,pageId:cover}}));
 await wait(()=>$("artworkDialog").open,"art dialog opened");$("artViv").click();
 await wait(()=>$("artworkResults").children.length===100,"first catalogue page");$("artVivNext").click();await wait(()=>$("artVivRange").textContent.startsWith("101"),"next page");
 $("artQuery").value="Slimbridge 2026-12-12";$("artQuery").dispatchEvent(new w.Event("input"));$("artFind").click();
 await wait(()=>$("artworkResults").children.length===70,"70 matching Slimbridge photos");
 const wanted=Array.from($("artworkResults").children).find(b=>b.textContent.includes("2026-12-12 010"));assert.ok(wanted);wanted.click();
 assert.equal($("artVivSource").getAttribute("href"),"https://www.flickr.com/photos/90186291@N04/55704769282/");
 assert.equal($("artInsert").disabled,true);$("artVivRights").checked=true;$("artVivRights").dispatchEvent(new w.Event("change"));assert.equal($("artInsert").disabled,false);
 console.log("PASS: actual generated picker controls navigated pages, returned 70 Slimbridge photos, selected exact 010, permission gate enabled original insertion. No original fetch attempted.");
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
