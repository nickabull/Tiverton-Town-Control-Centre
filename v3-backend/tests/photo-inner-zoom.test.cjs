// Native real-Chrome QA: isolated original renderer, synthetic artwork only, no cloud.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'programme-designer-v3-editor.html'),'utf8');
const backend=fs.readFileSync(path.join(root,'v3-backend/src/index.js'),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];new Function(script);
const fn=script.slice(script.indexOf('function cropPercent('),script.indexOf('function syncCropControls('));
const {cropStyle,cropZoomPercent}=new Function(fn+';return {cropStyle,cropZoomPercent}')();
let node={style:{}};cropStyle(node,{fit:'cover',cropX:5,cropY:35,cropZoom:118});
assert.equal(node.style.transform,'scale(1.18)');assert.equal(node.style.transformOrigin,'5% 35%');
cropStyle(node,{fit:'cover'});assert.equal(node.style.transform,'');assert.equal(node.style.objectPosition,'50% 50%');
cropStyle(node,{fit:'contain',cropZoom:118});assert.equal(node.style.transform,'');
assert.equal(cropZoomPercent(-1),100);assert.equal(cropZoomPercent(999),200);assert.equal(cropZoomPercent(NaN),100);
assert.match(backend,/if\(l\.fit==="cover"&&Number\(l\.cropZoom\)>100\)/);
const deps=['tivvy-results-matrix-layer.js','tivvy-v3-league-table-layer.js'];
// Node-side observation loop avoids Playwright waitForFunction's internal eval under strict CSP.
async function until(page,check,label){for(let i=0;i<150;i++){try{if(await page.evaluate(check))return}catch(e){if(i===149)throw e}await new Promise(r=>setTimeout(r,100))}throw Error('Timed out: '+label)}
const server=http.createServer((req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname;
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'");
 if(p==='/native'){res.setHeader('Content-Type','text/html');res.end(html)}
 else if(deps.includes(p.slice(1))){res.setHeader('Content-Type','application/javascript');res.end(fs.readFileSync(path.join(root,p.slice(1))))}
 else {res.statusCode=404;res.end('Synthetic fixture only');}
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let browser;
 try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1450,height:950}});
  const cropPage='qa-photo-crop',issue='work_00000000000000000000000000000001';
  const url='http://127.0.0.1:'+server.address().port+'/native?cloudTrial=1&cloudIssue='+issue+'&page='+cropPage;
  const src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="3883" height="2477"><rect width="3883" height="2477" fill="#d9aa00"/><circle cx="2200" cy="400" r="180" fill="#000"/><rect x="0" y="1000" width="3883" height="50" fill="#fff"/></svg>');
  const image={id:'qa-photo',name:'QA photo',type:'image',fit:'cover',src,x:-127,y:130,w:773,h:559,scale:100,rotate:0,z:1,locked:false,hidden:false,transparency:0,cropX:5,cropY:50};
  const other={id:'qa-text',name:'QA text',type:'text',text:'KEEP ME EXACTLY',x:20,y:10,w:400,h:35,z:2,locked:false,hidden:false,font:22,color:'#222222',weight:700,align:'center'};
  // Wait for native draft recovery before injecting the fixture, not merely script definition.
  await page.addInitScript(()=>window.addEventListener('message',e=>{if(e.origin===location.origin&&e.data?.type==='tivvy-v3-ready')window.__qaNativeReady=true}));
  await page.goto(url);
  await until(page,()=>window.__qaNativeReady===true,'native editor ready');
  await page.evaluate(({issue,cropPage,layers})=>window.postMessage({type:'tivvy-cloud-load',cloudIssue:issue,pageId:cropPage,layers},location.origin),{issue,cropPage,layers:[image,other]});
  await until(page,()=>JSON.parse(v3Pack())[0]?.id==='qa-photo','synthetic photo loaded');
  await page.getByRole('button',{name:'QA photo',exact:true}).press('Enter');
  await page.locator('#cropZoom').waitFor({state:'visible'});
  const get=()=>page.evaluate(()=>{const im=document.querySelector('.artlayer[data-id="qa-photo"] img'),r=im.parentElement.getBoundingClientRect(),style=getComputedStyle(im);return {pack:JSON.parse(v3Pack()),frame:[r.x,r.y,r.width,r.height],transform:style.transform,origin:style.transformOrigin,position:style.objectPosition,clipping:getComputedStyle(im.parentElement).overflow,src:im.getAttribute('src')}});
  const before=await get();assert.equal(before.transform,'none');assert.equal(before.clipping,'hidden');assert.deepEqual(before.pack,[image,other]);
  await page.locator('#cropZoom').fill('118');
  await page.locator('#cropY').fill('0');
  const after=await get();assert.deepEqual(after.frame,before.frame);assert.equal(after.src,src);assert.equal(after.position,'5% 0%');assert.match(after.transform,/matrix\(1\.18,/);
  assert.deepEqual(after.pack,[{...image,cropZoom:118,cropY:0},other]);
  // Send the persisted native pack back through the real cloud-load entry point.
  await page.evaluate(({issue,cropPage,layers})=>window.postMessage({type:'tivvy-cloud-load',cloudIssue:issue,pageId:cropPage,layers},location.origin),{issue,cropPage,layers:after.pack});
  await until(page,()=>document.querySelector('#cropZoom').value==='118','saved crop readback');
  assert.deepEqual((await get()).pack,after.pack);
  // Reset removes only crop zoom and recentres, leaving image bytes and other layers alone.
  await page.locator('#cropReset').click();const reset=await get();assert.equal(reset.transform,'none');assert.deepEqual(reset.pack,[{...image,cropX:50},other]);
  // Native read-only renderer is also the PDF/PNG composition path.
  const exportPage=await browser.newPage();await exportPage.goto(url+'&exportOnly=1');
  await until(exportPage,()=>typeof window.tivvyRenderExportPage==='function','export renderer ready');
  const output=await exportPage.evaluate(layers=>{const root=window.tivvyRenderExportPage('qa-photo-crop',layers),im=root.querySelector('.artlayer[data-id="qa-photo"] img');return {transform:im.style.transform,origin:im.style.transformOrigin,position:im.style.objectPosition,clip:getComputedStyle(im.parentElement).overflow,source:im.getAttribute('src'),styles:im.cloneNode(true).getAttribute('style')}},after.pack);
  assert.equal(output.transform,'scale(1.18)');assert.equal(output.origin,'5% 0%');assert.equal(output.clip,'hidden');assert.equal(output.source,src);assert.match(output.styles,/scale\(1\.18\)/);
  console.log('PASS real Chrome: fixed frame, unchanged original and adjacent layer, zoom/crop persistence, reset, read-only export styling');
 }finally{if(browser)await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
