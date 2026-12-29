// Isolated regression: real Worker request/save functions and SQLite, never production.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../src/index.js'),'utf8');
const apiSource=source.slice(source.indexOf('const MAX_SNAPSHOT_BYTES'),source.indexOf('async function uploadAsset('));
const queueSource=source.slice(source.indexOf('async function enqueuePageRequest('),source.indexOf('// Immutable original printed-programme reference JPEGs.'));
const api=new Function('editorialLexicon',apiSource+queueSource+';return {readIssue,saveIssue,requireIssue,enqueuePageRequest,listPageRequests,applyPageRequest,pendingPageRequests}')(new Set());
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE programme_issues(id TEXT PRIMARY KEY,title TEXT,status TEXT,current_version INT,created_at TEXT,updated_at TEXT);CREATE TABLE issue_revisions(id TEXT PRIMARY KEY,issue_id TEXT,version INT,snapshot_json TEXT,summary TEXT,actor TEXT,created_at TEXT,UNIQUE(issue_id,version));CREATE TABLE activity_events(id TEXT PRIMARY KEY,issue_id TEXT,revision_id TEXT,actor TEXT,action TEXT,target_page_id TEXT,target_layer_id TEXT,before_json TEXT,after_json TEXT,detail_json TEXT,created_at TEXT)`);
const wrap=(sql,args=[])=>({bind:(...params)=>wrap(sql,params),first:async()=>db.prepare(sql).get(...args)||null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}}),_run:()=>db.prepare(sql).run(...args)});
const env={DB:{prepare:wrap,batch:async seq=>{db.exec('BEGIN');try{const r=seq.map(x=>x._run());db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}}};
const owner='owner@example.invalid',id='work_00000000000000000000000000000001',cover='issue-20261114-p01',p35='qa-sponsor-page';
const layer=(id,name,text,y)=>({id,name,type:'text',text,x:10,y,w:575,h:25,font:12,align:'left',color:'#ffda00',fill:'#000',fontFamily:'Antonio',weight:700,z:10});
const document={migrationState:'CLOUD_EDIT_TRIAL',pages:[{id:cover,name:'Cover – QA only',include:true,mode:'editable',layers:[{id:'qa-bg',name:'Background',type:'shape',x:0,y:0,w:595,h:842,fill:'#252525',z:0},{id:'qa-photo',name:'Fixture photo placeholder',type:'shape',x:25,y:100,w:545,h:540,fill:'#4e4e4e',z:1},{id:'paste-1794912511559-ml76c-0',...layer('paste-1794912511559-ml76c-0','Fixture','TIVERTON TOWN V WILLAND ROVERS',745)},{...layer('qa-competition','Competition','SOUTHERN LEAGUE DIVISION ONE SOUTH',770)},{...layer('custom-1794912718026','Date KO Time','Sat 26 Dec | 12PM KO | Slee Blackwell Solicitors Stadium',795)},{...layer('custom-1794912287252','Issue number','26/27 · No. 17',40)},{...layer('custom-1794909005287','Cover player','JACOB WELLINGTON',65)}]},...Array.from({length:33},(_,i)=>({id:'qa-page-'+(i+2),name:'QA page '+(i+2),include:true,mode:'editable',layers:[]})),{id:p35,name:'Your Tivvy · sponsor QA',include:true,mode:'editable',layers:[layer('qa-sponsor','Sponsor','ROSS & JAX SWEENEY, AND SCOUSE JOHN',200)]}]};
const start='2026-12-29T13:40:00Z';
db.prepare('INSERT INTO programme_issues VALUES(?,?,?,?,?,?)').run(id,'QA ONLY · throwaway Issue 18','draft',24,start,start);
db.prepare('INSERT INTO issue_revisions VALUES(?,?,?,?,?,?,?)').run('qa-rev-24',id,24,JSON.stringify(document),'QA fixture',owner,start);

(async()=>{
const req=(request_id,version,page_id,text="Can you centre the three lines of text at the bottom")=>new Request("http://qa.invalid",{method:"POST",body:JSON.stringify({request_id,version,page_id,text})});
 const ids=Array.from({length:4},()=>crypto.randomUUID());
 let r=await api.enqueuePageRequest(env,owner,id,req(ids[0],24,cover));assert.equal(r.status,201);assert.equal((await r.json()).status,"queued");
 r=await api.enqueuePageRequest(env,owner,id,req(ids[0],24,cover));assert.equal(r.status,200);assert.equal((await r.json()).duplicate,true);
 const pending=await (await api.pendingPageRequests(env,owner)).json();assert.equal(pending.requests.length,1);assert.equal(pending.requests[0].page_id,cover);assert.equal((await (await api.pendingPageRequests(env,"other@example.invalid")).json()).requests.length,0);
 const afterQueue=await (await api.readIssue(env,id)).json();assert.deepEqual(afterQueue.document,document);assert.equal(afterQueue.version,24);
 // The operator's active page has moved to 35. The callback only sees the immutable request target.
 let activePage=p35;assert.equal(afterQueue.document.pages[34].id,activePage);
 assert.equal((await api.applyPageRequest(env,'other@example.invalid',id,ids[0])).status,404);
 const receipt=await (await api.applyPageRequest(env,owner,id,ids[0])).json();assert.equal(receipt.page_id,cover);assert.equal(receipt.version,25);assert.equal(receipt.changes,3);
 assert.equal(activePage,p35);
 let stored=await (await api.readIssue(env,id)).json();const expected=structuredClone(document);
 for(const l of expected.pages[0].layers)if(receipt.layer_ids.includes(l.id))l.align="center";
 assert.deepEqual(stored.document,expected);assert.deepEqual(stored.document.pages[34],document.pages[34]);
 r=await api.applyPageRequest(env,owner,id,ids[0]);let replay=await r.json();assert.equal(replay.revision_id,receipt.revision_id);assert.equal(replay.version,25);assert.equal(replay.duplicate,true);
 assert.equal(db.prepare("SELECT count(*) n FROM issue_revisions").get().n,2);
 const entries=await (await api.listPageRequests(env,id,owner)).json();assert.equal(entries.requests[0].status,"applied");assert.equal((await (await api.listPageRequests(env,id,'other@example.invalid')).json()).requests.length,0);
 // No-op is a receipt, not a phantom document revision.
 await api.enqueuePageRequest(env,owner,id,req(ids[1],25,cover));
 const noop=await (await api.applyPageRequest(env,owner,id,ids[1])).json();assert.equal(noop.changes,0);assert.equal(noop.version,25);assert.equal(db.prepare("SELECT count(*) n FROM issue_revisions").get().n,2);
 await api.enqueuePageRequest(env,owner,id,req(ids[2],25,cover));
 const edited=structuredClone(stored.document);edited.pages[0].layers.find(x=>x.name==="Date KO Time").text="Sat 9 Jan | 3PM KO | Slee Blackwell Solicitors Stadium";
 const saved=await api.saveIssue(env,owner,id,new Request("http://qa.invalid",{method:"PUT",body:JSON.stringify({expected_version:25,document:edited,summary:"manual footer edit"})}));assert.equal(saved.status,200);
 assert.equal((await api.applyPageRequest(env,owner,id,ids[2])).status,409);
 const afterConflict=await (await api.readIssue(env,id)).json();assert.deepEqual(afterConflict.document,edited);assert.equal(afterConflict.version,26);
 await api.enqueuePageRequest(env,owner,id,req(ids[3],26,p35));assert.equal((await api.applyPageRequest(env,owner,id,ids[3])).status,409);
 const last=await (await api.listPageRequests(env,id,owner)).json();assert.ok(last.requests.find(x=>x.id===ids[2]).status==="review");
 assert.equal(db.prepare("SELECT count(*) n FROM issue_revisions").get().n,3);
 const remaining=await (await api.pendingPageRequests(env,owner)).json();assert.equal(remaining.requests.length,1);assert.equal(remaining.requests[0].id,ids[3]);

console.log('PASS: actual SQLite queue, atomic receipt, scope, stale revision and retry');
})().catch(e=>{console.error(e);process.exitCode=1});
