/** Server-side second feed. No credential or raw player data beyond the public
 * match rows ever reaches a client. Official matchday/events remain untouched.
 * API schema verified with FWP match 584240 and league staging.
 */
const API="https://api.footballwebpages.co.uk/v2/";
export const clubKey=s=>String(s||"").toLowerCase().replace(/\b(?:afc|fc)\b/g,"").replace(/[^a-z0-9]/g,"");
const aliases={"matthewliamwood":"mattwood","matthewwood":"mattwood","joshuawilliambissett":"joshbissett","joshuabissett":"joshbissett"};
function pkey(name){
 const parts=String(name||"").toLowerCase().trim().split(/\s+/).filter(Boolean);
 const raw=parts.join("").replace(/[^a-z0-9]/g,"");
 return aliases[raw]||((parts[0]||"")+(parts.length>1?parts[parts.length-1]:"")).replace(/[^a-z0-9]/g,"");
}
function player(p){
 if(!p||typeof p!=="object")return null;
 const name=[p["first-name"],p["last-name"]].filter(Boolean).join(" ").trim();
 return name&&Number.isInteger(p.id)?{id:p.id,name}:null;
}
function mm(e){
 const n=e?.minute,extra=e?.["minute-extra"]??0;
 return Number.isInteger(n)&&n>=0&&n<=150&&Number.isInteger(extra)&&extra>=0&&extra<=25?
   {minute:n+extra,minuteLabel:extra?n+"+"+extra+"′":n+"′"}:null;
}
const validScore=(h,a)=>Number.isInteger(h)&&h>=0&&h<=30&&Number.isInteger(a)&&a>=0&&a<=30;
const sideTeam=(m,side)=>side==="home"?m.home:m.away;
const sideId=(m,side)=>side==="home"?m.homeTeamId:m.awayTeamId;
const normalizedStatus=s=>String(s||"").toLowerCase().replace(/[^a-z]/g,"");
const final=s=>["ft","fulltime","finished","final"].includes(normalizedStatus(s));
const blocked=s=>/postpon|abandon|cancel/.test(normalizedStatus(s));
const liveStatus=s=>!blocked(s)&&/^(?:ft|fulltime|ht|halftime|inplay|live|firsthalf|secondhalf|playing|[12]h|finished|final)$/.test(String(s||"").toLowerCase().replace(/[\s_-]/g,""));
function sameMatch(m,home,away){return !!m&&clubKey(home)===clubKey(m.home)&&clubKey(away)===clubKey(m.away)}
export function discoverFWP(payload,date,official){
 const rows=payload?.["fixtures-results"]?.matches;
 if(!Array.isArray(rows))throw Error("FWP fixture schema invalid");
 const found=rows.filter(r=>r?.date===date&&(r?.competition?.id==null||r.competition.id===10)&&
   sameMatch(official,r["home-team"]?.name,r["away-team"]?.name)&&
   [r["home-team"]?.id,r["away-team"]?.id].includes(180)&&Number.isInteger(r.id));
 return found.length===1?found[0].id:null;
}
function normalizeLineup(team){
 const rows=team?.["line-up"];
 if(!Array.isArray(rows)||rows.length<11||rows.length>25)return null;
 const parsed=rows.map(row=>({person:player(row.player),shirt:row.shirt,sort:row.sort,captain:row.captain===true}));
 if(parsed.some(x=>!x.person||!Number.isInteger(x.shirt)||!Number.isInteger(x.sort)))return null;
 parsed.sort((a,b)=>a.sort-b.sort);
 if(parsed.some((x,i)=>x.sort!==i+1)||new Set(parsed.map(x=>x.person.id)).size!==parsed.length)return null;
 const clean=r=>({name:r.person.name,sourcePlayerId:r.person.id,number:r.shirt,captain:r.captain});
 return {starters:parsed.slice(0,11).map(clean),substitutes:parsed.slice(11).map(clean)};
}
export function normalizeFWP(raw,date,official,id){
 const m=raw?.match,h=m?.["home-team"],a=m?.["away-team"];
 if(!m||m.id!==id||m.date!==date||m?.competition?.id!==10||!sameMatch(official,h?.name,a?.name)||![h?.id,a?.id].includes(180))
  throw Error("FWP match identity mismatch");
 const status=m.status?.short||m.status?.full||"unknown",score=validScore(h.score,a.score)?{home:h.score,away:a.score}:null;
 const played=liveStatus(status)||liveStatus(m.status?.full)||!!score;
 const events=[],goals=[];
 for(const [side,t] of [["home",h],["away",a]]){
  const common={source:"fwp",team:sideTeam(official,side),teamId:sideId(official,side),side};
  const add=(eventType,source,who,off)=>{
   const minute=mm(source);if(!who||!minute)return;
   events.push({...common,...minute,eventType,person:who,personOff:off||undefined,id:["fwp",id,side,eventType,who.id,off?.id||"",minute.minuteLabel].join(":")});
  };
  for(const goal of (Array.isArray(t.goals)?t.goals:[])){
   const minute=mm(goal),who=player(goal.player); if(!who||!minute)continue;
   goals.push({...common,...minute,eventType:/\bpen\b/i.test(goal.description||"")?"GOAL_FROM_PENALTY":"GOAL",person:who,order:goal.sort||0,id:["fwp",id,side,"goal",who.id,minute.minuteLabel].join(":")});
  }
  for(const row of (Array.isArray(t["line-up"])?t["line-up"]:[])){
   const who=player(row.player);
   if(row.cautioned)add("FIRST_YELLOW_CARD",row.cautioned,who);
   if(row["sent-off"])add("RED_CARD",row["sent-off"],who);
   if(row.substitution)add("SUBSTITUTION",row.substitution,who,player(row.substitution.replaced?.player||row.substitution.replaced));
  }
 }
 // Don't put a fictional progression on screen if the reported goals and
 // current score don't agree. FWP goals only accepted as a completely
 // reconciled sequence; score itself is shown provisionally only then.
 goals.sort((a,b)=>a.minute-b.minute||a.order-b.order||a.id.localeCompare(b.id));
 const totals={home:goals.filter(x=>x.side==="home").length,away:goals.filter(x=>x.side==="away").length};
 // A same-minute goal for each side has ambiguous chronology unless
 // a globally unique sort order exists. Don't fabricate a score progression.
 const ambiguous=goals.some((g,i)=>goals.slice(i+1).some(x=>x.minute===g.minute&&x.side!==g.side&&x.order===g.order));
 const goalsComplete=!!score&&!ambiguous&&totals.home===score.home&&totals.away===score.away;
 if(goalsComplete){const walk={home:0,away:0};for(const g of goals){walk[g.side]++;events.push({...g,score:{...walk}})}}
 return {status:"ok",checkedAt:new Date().toISOString(),date,matchId:id,officialId:official.id,
   home:h.name,away:a.name,matchStatus:status,score,goalsComplete,events:played&&!blocked(status)?events:[],
   lineups:{home:normalizeLineup(h),away:normalizeLineup(a)},attendance:Number.isInteger(m.attendance)?m.attendance:null,
   referee:typeof m.referee==="string"?m.referee:null};
}
function category(e){const t=String(e.eventType||"").toUpperCase();return t.startsWith("GOAL")?"goal":t.includes("RED")||t.includes("SECOND_YELLOW")?"red":t.includes("YELLOW")?"yellow":t.includes("SUB")?"sub":t;}
function sideFor(e,m){if(e.side)return e.side;if(e.teamId&&String(e.teamId)===String(m.homeTeamId))return "home";if(e.teamId&&String(e.teamId)===String(m.awayTeamId))return "away";return clubKey(e.team)===clubKey(m.home)?"home":clubKey(e.team)===clubKey(m.away)?"away":null}
const scoreKey=e=>e.score&&validScore(e.score.home,e.score.away)?e.score.home+"-"+e.score.away:"";
function eventPerson(e){return pkey(e.person?.name||e.personName||e.player)}
function sameIncident(a,b,m){
 const k=category(a),side=sideFor(a,m);
 if(!side||side!==sideFor(b,m)||k!==category(b))return false;
 // Goal progression is the strongest identity; source can disagree on scorer
 // or exact minute without creating a second goal.
 if(k==="goal"&&scoreKey(a)&&scoreKey(b))return scoreKey(a)===scoreKey(b);
 if(!eventPerson(a)||eventPerson(a)!==eventPerson(b)||Math.abs(Number(a.minute)-Number(b.minute))>2)return false;
 if(k==="sub"&&a.personOff?.name&&b.personOff?.name&&pkey(a.personOff.name)!==pkey(b.personOff.name))return false;
 return true;
}
function displayKey(e,m){
 const side=sideFor(e,m), kind=category(e);
 if(kind==="goal"&&side&&scoreKey(e))return "goal:"+side+":"+scoreKey(e);
 return [kind,side,eventPerson(e),pkey(e.personOff?.name),e.minute].join(":");
}
export function reconcileDisplay(official,fwp,date,{suppressAhead=false}={}){
 if(!official)return null;
 const base=(official.events||[]).map(e=>({...e,source:"southern-league",displayId:displayKey(e,official)}));
 const result={date,officialId:official.id,events:base,score:official.score,scoreSource:"southern-league",status:official.status,lineups:null};
 if(!fwp||fwp.status!=="ok"||fwp.date!==date||fwp.officialId!==official.id||!sameMatch(official,fwp.home,fwp.away)||blocked(official.status)||blocked(fwp.matchStatus))return result;
 const o=official.score,f=fwp.score;
 const equal=!!o&&!!f&&o.home===f.home&&o.away===f.away;
 const ahead=!suppressAhead&&!!f&&fwp.goalsComplete&&!final(official.status)&&(!o||f.home>=o.home&&f.away>=o.away)&&(!o||f.home+f.away>o.home+o.away);
 if(ahead){result.score=f;result.scoreSource="fwp";result.status="FWP update (awaiting official confirmation)";}
 const canSupplementGoals=equal||ahead;
 const pending=[];
 for(const e of fwp.events||[]){
  const matches=base.filter(x=>sameIncident(x,e,official));
  if(matches.length===1){
   const x=matches[0];
   const identity=eventPerson(x)===eventPerson(e);
   if(identity)x.confirmedBy="fwp";
   else x.sourceConflict="FWP names differ; Southern League retained";
   // Official authoritative event minute and player; retain precise FWP plus
   // minute only when the official total minute matches.
   if(identity&&e.minute===x.minute&&e.minuteLabel?.includes("+"))x.minuteLabel=e.minuteLabel;
   continue;
  }
  if(matches.length>1)continue;
  if(category(e)==="goal"&&!canSupplementGoals)continue;
  if(category(e)==="goal"&&base.some(x=>category(x)==="goal"&&scoreKey(x)===scoreKey(e)))continue;
  const row={...e,displayId:displayKey(e,official)};
  if(!base.concat(pending).some(x=>sameIncident(x,row,official)))pending.push(row);
 }
 result.events=base.concat(pending).sort((a,b)=>b.minute-a.minute);
 result.lineups=fwp.lineups;result.fwpCheckedAt=fwp.checkedAt;result.fwpMatchId=fwp.matchId;
 return result;
}
async function fetchJSON(endpoint,key){
 const res=await fetch(API+endpoint,{headers:{"FWP-API-Key":key,"Accept":"application/json"},cache:"no-store",signal:AbortSignal.timeout(8000)});
 if(!res.ok)throw Error("FWP HTTP "+res.status);
 return res.json();
}
export async function collectFWPDetail(env,date,official,previous){
 if(!env.FWP_API_KEY)return {status:"not-configured",date,warning:"FWP_API_KEY Worker secret required"};
 if(!official||!official.id)return {status:"pending",date,warning:"Awaiting verified official fixture identity"};
 if(blocked(official.status))return {status:"inactive",date};
 let id=previous?.date===date&&previous?.officialId===official.id?previous.matchId:null;
 if(!Number.isInteger(id)){
  const league=await fetchJSON("fixtures-results.json?comp=10",env.FWP_API_KEY);
  id=discoverFWP(league,date,official);
  if(!id)return {status:"pending",date,warning:"No unique FWP match in Division One South"};
 }
 return normalizeFWP(await fetchJSON("match.json?match="+id,env.FWP_API_KEY),date,official,id);
}
