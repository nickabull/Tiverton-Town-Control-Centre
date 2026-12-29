import assert from "node:assert/strict";
import fs from "node:fs";
import {discoverFWP,normalizeFWP,reconcileDisplay} from "../live-collector/src/fwp.js";
const {official,posts}=JSON.parse(fs.readFileSync(new URL("./willand-live-fixture.json",import.meta.url)));
const date="2026-12-26";
const rosters={
 home:[[1,"Louis Smith"],[3,"Corey Hayden Koerner"],[4,"Louie Slough"],[5,"Matthew Liam Wood"],[9,"Dan Koita"],[10,"Louis Jagger Cane"],[11,"Jacob Robert Wellington"],[14,"Jack William Kennell"],[18,"Evander Marvin Grubb"],[19,"Owen Howe"],[21,"Aaron Wellington"],[2,"Mason Winter"],[7,"Joshua William Bissett"],[12,"Finn Roberts"],[15,"Toby Stephens"],[30,"Ryan Richard Keates"]],
 away:[[1,"Adam Bryn Seedhouse-Evans"],[2,"Joel Jackson"],[3,"Jude Horn"],[4,"Archie Reay"],[5,"Joshua Lee Ford"],[6,"Calum Thomas"],[7,"Bailey Jai Kempster"],[8,"Joshua Allan Baxter"],[9,"Charlie Thomas Bateson"],[10,"Finley James Rooke"],[11,"Harvey Francis Dorothy"],[12,"Aidan Andrew Dupain Bown"],[14,"Zeph Alfie Collins"],[15,"Preston Troy Dean Hopwood"],[16,"Aiden Lee Horne"],[17,"James Robert Richards"]]
};
// Offline reconstruction from actual publicly displayed FWP details, API schema
// validated in 52514559272. Non-goal player IDs here are synthetic test IDs.
const p=(name,id)=>({id,"first-name":name.split(" ")[0],"last-name":name.split(" ").slice(1).join(" ")});
const teams={};for(const side of ["home","away"]){
 const rows=rosters[side].map(([shirt,name],i)=>({shirt,sort:i+1,player:p(name,(side==="home"?180000:471000)+i),...(shirt===5?{captain:true}:{})}));
 teams[side]={id:side==="home"?180:471,name:official[side],score:official.score[side],"line-up":rows,goals:[]};
}
function rowFor(t,name){return t["line-up"].find(r=>r.player["first-name"]+" "+r.player["last-name"]===name)}
for(const e of official.events){
 const side=e.teamId===official.homeTeamId?"home":"away",t=teams[side],r=rowFor(t,e.person.name);assert.ok(r,e.person.name);
 const minute=e.minute>90?{minute:90,"minute-extra":e.minute-90}:{minute:e.minute};
 if(e.eventType.startsWith("GOAL"))t.goals.push({...minute,sort:t.goals.length+1,player:r.player,description:e.eventType.includes("PENALTY")?"pen":""});
 else if(e.eventType==="FIRST_YELLOW_CARD")r.cautioned=minute;
 else if(/RED_CARD|SECOND_YELLOW/.test(e.eventType))r["sent-off"]=minute;
 else if(e.eventType==="SUBSTITUTION")r.substitution={...minute,replaced:rowFor(t,e.personOff.name).player};
}
const raw={match:{id:584240,date,competition:{id:10},status:{short:"FT"},attendance:632,referee:"Callum Waller","home-team":teams.home,"away-team":teams.away}};
const matchlist={"fixtures-results":{matches:[raw.match]}};
const f=normalizeFWP(raw,date,official,584240);
const first=JSON.stringify(official), xPosts=JSON.stringify(posts);
assert.equal(discoverFWP(matchlist,date,official),584240);
assert.equal(discoverFWP({"fixtures-results":{matches:[raw.match,raw.match]}},date,official),null);
assert.throws(()=>normalizeFWP(raw,date,{...official,away:"Wrong opponent"},584240));
assert.throws(()=>normalizeFWP(raw,"2027-01-02",official,584240));
assert.equal(f.lineups.home.starters.length,11);
assert.equal(f.lineups.away.substitutes.length,5);
assert.equal(f.events.length,18);
let result=reconcileDisplay(official,f,date);
assert.equal(result.events.length,18);assert.equal(result.events.filter(e=>e.confirmedBy==="fwp").length,18);
assert.equal(result.scoreSource,"southern-league");assert.deepEqual(result.score,{home:3,away:2});
assert.equal(result.events.find(e=>e.person?.name==="Toby Stephens").minuteLabel,"90+2′");
assert.equal(JSON.stringify(official),first);assert.equal(JSON.stringify(posts),xPosts);
// Simulate FWP's winning goal arriving before official, not actual live timing.
const lag={...official,status:"SecondHalf",score:{home:2,away:2},events:official.events.filter(e=>e.minute<90)};
result=reconcileDisplay(lag,f,date);
assert.equal(result.scoreSource,"fwp");assert.deepEqual(result.score,{home:3,away:2});
const pending=result.events.find(e=>e.source==="fwp"&&e.eventType==="GOAL");assert.ok(pending);
const officialCatchup=reconcileDisplay(official,f,date);
assert.equal(officialCatchup.events.find(e=>e.displayId===pending.displayId).source,"southern-league");
assert.equal(officialCatchup.events.filter(e=>e.eventType.startsWith("GOAL")).length,5);
// Official FT or correction wins. An extra FWP provisional goal suppressed.
result=reconcileDisplay({...lag,status:"FullTime"},f,date);assert.equal(result.scoreSource,"southern-league");assert.equal(result.events.filter(e=>e.eventType.startsWith("GOAL")).length,4);
result=reconcileDisplay(lag,f,date,{suppressAhead:true});assert.equal(result.scoreSource,"southern-league");
assert.equal(result.events.filter(e=>e.eventType.startsWith("GOAL")).length,4);
// Scorer dispute on same score must not create duplicate; official scorer wins.
const changed={...f,events:f.events.map(e=>e.eventType==="GOAL"&&e.score?.home===3?{...e,person:{name:"Different Scorer",id:44}}:e)};
result=reconcileDisplay(official,changed,date);
assert.equal(result.events.length,18);assert.equal(result.events.find(e=>e.score?.home===3&&e.eventType==="GOAL").person.name,"Dan Koita");
assert.equal(result.events.find(e=>e.score?.home===3&&e.eventType==="GOAL").sourceConflict,"FWP names differ; Southern League retained");
// Damaged FWP payload and no FWP retain official; independently sourced X unchanged.
const broken=structuredClone(raw);broken.match["home-team"].goals.pop();const fBroken=normalizeFWP(broken,date,official,584240);assert.equal(fBroken.goalsComplete,false);assert.equal(fBroken.events.filter(e=>e.eventType.startsWith("GOAL")).length,0);
assert.equal(reconcileDisplay(official,null,date).events.length,18);
assert.equal(reconcileDisplay(official,{...f,date:"2027-01-02"},date).events.length,18);
assert.equal(reconcileDisplay({...official,status:"Postponed",events:[]},f,date).events.length,0);
assert.equal(JSON.stringify(posts),xPosts);
console.log("PASS: 11+5 each, 18/18 incidents, no duplicate scoring, FWP-first preview then official takeover, FT/correction priority, exact fixture/date guard, X data untouched.");
