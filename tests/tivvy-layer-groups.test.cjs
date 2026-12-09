'use strict';
/* Disposable synthetic browser QA; no live Designer, external requests, or user files. */
const assert=require('node:assert/strict');
const fs=require('node:fs');const http=require('node:http');const path=require('node:path');const vm=require('node:vm');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..');
const editorPath=process.env.TIVVY_EDITOR_TEST_FILE||path.join(repo,'programme-designer-v3-editor.html');
const html=fs.readFileSync(editorPath,'utf8');
for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g))if(m[1].trim())new vm.Script(m[1]);
const issue='work_'+('a'.repeat(32)),pageId='issue-20261114-p06';
const layers=[
 {id:'background',name:'Shirt Background',type:'shape',x:0,y:0,w:595,h:842,z:0,fill:'#efd867',base:true},
 {id:'a',name:'Heading test',type:'text',x:70,y:84,w:120,h:36,z:1,font:20,text:'Heading test',weight:'700',color:'#111111',align:'left'},
 {id:'b',name:'Swoosh test',type:'shape',x:229,y:89,w:102,h:37,z:2,rotate:12,scale:112,fill:'#b44634'},
 {id:'locked',name:'Locked advertisement',type:'shape',x:76,y:152,w:75,h:36,z:3,locked:true,fill:'#dd9900'},
 {id:'hidden',name:'Hidden advertisement',type:'shape',x:178,y:144,w:74,h:36,z:4,hidden:true,fill:'#f0b051'},
 {id:'other',name:'Far logo',type:'shape',x:433,y:322,w:80,h:80,z:5,fill:'#227991'}
].map(l=>({locked:false,hidden:false,scale:100,rotate:0,transparency:0,...l}));
const outer=`<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0}iframe{width:100vw;height:100vh;display:block;border:0}</style>
<iframe id="editor" src="/native.html?cloudTrial=1&cloudIssue=${issue}&page=${pageId}"></iframe>
<script>
window.fixture={documents:{'${pageId}':${JSON.stringify(layers)}},events:[],inject:null};
window.fixture.inject=(pageId,items)=>document.querySelector('#editor').contentWindow.postMessage({type:'tivvy-cloud-load',cloudIssue:'${issue}',pageId,layers:items},location.origin);
window.addEventListener('message',e=>{
 if(e.origin!==location.origin||e.source!==document.querySelector('#editor').contentWindow)return;
 const data=e.data;
 if(!data||typeof data.type!=='string')return;
 window.fixture.events.push(data);
 if(data.type==='tivvy-cloud-layer-snapshot')window.fixture.documents[data.pageId]=JSON.parse(data.snapshot);
 if(data.type==='tivvy-v3-ready')window.fixture.inject(data.pageId,window.fixture.documents[data.pageId]||[window.fixture.documents['${pageId}'][0]]);
});
</script>`;
const files=new Map([
 ['/native.html',html],['/',''+outer],
 ...['tivvy-results-matrix-layer.js','tivvy-v3-league-table-layer.js'].map(p=>['/'+p,fs.readFileSync(path.join(repo,p),'utf8')])
]);
const server=http.createServer((req,res)=>{
 const key=new URL(req.url,'http://localhost').pathname;
 if(!files.has(key)){res.writeHead(404);res.end();return}
 res.writeHead(200,{'content-type':key.endsWith('.js')?'text/javascript':'text/html; charset=utf-8'});
 res.end(files.get(key));
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.TIVVY_CHROMIUM||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const context=await browser.newContext({viewport:{width:1390,height:1130}});
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  const page=await context.newPage();
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  await page.goto(origin,{waitUntil:'domcontentloaded'});
  const frame=page.frameLocator('#editor');
  const art=id=>frame.locator('.artlayer[data-id="'+id+'"]');
  async function loaded(n=1){await page.waitForFunction(n=>window.fixture.events.filter(x=>x.type==='tivvy-cloud-loaded').length>=n,n);}
  const snapshots=()=>page.evaluate(id=>window.fixture.documents[id],pageId);
  const attempts=()=>page.evaluate(()=>window.fixture.events.filter(x=>x.type==='tivvy-cloud-layer-snapshot').length);
  async function saveAfter(action){
   const previous=await attempts();await action();
   await page.waitForFunction(n=>window.fixture.events.filter(x=>x.type==='tivvy-cloud-layer-snapshot').length>n,previous,{timeout:4000});
  }
  const selected=()=>frame.locator('.artlayer.active').evaluateAll(nodes=>nodes.map(n=>n.dataset.id).sort());
  const toData=(array,id)=>array.find(x=>x.id===id);
  const model=async id=>toData(await snapshots(),id);
  async function drag(from,to,modifier){
   if(modifier)await page.keyboard.down(modifier);
   await page.mouse.move(from.x,from.y);await page.mouse.down();
   await page.mouse.move(to.x,to.y,{steps:8});await page.mouse.up();
   if(modifier)await page.keyboard.up(modifier);
  }
  async function dragLayers(){
   const a=await art('a').boundingBox(),b=await art('b').boundingBox();
   await drag({x:Math.max(a.x+a.width,b.x+b.width)+18,y:Math.max(a.y+a.height,b.y+b.height)+60},
    {x:Math.min(a.x,b.x)-16,y:Math.min(a.y,b.y)-13});
  }
  await loaded();
  await frame.locator('#zoomExact').fill('70');await frame.locator('#zoomExact').press('Enter');
  await frame.locator('#marqueeLayers').click();
  await dragLayers();
  assert.deepEqual(await selected(),['a','b'],'fully encloses rotated/scaled targets, excludes covering background and locked/hidden layers');
  assert.equal(await frame.locator('#marqueeLayers').getAttribute('aria-pressed'),'false','box tool returns to move after drag');
  assert.equal(await attempts(),0,'selecting does not save or alter any layer');
  await saveAfter(()=>frame.locator('#groupLayers').click());
  const group=(await model('a')).v3LayerGroup;
  assert.match(group,/^g_[a-f0-9]{32}$/);
  assert.equal((await model('b')).v3LayerGroup,group,'group survives in cloud message snapshot');
  assert.deepEqual((await snapshots()).map(({v3LayerGroup,...rest})=>rest),layers,'grouping does not change geometry, z or artwork');
  await page.reload({waitUntil:'domcontentloaded'});
  await loaded();
  const archive=structuredClone(layers);
  for(const l of archive)if(l.id==='a'||l.id==='b')l.v3LayerGroup=group;
  await page.evaluate(({id,archive})=>window.fixture.inject(id,archive),{id:pageId,archive});
  await loaded(2);
  const a=await art('a').boundingBox(),beforeA=toData(archive,'a'),beforeB=toData(archive,'b');
  await saveAfter(()=>drag({x:a.x+a.width/2,y:a.y+a.height/2},{x:a.x+a.width/2+35,y:a.y+a.height/2+42},'Alt'));
  assert.deepEqual(await selected(),['a','b'],'picking a reloaded member selects the group');
  const afterA=await model('a'),afterB=await model('b');
  assert.equal(afterA.x-beforeA.x,afterB.x-beforeB.x);
  assert.equal(afterA.y-beforeA.y,afterB.y-beforeB.y);
  assert.notEqual(afterA.x,beforeA.x,'both members actually moved');
  assert.deepEqual(await model('background'),toData(archive,'background'));
  assert.deepEqual(await model('locked'),toData(archive,'locked'));
  await saveAfter(async()=>{await frame.locator('#xExact').fill(String(afterA.x+17));await frame.locator('#xExact').press('Tab')});
  assert.equal((await model('a')).x,afterA.x+17);
  assert.equal((await model('b')).x,afterB.x+17,'inspector translation preserves alignment');
  const rowB=frame.locator('#layers .layer').filter({hasText:'Swoosh test'});
  for(const title of ['Toggle visibility','Toggle lock']){
   await saveAfter(()=>rowB.getByTitle(title,{exact:true}).click());
   assert.match(await frame.locator('#groupingStatus').innerText(),/Show and unlock all group members/);
   await frame.locator('#layers button.name').filter({hasText:'Heading test'}).click();
   await page.keyboard.press('ArrowRight');
   assert.equal((await model('a')).x,afterA.x+17,'protected member anchors visible peers');
   assert.equal((await model('b')).x,afterB.x+17,'protected member did not move');
   await saveAfter(()=>rowB.getByTitle(title,{exact:true}).click());
  }
  await saveAfter(()=>frame.locator('#ungroupLayers').click());
  assert.equal((await model('a')).v3LayerGroup,undefined);
  assert.equal((await model('b')).v3LayerGroup,undefined);
  await saveAfter(()=>frame.locator('#undo').click());
  assert.equal((await model('a')).v3LayerGroup,group,'undo restores group');
  await saveAfter(()=>frame.locator('#redo').click());
  assert.equal((await model('a')).v3LayerGroup,undefined,'redo ungroups again');
  await frame.locator('#layers button.name').filter({hasText:'Far logo'}).click();
  const ax=await art('a').boundingBox();
  await page.keyboard.down('Shift');await page.mouse.click(ax.x+ax.width/2,ax.y+ax.height/2);await page.keyboard.up('Shift');
  assert.deepEqual(await selected(),['a','other'],'Shift-click continues to add a layer');
  await art('a').dblclick();
  assert.equal(await art('a').locator('.textbox').getAttribute('contenteditable'),'true','normal text double-click editing survives');
  await frame.locator('#richEdit').click();
  await frame.locator('#layers button.name').filter({hasText:'Far logo'}).click();
  const bx=await art('b').boundingBox();
  await drag({x:bx.x+bx.width+8,y:bx.y+bx.height+8},{x:bx.x-8,y:bx.y-8},'Shift');
  assert.deepEqual(await selected(),['b','other'],'Shift-box adds objects over the unlocked full-page background');
  await saveAfter(()=>frame.locator('#groupLayers').click());
  const originalCopyGroup=(await model('b')).v3LayerGroup;
  assert.ok(originalCopyGroup);
  await frame.locator('#copyAcrossPages').click();
  await frame.locator('#transferNotice').getByText(/2 layers copied/).waitFor();
  const otherPage='issue-20261114-p07';
  const previousLoads=await page.evaluate(()=>window.fixture.events.filter(x=>x.type==='tivvy-cloud-loaded').length);
  await page.evaluate(next=>{
   const iframe=document.querySelector('#editor'),target=new URL(iframe.src);
   target.searchParams.set('page',next);iframe.src=target.href;
  },otherPage);
  await loaded(previousLoads+1);
  await saveAfter(()=>frame.locator('#pasteAcrossPages').click());
  const pasted=await page.evaluate(id=>window.fixture.documents[id].filter(l=>l.id.startsWith('xpage-')),otherPage);
  assert.equal(pasted.length,2);
  assert.equal(pasted[0].v3LayerGroup,pasted[1].v3LayerGroup,'paste keeps a group together');
  assert.notEqual(pasted[0].v3LayerGroup,originalCopyGroup,'paste uses an independent group ID on the destination');
  assert.equal((await model('b')).v3LayerGroup,originalCopyGroup,'source group stays unchanged');
  assert.deepEqual(errors,[],'no browser script errors');
  console.log('PASS browser: background-safe box selection, Shift-click/Shift-drag, group persistence via native cloud message/reload, group drag and inspector move, lock/hidden preservation, undo/redo, cross-page group paste, and rich-text entry');
 }finally{
  if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));
 }
})().catch(error=>{console.error(error);process.exitCode=1});
