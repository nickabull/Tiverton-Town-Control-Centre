import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root=new URL('../',import.meta.url);
const source=fs.readFileSync(new URL('v3-backend/src/index.js',root),'utf8')
  .replace(/^import vivCatalogueSnapshot .*;$/m,'const vivCatalogueSnapshot={};')
  .replace(/^import britishWords .*;$/m,'const britishWords=[];');
const {fullDesignerTrialPortal,nextProgrammeHomeFixture}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {fullDesignerTrialPortal,nextProgrammeHomeFixture};').toString('base64'));
const html=await fullDesignerTrialPortal().text();
const script=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
new vm.Script(script);
assert(html.includes('id="coverPreview"')&&html.includes('id="coverApply"'));
const helper=script.slice(script.indexOf(' const COVER_TEMPLATE='),script.indexOf(' let coverPreview=null'));
const {COVER_TEMPLATE:t,coverFixture,coverBadge,planCoverStep,applyCoverStep}=new Function(helper+'\nreturn {COVER_TEMPLATE,coverFixture,coverBadge,planCoverStep,applyCoverStep};')();
const dt='2026-12-12', fixture={id:'123',home:'Tiverton Town',away:'Slimbridge AFC',competition:'onesouth',kickoff:'15:00',status:'NotKickedOff'};
const wrap=(f=fixture,matches=[f])=>({queriedDate:dt,data:{matchday:{date:dt,source:'Southern League public match API',status:'ok',checkedAt:'2026-12-09T10:00:00Z',featured:f,matches}}});
const f=coverFixture(wrap(),dt);assert.equal(f.away,'Slimbridge AFC');
assert.throws(()=>coverFixture(wrap(), '2026-12-05'),/No verified/);
assert.throws(()=>coverFixture(wrap({...fixture,status:'Postponed'}),dt),/home fixture/);
assert.throws(()=>coverFixture(wrap({...fixture,competition:'fa-trophy'}),dt),/home fixture/);
assert.throws(()=>coverFixture(wrap({...fixture,home:'Slimbridge AFC',away:'Tiverton Town'}),dt),/home fixture/);
assert.throws(()=>coverFixture(wrap(fixture,[{...fixture,kickoff:'12:00'}]),dt),/disagree/);
const crest={id:'affd03b2-5847-48c3-9ec9-55570851f3ec',title:'Slimbridge AFC crest.png',mime_type:'image/png',byte_size:31566,sha256:'a'.repeat(64),status:'active'};
const ref=coverBadge([crest],'Slimbridge AFC');assert.equal(ref.v3LibraryAsset,crest.id);
assert.throws(()=>coverBadge([crest,{...crest,id:'b'.repeat(36)}],'Slimbridge AFC'),/one clearly named/);
assert.throws(()=>coverBadge([{...crest,title:'Slimbridge AFC action.png'}],'Slimbridge AFC'),/one clearly named/);
assert.throws(()=>coverBadge([{...crest,status:'trash'}],'Slimbridge AFC'),/one clearly named/);
const txt=(id,text)=>({id,type:'text',name:id,text,richHtml:'<p style="font-weight:700">'+text+'</p>',x:42,y:80,w:210});
const photo={id:t.photo,type:'image',name:'Cover photo',src:{v3LibraryAsset:'owned'},fit:'cover',cropX:36,cropY:12,x:1,y:56};
const other={id:'p2',name:'Other page',layers:[txt('custom','Do not change')],signedOff:true};
const original={pages:[{id:t.page,name:'Cover – Dan Koita',layers:[
 photo,txt(t.player,'DAN KOITA'),txt(t.issue,'26/27 - Issue No. 15'),txt(t.opponent,'TIVERTON TOWN V SWINDON SUPERMARINE'),
 txt(t.fixture,'| Saturday 5th December | 3:00PM KO | Slee Blackwell Solicitors Stadium |'),
 {id:t.crest,type:'image',name:'Swindon Supermarine Logo',src:{v3CloudAsset:'existing'},x:55,y:265,fit:'contain'}
]},other],deletedPages:[{id:'archived'}]};
const inputs={date:dt,issue:'16',player:'Evander Grubb'};
const untouched=structuredClone(original);
const plan=planCoverStep(original,f,inputs,ref);assert.deepEqual(original,untouched);
const next=applyCoverStep(original,plan);const cover=next.pages[0];
assert.deepEqual(original,untouched);
assert.deepEqual(cover.layers[0],photo);assert.deepEqual(next.pages[1],other);assert.deepEqual(next.deletedPages,original.deletedPages);
assert.equal(cover.layers[1].text,'EVANDER GRUBB');assert.equal(cover.layers[1].richHtml,'<p style="font-weight:700">EVANDER GRUBB</p>');
assert.equal(cover.layers[2].text,'26/27 - Issue No. 16');
assert.equal(cover.layers[3].text,'TIVERTON TOWN V SLIMBRIDGE AFC');
assert.equal(cover.layers[4].text,'| Saturday 12th December | 3:00PM KO | Slee Blackwell Solicitors Stadium |');
assert.deepEqual(cover.layers[5].src,ref);assert.equal(cover.layers[5].fit,'contain');
assert.equal(planCoverStep(next,f,inputs,ref).changes.length,0);
assert.equal(applyCoverStep(original,planCoverStep(original,f,{...inputs,player:''},ref)).pages[0].layers[1].text,'DAN KOITA');
assert.throws(()=>planCoverStep(original,f,{...inputs,issue:''},ref),/Enter the issue/);
const cloned=structuredClone(original);cloned.pages[0].layers[3].richHtml='<p>TIVERTON TOWN V <b>SWINDON SUPERMARINE</b></p>';
assert.throws(()=>planCoverStep(cloned,f,inputs,ref),/formatting/);
const lock=structuredClone(original);lock.pages[0].layers[2].automationProtected=true;
assert.throws(()=>planCoverStep(lock,f,inputs,ref),/protected/);
const race=structuredClone(original);race.pages[0].layers[2].text='Manual revision';
assert.throws(()=>applyCoverStep(race,plan),/since preview/);
console.log('PASS: generated Designer JS, exact home fixture, crest resolution, single-page mutation, photo/crop and rich formatting preserved, repeat and stale plans safe.');

const scheduled=(date,opposition,homeAway="H",other={})=>({date,opposition,homeAway,competition:"SLD1S",kickOff:"15:00",result:"",...other});
const schedule=[scheduled("2026-12-05","Supermarine"),scheduled("2026-12-10","Postponed match","H",{notes:"Postponed"}),scheduled("2026-12-11","Bristol Manor Farm","A"),scheduled("2026-12-12","Slimbridge"),scheduled("2026-12-26","Willand Rovers")];
assert.deepEqual(nextProgrammeHomeFixture(schedule,"2026-12-09"),{date:"2026-12-12",opponent:"Slimbridge",kickoff:"15:00"});
assert.equal(nextProgrammeHomeFixture([...schedule,scheduled("2026-12-12","Another club")],"2026-12-09"),null);
assert.equal(nextProgrammeHomeFixture(schedule,"2026-12-27"),null);
console.log("PASS: next home fixture suggestion ignores away, past and postponed games and rejects a same-day clash.");
