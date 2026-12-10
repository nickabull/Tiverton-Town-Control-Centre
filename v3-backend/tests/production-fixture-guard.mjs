import fs from "node:fs";
import assert from "node:assert/strict";

// Run with node v3-backend/tests/production-fixture-guard.mjs.
// Extract the actual Worker-rendered Production Centre handlers; mock APIs and persistence only.
const worker=fs.readFileSync(new URL("../src/index.js",import.meta.url),"utf8");
const portal=worker.slice(worker.indexOf("function fullDesignerTrialPortal()"));
const template=portal.match(/const html=`([\s\S]*?)`;/)?.[1];
assert.ok(template,"Worker portal template");
const html=new Function("return `"+template+"`;")();
const client=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(client,"generated portal code");
new Function(client);

async function runGuardTests(client,assert){
 const slice=(start,end)=>{const from=client.indexOf(start),to=client.indexOf(end,from+start.length);assert(from>=0&&to>from,"client hooks available");return client.slice(from,to)};
 const integration=new Function("opts",`
 const {_clone}=opts,structuredClone=_clone;
 const date="2026-12-12", copy={issue:{id:"slimbridge-16"}, document:structuredClone(opts.document), version:340};
 let serial=0,dirty=false,productionCheck=null,productionBusy=false,coverBusy=false,loaded=true,missionReceipt=null,pageId="cover",saves=0,recoveries=0;
 const view={productionDate:{value:date},frame:{contentWindow:{TivvyMatrix:{verifiedFeed:async()=>opts.feed}}}};
 const $=id=>view[id]||(view[id]={});const API="/api/issues/";const checkRemote=async()=>true;
 const save=async()=>{saves++;copy.version++;dirty=false;return true};
 const keepLocal=()=>{},exportRecovery=()=>recoveries++, setPages=()=>{},openPage=()=>{};
 const productionReady=()=>!dirty;
 const productionGate=()=>{$("productionApply").disabled=!productionCheck||!opts.approved||!productionCheck.tablePreview?.plans?.length;};
 const missionStart=()=>{},missionStep=()=>{},missionStatus=()=>{},productionRows=()=>{},showVerifiedTables=()=>{};
 const api=async(path)=>{if(path.startsWith("/api/sources/programme-fixture?date=")){
  if(!opts.fixture)throw Error("fixture unavailable");return opts.fixture;
 }if(path.includes("/editorial?version="))return {blocking:0};throw Error("unexpected route");
 };
 ${slice('function planVerifiedTables(', 'function showVerifiedTables(')}
 ${slice('$("productionApply").onclick=', 'function coverBadge(')}
 return {preview:()=>view.productionRun.onclick(),apply:()=>view.productionApply.onclick(),snapshot:()=>({copy,plan:productionCheck,status:view.productionStatus.textContent,saves,recoveries})};
 `);
 const doc={pages:[{id:"issue-20261114-p01",name:"Cover",layers:[
 {id:"paste-1794912511559-ml76c-0",type:"text",text:"TIVERTON TOWN V SLIMBRIDGE AFC"},
 {id:"custom-1794912718026",type:"text",text:"| Saturday 12th December | 3:00PM KO | Slee Blackwell Solicitors Stadium |"},
 {id:"image",type:"image",src:{asset:"never touched"}}
 ]},{id:"summary",name:"Today in 60 Seconds",layers:[
 {id:"away",name:"THE VISITORS SUMMARY",type:"text",text:"19th in the league with 12 points from 18 matches (W3 D3 L12).",richHtml:"<p>19th in the league with 12 points from 18 matches (W3 D3 L12).</p>"},
 {id:"home",name:"OUR FORM SUMMARY",type:"text",text:"9th in the league with 27 points from 19 matches (W8 D3 L8)."},
 {id:"story",name:"STORY BODY",type:"text",text:"3rd-placed Swindon Supermarine visited last week."}
 ]},{id:"matrix",name:"League So Far – Results Matrix",layers:[{id:"scores",name:"Results",type:"matrix",matrixScores:{"SWI:TIV":"1-0"},matrixDate:"2026-12-08"}]},
 {id:"table",name:"League Table",layers:[{id:"standings",name:"Standings",type:"standings",standingsRows:[],standingsDate:"2026-12-08"}]}]};
 const fixture=(away="Slimbridge AFC",overrides={})=>({queriedDate:"2026-12-12",data:{matchday:{date:"2026-12-12",status:"ok",source:"Southern League public match API",checkedAt:"2026-12-10T14:00:00Z",matches:[{id:"official-slimbridge",home:"Tiverton Town",away,kickoff:"15:00",status:"NotKickedOff",competition:"onesouth",...overrides}]}}});
 const feed={date:"2026-12-09",count:225,revision:"a".repeat(64),scores:{"SWI:TIV":"1-0","EXM:WIL":"1-2"},rows:[
 {code:"TIV",club:"Tiverton Town",rank:10,p:20,w:8,d:4,l:8,gf:34,ga:31,gd:3,pts:28},
 {code:"SLI",club:"Slimbridge",rank:21,p:20,w:4,d:2,l:14,gf:23,ga:50,gd:-27,pts:14},
 {code:"SWI",club:"Swindon Supermarine",rank:2,p:22,w:15,d:2,l:5,gf:44,ga:27,gd:17,pts:47},
 ...Array.from({length:19},(_,i)=>({code:"x"+i,club:"Team "+i,rank:i+1,p:20,w:8,d:4,l:8,gf:34,ga:31,gd:3,pts:28}))]};
 const cases=[["correct",fixture(),doc,feed,true],["fixture source failure",null,doc,feed,false],
 ["wrong opponent",fixture("Swindon Supermarine"),doc,feed,false],
 ["wrong kickoff",fixture("Slimbridge AFC",{kickoff:"19:45"}),doc,feed,false],
 ["away fixture",fixture("Tiverton Town",{home:"Slimbridge AFC"}),doc,feed,false],
 ["missing cover",fixture(),{pages:doc.pages.slice(1)},feed,false],
 ["similar opponent only",fixture(),doc,{...feed,rows:feed.rows.map(row=>row.code==="SLI"?{...row,club:"Slimbridge Rovers"}:row)},false],
 ["ambiguous standings",fixture(),doc,{...feed,rows:feed.rows.map(row=>row.code==="x0"?{...row,club:"Slimbridge AFC"}:row)},false]];
 for(const [name,match,document,stats,visitorExpected] of cases){
  const opts={document,fixture:match,feed:stats,_clone:value=>JSON.parse(JSON.stringify(value)),approved:false};
  const app=integration(opts);await app.preview();const preview=app.snapshot();
  assert(JSON.stringify(preview.copy.document)===JSON.stringify(document)&&preview.saves===0&&preview.recoveries===0,name+" preview is read-only");
  const plans=preview.plan.tablePreview.plans;
  const away=plans.find(item=>item.layerId==="away");
  assert(!!away===visitorExpected&&preview.plan.visitorHeld===!visitorExpected,name+" visitor guard");
  assert(plans.some(p=>p.layerId==="scores"&&p.changes.some(c=>c.key==="EXM:WIL"&&c.after==="1-2")),name+" matrix refresh");
  assert(plans.some(p=>p.layerId==="standings")&&plans.some(p=>p.layerId==="home"),name+" league table and Tiverton refresh");
  assert(!plans.some(item=>item.layerId==="story"),name+" free-form match report retained");
  if(visitorExpected)assert(away.requiresProgrammeFixture&&away.changes.every(c=>c.after.includes("21st in the league with 14 points from 20 matches (W4 D2 L14).")),name+" correct eligible visitor and rich text");
  await app.apply();assert(app.snapshot().saves===0,name+" no Apply without approval");
  opts.approved=true;await app.apply();
  const after=app.snapshot();assert(after.saves===1&&after.recoveries===1,name+" one approved save with recovery");
  const awayLayer=after.copy.document.pages.find(p=>p.id==="summary").layers.find(l=>l.id==="away");
  assert(awayLayer.text.startsWith(visitorExpected?"21st":"19th"),name+" saved visitor correctly");
  if(document.pages[0].id==="issue-20261114-p01")assert(JSON.stringify(after.copy.document.pages[0])===JSON.stringify(document.pages[0]),name+" cover artwork unchanged");
 }
 for(const later of [null,fixture("Swindon Supermarine"),fixture("Slimbridge AFC",{id:"fixture-replaced"})]){
  const opts={document:doc,fixture:fixture(),feed,_clone:value=>JSON.parse(JSON.stringify(value)),approved:true};
  const app=integration(opts);await app.preview();opts.fixture=later;await app.apply();
  const after=app.snapshot();assert(after.saves===0&&after.recoveries===0&&JSON.stringify(after.copy.document)===JSON.stringify(doc),"fixture changed after preview: no write");
 }
}

await runGuardTests(client,assert.ok);
console.log("Production Centre fixture guard: eight preview/apply cases and three changed-fixture save guards passed.");
