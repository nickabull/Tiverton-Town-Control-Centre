/** The screen edition is a separate native Designer issue, never a print export mode. */
export const SCREEN_WIDTH=1280, SCREEN_HEIGHT=720, SCREEN_ASPECT="screen-16x9";
const pickOrder=[
 /\b(?:front |programme )?cover\b/i,
 /\b(?:today|tivvy|matchday) in 60 (?:seconds|secs)\b/i,
 /\bleague table\b|\bstandings\b/i,
 /\btivvy at a glance\b/i,
 /\bon this day\b/i,
 /\bnext away (?:trip|match)\b/i,
 /\b(?:matchday )?(?:team ?sheet|squads?|line[ -]?ups?)\b/i
];
const excluded=/\b(?:ads?|adverts?|advertisements?|sponsors?|sponsorship|matrix|league so far|preview|review|last time out|pen pics|potted history|non.league paper|nlp|chairman|editorial|fundraising appeal)\b|opposition (?:history|player)/i;
const eligible=p=>p?.include!==false && !excluded.test(p?.name||"") && Array.isArray(p?.layers) &&
 !p.layers.some(l=>!l.hidden&&l.type==="matrix") &&
 p.layers.some(l=>!l.hidden && (["text","standings"].includes(l.type) || (l.type==="image"&&l.src))) &&
 (pickOrder.some(r=>r.test(p.name)) || p.layers.filter(l=>!l.hidden&&l.type==="text").every(l=>String(l.text||"").length<=320));
export function screenCandidates(pages){
 let n=0;
 return pages.flatMap(p=>{if(p.include===false)return [];n++;return eligible(p)?[{id:p.id,name:p.name,n,priority:pickOrder.findIndex(re=>re.test(p.name))}]:[]});
}
export function screenBackdrops(pages){
 const byRef=new Map();
 for(const p of pages)for(const l of p.layers||[]){
  // Never turn the built-in A4 map or a flattened PDF into the shared shirt.
  if(l.type!=="image"||!l.src||typeof l.id!=="string")continue;
  const name=String(l.name||"Artwork");
  if(!l.src.v3LibraryAsset&&!l.src.v3CloudAsset)continue;
  const branded=/shirt|jersey|tivvy[ -]kit|kit[ -](?:background|texture|art)/i.test(name);
  const large=Number(l.w)>=400&&Number(l.h)>=400;
  if(!branded&&(!large||!/backdrop|background|texture/i.test(name)))continue;
  const key=l.src.v3LibraryAsset||l.src.v3CloudAsset;
  const item={pageId:p.id,layerId:l.id,name:name.slice(0,100),pageName:cleanName(p.name),branded};
  if(!byRef.has(key)||(branded&&!byRef.get(key).branded))byRef.set(key,item);
 }
 return [...byRef.values()].sort((a,b)=>Number(b.branded)-Number(a.branded)).slice(0,40);
}
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const val=(l,k,d)=>Number.isFinite(Number(l[k]))?Number(l[k]):d;
function shape(id,name,x,y,w,h,fill,z){
 return {id,name,type:"shape",x,y,w,h,z,fill,style:"solid",scale:100,rotate:0,font:25,color:"#111111",transparency:0,locked:true,hidden:false,base:false};
}
function heading(name){
 return {id:"tv-title",name:"Widescreen headline",type:"text",text:name.toUpperCase(),x:62,y:40,w:1135,h:90,z:10001,font:54,weight:"700",align:"left",color:"#ffda00",transparency:0,scale:100,rotate:0,locked:false,hidden:false,base:false};
}
function cleanName(x){return String(x||"Screen slide").trim().slice(0,100)}
function place(l,s,b,{wide=false}={}){
 const fx=b.w/Math.max(1,s.w),fy=b.h/Math.max(1,s.h),scale=wide?fy:Math.min(fx,fy);
 const sx=wide?fx:scale;const sy=scale;
 const ox=wide?0:Math.max(0,(b.w-s.w*sx)/2),oy=Math.max(0,(b.h-s.h*sy)/2);
 const x=val(l,"x",0),y=val(l,"y",0),w=val(l,"w",100),h=val(l,"h",45);
 Object.assign(l,{x:Math.round(b.x+ox+(x-s.x)*sx),y:Math.round(b.y+oy+(y-s.y)*sy),
   w:Math.max(1,Math.round(w*(l.type==="image"?scale:sx))),h:Math.max(1,Math.round(h*sy))});
 if(l.type==="text")l.font=Math.max(10,Math.round(val(l,"font",24)*scale));
 if(l.strokeWidth)l.strokeWidth=Math.max(1,Math.round(val(l,"strokeWidth",1)*scale));
 return l;
}
function bounds(layers){
 const ls=layers.map(l=>({x:clamp(val(l,"x",0),0,590),y:clamp(val(l,"y",0),0,837),w:Math.max(8,val(l,"w",30)),h:Math.max(8,val(l,"h",30))}));
 const x=Math.min(...ls.map(l=>l.x)),y=Math.min(...ls.map(l=>l.y));
 return {x,y,w:Math.max(24,Math.min(595,Math.max(...ls.map(l=>l.x+l.w)))-x),h:Math.max(24,Math.min(842,Math.max(...ls.map(l=>l.y+l.h)))-y)};
}
export function translatePage(p,id,shirt=null){
 const title=cleanName(p.name),src=structuredClone(p.layers||[]);
 const reserved=new Set(["tv-base","tv-mark","tv-panel","tv-title","tv-table-part2","tv-shirt","tv-panel-right"]);
 let serial=0;
 for(const l of src){
  if(reserved.has(l.id))l.id="print-"+serial++;
  // Leave source group IDs, crops, rich text, locks and original asset references intact.
  const sameShirt=shirt&&((l.src?.v3LibraryAsset&&l.src.v3LibraryAsset===shirt.src?.v3LibraryAsset)||(l.src?.v3CloudAsset&&l.src.v3CloudAsset===shirt.src?.v3CloudAsset));
  if(!l.hidden && (sameShirt||(l.base&&l.type==="image") || (/^(?:map|paper|page|slide|full).*(?:background|backdrop)|^background$/i.test(l.name||"")&&val(l,"w",0)>510&&val(l,"h",0)>650))){
   l.hidden=true;
   l.name=String(l.name||"Print background")+" (print reference)";
  }
 }
 const table=/league table|standings|league so far|matrix/i.test(title);
 const standings=table&&src.find(l=>!l.hidden&&l.type==="standings"&&Array.isArray(l.standingsRows)&&l.standingsRows.length>=12);
 const hero=!table&&src.filter(l=>l.type==="image"&&!l.hidden&&l.src&&val(l,"w",0)*val(l,"h",0)>29500&&
  !/crest|badge|logo|sponsor|footer|brush|smudge|paint|banner|strip/i.test(l.name||"")).sort((a,b)=>val(b,"w",0)*val(b,"h",0)-val(a,"w",0)*val(a,"h",0))[0];
 for(const l of src){
  if(l.type==="text"&&String(l.text||"").replace(/[^a-z0-9]/gi,"").toLowerCase()===title.replace(/[^a-z0-9]/gi,"").toLowerCase())l.hidden=true;
 }
 if(standings){
  const rows=standings.standingsRows,half=Math.ceil(rows.length/2);
  const right=structuredClone(standings);Object.assign(standings,{x:58,y:177,w:560,h:420,standingsRows:rows.slice(0,half)});
  Object.assign(right,{id:"tv-table-part2",name:"League table · second column",x:662,y:177,w:560,h:420,standingsRows:rows.slice(half),z:val(standings,"z",1)+0.5});
  src.push(right);
  const details=src.filter(l=>!l.hidden&&l!==standings&&l!==right&&l.type==="text"&&/date|sub|competition/i.test(l.name||""));
  for(const l of src)if(l!==standings&&l!==right&&!details.includes(l))l.hidden=true;
  for(const [i,l] of details.entries())Object.assign(l,{x:63,y:137+i*20,w:1154,h:22,font:18,align:"left"});
 }
 const body=standings?[]:src.filter(l=>!l.hidden&&l!==hero);
 if(body.length){
  const ext=bounds(body);
  for(const l of body)place(l,ext,hero?{x:68,y:151,w:574,h:503}:{x:62,y:148,w:1155,h:507},{wide:true});
 }
 if(hero)Object.assign(hero,{x:668,y:124,w:550,h:545,fit:"cover"});
 // Keep source layering order and place the screen branding below the original layer stack.
 let nz=1;
 for(const l of [...src].sort((a,b)=>val(a,"z",0)-val(b,"z",0)))l.z=nz++;
 const background=shirt?{...structuredClone(shirt),id:"tv-shirt",name:"Tivvy shirt · screen background",x:0,y:0,w:1280,h:720,z:-8,fit:"cover",rotate:0,scale:100,locked:true,base:false,hidden:false}:null;
 const panels=standings?
  [shape("tv-panel","League table backing · left",48,171,580,434,"#f2f0ea",-5),shape("tv-panel-right","League table backing · right",652,171,580,434,"#f2f0ea",-5)]:
  [shape("tv-panel","Content backing panel",hero?52:46,134,hero?586:1188,522,"#f2f0ea",-5)];
 const layers=[shape("tv-base","Screen charcoal background",0,0,1280,720,"#151619",-10),
  ...(background?[background,shape("tv-mark","Dark headline strip",38,26,1200,91,"#151619",-4)]:[shape("tv-mark","Tivvy gold side rule",0,0,18,720,"#ffda00",-4)]),
  ...panels,...src,heading(title)];
 return {id,name:title,mode:"editable",include:true,sourcePageId:p.id,screenDesign:table?"standings":hero?"feature":"information",layers};
}

export function makeScreenCopy(document,{sourceIssue,sourceVersion,title,ids,uuid,backdrop=null}){
 if(document?.migrationState!=="CLOUD_EDIT_TRIAL"||document.format===SCREEN_ASPECT||!Array.isArray(document.pages))throw Error("Open a verified print issue first");
 if(!Array.isArray(ids)||ids.length<1||ids.length>12||new Set(ids).size!==ids.length)throw Error("Select 1–12 distinct screen pages");
 const byId=new Map(document.pages.map(p=>[p.id,p]));
 const options=screenBackdrops(document.pages);
 if(backdrop&&!options.some(o=>o.pageId===backdrop.pageId&&o.layerId===backdrop.layerId))throw Error("Choose an existing programme backdrop");
 const match=backdrop||options.find(x=>x.branded);
 const shirt=match&&byId.get(match.pageId)?.layers.find(x=>x.id===match.layerId);
 const pages=ids.map(i=>{const p=byId.get(i);if(!eligible(p))throw Error("That page is not available for the screen edition");return translatePage(p,"tv-"+uuid().replaceAll("-",""),shirt)});
 return {format:SCREEN_ASPECT,migrationState:"CLOUD_EDIT_TRIAL",screenSource:{id:sourceIssue,version:sourceVersion,title},
  assetSourceIssueId:document.assetSourceIssueId||document.derivedFromArchive||sourceIssue,pages};
}

export function screenPickerClient(){
 const $=x=>document.getElementById(x),params=new URLSearchParams(location.search);
 const issue=params.get("issue")||"",version=Number(params.get("version"));
 let creating=false;const status=x=>$("message").textContent=x;
 async function api(path,opt){const r=await fetch(path,opt),j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||"HTTP "+r.status);return j}
 function checked(){return [...$("choices").querySelectorAll("input:checked")].map(x=>x.value)}
 function refresh(){const count=checked().length;$("count").textContent=count+" selected";$("create").disabled=creating||!$("backdrop").value||!(count>=1&&count<=12)}
 async function init(){
  if(!/^work_[0-9a-f]{32}$/.test(issue)||!Number.isSafeInteger(version)||version<1)throw Error("Open a verified print issue from Designer.");
  $("back").href="/full-designer?issue="+encodeURIComponent(issue);
  const data=await api("/api/issues/"+issue+"/screen-candidates?version="+version);
  const priorities=new Set();const preset=new Set(data.pages.filter(p=>{if(p.priority<0||priorities.has(p.priority))return false;priorities.add(p.priority);return true}).slice(0,10).map(p=>p.id));
  for(const p of data.pages){const label=document.createElement("label"),i=document.createElement("input");i.type="checkbox";i.value=p.id;i.checked=preset.has(p.id);i.onchange=refresh;label.append(i," "+p.n+". "+p.name);$("choices").append(label)}
  $("backdrop").onchange=refresh;
  for(const [i,b] of (data.backdrops||[]).entries())$("backdrop").add(new Option(b.name+" · "+b.pageName,String(i+1)));
  const branded=(data.backdrops||[]).findIndex(b=>b.branded);
  if(branded>=0)$("backdrop").value=String(branded+1);
  status(data.title+" · print revision "+version+" · no source changes"+(data.backdrops?.length?"":" · No shirt/backdrop layer found in this revision."));refresh();
  $("create").onclick=async()=>{
   const ids=checked(),backdrop=data.backdrops?.[Number($("backdrop").value)-1];if(creating||!backdrop||!ids.length||ids.length>12)return;creating=true;
   $("create").disabled=true;status("Creating a separate editable 16:9 issue…");
   try{
    const out=await api("/api/issues/"+issue+"/screen-copy",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({version,ids,backdrop:{pageId:backdrop.pageId,layerId:backdrop.layerId}})});
    location.assign("/full-designer?issue="+encodeURIComponent(out.id));
   }catch(e){creating=false;status(e.message);refresh()}
  };
 }
 init().catch(e=>status(e.message));
}

export function screenPickerPortal(){
 const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tivvy · Screen edition</title>'+
 '<style>body{margin:40px auto;padding:0 16px;max-width:760px;background:#171719;color:#fff;font:16px Arial,sans-serif}h1,a{color:#ffda00}label{display:block;padding:8px;border-bottom:1px solid #383838}button{background:#ffda00;color:#111;border:0;padding:12px;font:inherit;font-weight:bold}button:disabled{opacity:.5}p{line-height:1.45}small{display:block;margin:12px 0}</style>'+
 '<a id="back" href="/full-designer">Back to Designer</a><h1>16:9 SCREEN EDITION</h1><p>Pick your screen pages. We’ll lay them out as an editable copy, with original artwork and native layers. The print issue stays untouched. Reviews, previews and long editorial sections are left out.</p>'+
 '<p id="message" role="status">Reading the saved print issue…</p><label>Shirt artwork for every slide <select id="backdrop"><option value="">Choose the Tivvy shirt layer…</option></select></label><div id="choices"></div><small id="count"></small><button id="create" disabled>Create editable screen copy</button><script>('+screenPickerClient.toString()+')();</script></html>';
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
}

// Patch only the authorised screen frame after loading the normal editor.
// Fail closed on upstream marker drift; never give an editing frame the wrong dimensions.
export function adaptScreenEditor(html){
 const change=(a,b)=>{
  if(html.split(a).length!==2)throw Error("Native screen editor compatibility check failed");
  html=html.replace(a,()=>b);
 };
 change("</head>","<style>.v3-standings{font-size:17px!important}.v3-standings-crest{max-width:25px;max-height:25px}</style></head>");
 change("const V3_EXPORT_ONLY=", "const DESIGN_W=1280,DESIGN_H=720; const V3_EXPORT_ONLY=");
 for(const [a,b] of [
  ["{v:595,p:0},{v:297.5,p:.5}","{v:DESIGN_W,p:0},{v:DESIGN_W/2,p:.5}"],
  ["{v:842,p:0},{v:421,p:.5}","{v:DESIGN_H,p:0},{v:DESIGN_H/2,p:.5}"],
  ["function updatePageAutomation(){","function updatePageAutomation(){ document.getElementById('pageAutomation').hidden=true; return;"],
  ["async function syncMatrix(matrix,confirmFirst){","async function syncMatrix(matrix,confirmFirst){return;"],
  ["const xs=[0,297.5,595],ys=[0,421,842]","const xs=[0,DESIGN_W/2,DESIGN_W],ys=[0,DESIGN_H/2,DESIGN_H]"],
  ["Object.assign(l,{x:0,y:0,w:595,h:842,scale:100,rotate:0,fit:'contain'})","Object.assign(l,{x:0,y:0,w:DESIGN_W,h:DESIGN_H,scale:100,rotate:0,fit:'contain'})"],
  ["(width/height)/(595/842)","(width/height)/(DESIGN_W/DESIGN_H)"],
  ["Object.assign(l,{x:0,y:0,w:595,h:842,fit:'contain'})","Object.assign(l,{x:0,y:0,w:DESIGN_W,h:DESIGN_H,fit:'contain'})"],
  ["Math.round((595-l.w)/2)","Math.round((DESIGN_W-l.w)/2)"],
  ["Math.round((842-l.h)/2)","Math.round((DESIGN_H-l.h)/2)"],
  ["Math.min(595,Number(source.x","Math.min(DESIGN_W,Number(source.x"],
  ["Math.min(842,Number(source.y","Math.min(DESIGN_H,Number(source.y"],
  ["$('paper').style.transform=","$('paper').style.width=DESIGN_W+'px';$('paper').style.height=DESIGN_H+'px';$('paper').style.transform="],
  ["(595*zoom)","(DESIGN_W*zoom)"],["(842*zoom)","(DESIGN_H*zoom)"],
  ["availableWidth/595,availableHeight/842","availableWidth/DESIGN_W,availableHeight/DESIGN_H"],
  ["zoom=1;paper.style.transform='none';","zoom=1;paper.style.transform='none';paper.style.width=DESIGN_W+'px';paper.style.height=DESIGN_H+'px';"],
  ["$('reset').onclick=()=>{if(!confirm(","$('reset').disabled=true;$('print').disabled=true;requestAnimationFrame(()=>$('zoomFit').click());$('reset').onclick=()=>{return;if(!confirm("]
 ])change(a,b);
 return html;
}
