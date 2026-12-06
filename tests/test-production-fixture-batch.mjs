import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const sourcePath=process.argv[2]||new URL('../v3-backend/src/index.js',import.meta.url);
const worker=fs.readFileSync(sourcePath,'utf8').replace('import britishWords from "./editorial-lexicon.generated.js";','const britishWords=[];');
const {fullDesignerTrialPortal}=await import('data:text/javascript;base64,'+Buffer.from(worker+'\nexport {fullDesignerTrialPortal};').toString('base64'));
const html=await fullDesignerTrialPortal().text();
const script=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
assert.doesNotThrow(()=>new vm.Script(script),'Generated portal JavaScript must parse');
const piece=script.slice(script.indexOf('function planVerifiedTables'),script.indexOf('function showVerifiedTables'));
const pending=script.match(/function batchPending[^\n]+/)[0];
const helpers=new Function(piece+'\n'+pending+'\nreturn {productionFixture,planVerifiedTables,planDependentData,buildVerifiedTableUpdate,batchPending};')();
const {productionFixture,planVerifiedTables,planDependentData,buildVerifiedTableUpdate,batchPending}=helpers;

const date='2026-12-12',otherDate='2026-12-05';
const slim={id:'slim',home:'Tiverton Town',away:'Slimbridge AFC',kickoff:'15:00',status:'NotKickedOff'};
const swindon={id:'swindon',home:'Tiverton Town',away:'Swindon Supermarine',kickoff:'15:00',status:'FullTime'};
const envelope=(d,featured,matches=[])=>({queriedDate:d,data:{matchday:{date:d,status:'ok',source:'Southern League public match API',checkedAt:'2026-12-06T20:00:00Z',featured,matches}}});
const fixture=productionFixture(envelope(date,slim,[slim]),date);
assert.equal(fixture.opponent,'Slimbridge AFC');
assert.equal(productionFixture(envelope(otherDate,swindon),otherDate).opponent,'Swindon Supermarine');
assert.equal(productionFixture(envelope(otherDate,swindon),date),null);
assert.equal(productionFixture(envelope(date,{...slim,home:'Paulton Rovers'}),date),null);
assert.equal(productionFixture(envelope(date,slim,[{...slim,kickoff:'16:00'}]),date),null);
assert.equal(productionFixture(envelope(date,{...slim,status:'Postponed'}),date),null);
assert.equal(productionFixture(envelope(date,slim,[swindon]),date),null);

const row=(code,club,rank,pts,p,w,d,l)=>({rank,code,club,pts,p,w,d,l,gf:20,ga:20,gd:0});
const rows=[row('TIV','Tiverton Town',10,28,20,8,4,8),row('SLI','Slimbridge AFC',21,14,19,4,2,13),row('SWI','Swindon Supermarine',3,39,20,12,3,5),...Array.from({length:19},(_,i)=>row('X'+i,'Club '+i,i+1,12,15,3,3,9))];
const data={rows,date:otherDate,revision:'a'.repeat(64),count:2,scores:{'SWI:TIV':'1-0','TIV:SWI':'2-5'}};
const text=(id,name,value)=>({id,type:'text',name,text:value,richHtml:'<b>'+value+'</b>',x:14,y:25,fill:'#fff'});
const old='9th in the league with 28 points from 19 matches (W8 D4 L7).';
const art={id:'art',type:'image',src:{v3LibraryAsset:'existing'},x:4,y:8};
const pages=[
 {id:'m',name:'League So Far – Results Matrix',layers:[{id:'grid',type:'matrix',matrixScores:{'SWI:TIV':'1-0'},matrixDate:'2026-11-23'},art]},
 {id:'t',name:'League Table',layers:[{id:'table',type:'standings',standingsRows:[],standingsDate:'2026-11-23'}]},
 {id:'s',name:'Today in 60 Seconds',layers:[text('opp','THE VISITORS NAME','Slimbridge'),text('vis','THE VISITORS SUMMARY',old),text('home','OUR FORM SUMMARY',old),text('body','STORY BODY','Third-placed Swindon stays untouched'),art]},
 {id:'float',name:'League Table',include:false,layers:[{id:'table',type:'standings',standingsRows:[]}]},
 {id:'protected',name:'League Table',signedOff:true,layers:[{id:'table',type:'standings',standingsRows:[]}]}
];
const doc={pages,deletedPages:[{page:{id:'deleted'}}]};
const original=structuredClone(doc);
const plan=planDependentData(pages,data,planVerifiedTables(pages,data),fixture);
assert.deepEqual(doc,original,'preview must not mutate');
assert(plan.some(x=>x.layerId==='vis'&&x.changes[0].after.includes('21st in the league')));
assert(!plan.some(x=>x.layerId==='body'));
assert(batchPending({plans:plan}));
const result=buildVerifiedTableUpdate(doc,data,plan);
assert.deepEqual(result.changed,['m','t','s']);
assert.deepEqual(doc,original,'apply must only mutate the cloned document');
assert.deepEqual(result.next.deletedPages,original.deletedPages);
assert.deepEqual(result.next.pages[0].layers[1],art);
assert.deepEqual(result.next.pages[2].layers[4],art);
assert.deepEqual(result.next.pages.slice(3),original.pages.slice(3));
assert.equal(result.next.pages[2].layers[1].richHtml,'<b>21st in the league with 14 points from 19 matches (W4 D2 L13).</b>');
assert(!batchPending({plans:planDependentData(result.next.pages,data,planVerifiedTables(result.next.pages,data),fixture)}));
assert(batchPending({plans:[{type:'matrix',status:'unchanged',changes:[]}]}),'missing standings must not unlock export');
for(const oldName of ['Swindon Supermarine','Another club']){
 const wrong=structuredClone(pages);wrong[2].layers[0].text=oldName;
 assert(!planDependentData(wrong,data,planVerifiedTables(wrong,data),fixture).some(x=>x.layerId==='vis'),'do not inject Slimbridge numbers into an unrelated visitors box');
}
const conflict=structuredClone(doc); conflict.pages[0].layers[0].matrixScores['TIV:SWI']='3-5';conflict.pages[0].layers[0].matrixManual={'TIV:SWI':true};
assert.throws(()=>buildVerifiedTableUpdate(conflict,data,planVerifiedTables(conflict.pages,data)),/conflict/i);
const changed=structuredClone(doc);changed.pages[2].layers[1].text='Manual edit after preview';
assert.throws(()=>buildVerifiedTableUpdate(changed,data,plan),/Text changed since preview/);
console.log('PASS: generated browser syntax, fixture identity, batch integrity, safe rerun, export hold, artwork and signed-off pages');
