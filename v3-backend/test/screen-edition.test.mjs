import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {adaptScreenEditor,makeScreenCopy,screenBackdrops,screenCandidates,screenPickerPortal} from '../src/screen-edition.js';
import {buildScreenMp4,encodeScreenSlides} from '../src/screen-mp4.js';
const photo={id:'hero',name:'Original cover photograph',type:'image',x:0,y:175,w:595,h:495,z:1,fit:'cover',cropX:62,src:{v3LibraryAsset:'11111111-1111-1111-1111-111111111111'}};
const headline={id:'headline',type:'text',text:'The Yellows',richHtml:'<strong>The Yellows</strong>',x:35,y:35,w:520,h:80,font:42,z:7};
const p=(id,name,include=true)=>({id,name,include,layers:[photo,headline]});
const print={migrationState:'CLOUD_EDIT_TRIAL',assetSourceIssueId:'archive_1',pages:[
 p('cover','Front Cover'),p('review','Last Time Out – Review'),p('history','On This Day'),p('table','League Table'),p('preview','Match Preview'),p('floating','Sponsor',false)]};
const opt={sourceIssue:'work_original',sourceVersion:9,title:'Slimbridge',ids:['cover','history','table'],uuid:()=>crypto.randomUUID()};
test('choose short pages in print sequence without text-heavy or floated pages',()=>{
 assert.deepEqual(screenCandidates(print.pages).map(x=>[x.id,x.n]),[['cover',1],['history',3],['table',4]]);
});
test('make independent native copy and preserve complete source and asset data',()=>{
 const before=JSON.stringify(print);
 const copy=makeScreenCopy(print,opt);
 assert.equal(copy.format,'screen-16x9');
 assert.equal(copy.assetSourceIssueId,'archive_1');
 assert.equal(copy.pages.length,3);
 assert.equal(new Set(copy.pages.map(x=>x.id)).size,3);
 assert.equal(copy.pages[0].layers.find(x=>x.id==='hero').cropX,62);
 assert.deepEqual(copy.pages[0].layers.find(x=>x.id==='hero').src,photo.src);
 assert.equal(copy.pages[0].layers.find(x=>x.id==='headline').richHtml,headline.richHtml);
 assert.equal(copy.pages[2].screenDesign,'standings');
 copy.pages[0].layers.find(x=>x.id==='headline').text='Changed';
 assert.equal(JSON.stringify(print),before);
});
test('reject text-heavy, duplicate, nested or missing requests',()=>{
 for(const ids of [[],['cover','cover'],['review'],['preview'],['absent'],Array(13).fill('cover')])assert.throws(()=>makeScreenCopy(print,{...opt,ids}));
 assert.throws(()=>makeScreenCopy(makeScreenCopy(print,opt),opt));
});
test('existing editor is only adapted to widescreen frame; syntax of all client scripts verified',async()=>{
 const native=fs.readFileSync(new URL('../../programme-designer-v3-editor.html',import.meta.url),'utf8');
 const adapted=adaptScreenEditor(native);assert.match(adapted,/const DESIGN_W=1280,DESIGN_H=720/);
 assert.doesNotMatch(native,/const DESIGN_W=1280/);
 assert.throws(()=>adaptScreenEditor(native.replace('const V3_EXPORT_ONLY=','const BROKEN=')));
 const worker=fs.readFileSync(new URL('../src/index.js',import.meta.url),'utf8');
 const portals=[adapted,await screenPickerPortal().text()];
 for(const name of ['fullDesignerTrialPortal','programmeExportPortal']){
  const body=worker.slice(worker.indexOf('function '+name+'()'));
  const src=body.match(/const html=`([\s\S]*?)`;/)[1];
  portals.push(new Function('buildScreenMp4','encodeScreenSlides','return `'+src+'`;')(buildScreenMp4,encodeScreenSlides));
 }
 for(const html of portals)for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]);
});
test('wide league table keeps every source row editable, split across two regions',()=>{
 const rows=Array.from({length:22},(_,i)=>({rank:i+1,club:'Team '+i}));
 const original={...print,pages:[{id:'table',name:'League Table',layers:[{id:'table-data',type:'standings',standingsRows:rows,locked:false}]}]};
 const copy=makeScreenCopy(original,{...opt,ids:['table']});
 const tables=copy.pages[0].layers.filter(l=>l.type==='standings');
 assert.equal(tables.length,2);
 assert.deepEqual(tables.flatMap(l=>l.standingsRows),rows);
 assert.equal(tables.filter(l=>!l.locked).length,2);
 assert.ok(tables[0].x+tables[0].w<tables[1].x);
});

test('reuse the exact same shirt art reference on every selected slide',()=>{
 const src={v3CloudAsset:'11111111-1111-1111-1111-111111111111'};
 const shirt={id:'shirt',type:'image',name:'Tivvy shirt background',src,x:0,y:0,w:595,h:842,z:0};
 const original={...print,pages:[...print.pages,{...p('spare','Sponsors'),layers:[shirt]}]};
 assert.deepEqual(screenBackdrops(original.pages).map(x=>[x.pageId,x.layerId]),[['spare','shirt']]);
 const copy=makeScreenCopy(original,{...opt,backdrop:{pageId:'spare',layerId:'shirt'}});
 assert.ok(copy.pages.every(page=>page.layers.some(l=>l.id==='tv-shirt'&&l.fit==='cover'&&l.src.v3CloudAsset===src.v3CloudAsset)));
 assert.throws(()=>makeScreenCopy(original,{...opt,backdrop:{pageId:'spare',layerId:'invalid'}}));
});

test('glanceable preset includes the seven requested sections, excluding adverts, matrices and long copy',()=>{
 const names=['Front Cover','Today in 60 Secs','League So Far','League Table','Tivvy at a Glance','On This Day in History','Next Away Trip','Matchday Team Sheet','Club Sponsors','Van Man Advert','Match Review','In the News','Generic Results'];
 const pages=names.map((name,i)=>p('p'+i,name));
 pages[11].layers=[{...headline,text:'a'.repeat(450)}];
 pages[12].layers=[...pages[12].layers,{id:'grid',type:'matrix'}];
 assert.deepEqual(screenCandidates(pages).map(x=>[x.name,x.priority]),[
 ['Front Cover',0],['Today in 60 Secs',1],['League Table',2],['Tivvy at a Glance',3],
 ['On This Day in History',4],['Next Away Trip',5],['Matchday Team Sheet',6]]);
 assert.throws(()=>makeScreenCopy({...print,pages},{...opt,ids:['p2']}));
});
