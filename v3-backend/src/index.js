import vivCatalogueSnapshot from "../../data/flickr-gallery.json";
import britishWords from "./editorial-lexicon.generated.js";
const editorialLexicon=new Set(britishWords);
// Tivvy Programme Designer V3.2 storage API.
// This Worker must be deployed behind Cloudflare Access. The JWT is ALSO
// cryptographically verified here; an unverified identity header is never trusted.
// It is intentionally NOT called by the browser-only V3.1 application yet.
const MAX_SNAPSHOT_BYTES = 3_000_000;
// Large artwork uses a streamed single upload up to 95 MB; multipart is a future phase.
const TYPES = new Set(["image/png","image/jpeg","image/webp","image/gif","image/avif","application/pdf"]);
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const failure=(message,status=400)=>json({ok:false,error:message},status);
const uid=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
const safeId=id=>/^[a-zA-Z0-9_-]{1,90}$/.test(String(id||""));
const bytes=s=>new TextEncoder().encode(s).length;
function decodeBase64url(input){
 const str=atob(input.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(input.length/4)*4,"="));
 return Uint8Array.from(str,c=>c.charCodeAt(0));
}
async function verifiedAccessIdentity(request,env){
 const token=request.headers.get("Cf-Access-Jwt-Assertion");
 if(!token||!env.ACCESS_TEAM_DOMAIN||!env.ACCESS_AUD)return null;
 const parts=token.split(".");
 if(parts.length!==3)return null;
 let header,payload;
 try{header=JSON.parse(new TextDecoder().decode(decodeBase64url(parts[0])));payload=JSON.parse(new TextDecoder().decode(decodeBase64url(parts[1])))}catch{return null}
 if(header.alg!=="RS256"||!header.kid)return null;
 const issuer="https://"+env.ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//,"").replace(/\/$/,"");
 const clock=Math.floor(Date.now()/1000);
 if(payload.iss!==issuer||!Array.isArray(payload.aud)||!payload.aud.includes(env.ACCESS_AUD)||!Number.isFinite(payload.exp)||payload.exp<=clock||!Number.isFinite(payload.iat)||payload.iat>clock+60)return null;
 const res=await fetch(issuer+"/cdn-cgi/access/certs",{cf:{cacheTtl:300,cacheEverything:true}});
 if(!res.ok)return null;
 const keys=await res.json();
 const jwk=(keys.keys||[]).find(k=>k.kid===header.kid&&k.kty==="RSA");
 if(!jwk)return null;
 try{
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
  const signature=decodeBase64url(parts[2]);
  if(!await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,signature,new TextEncoder().encode(parts[0]+"."+parts[1])))return null;
 }catch{return null}
 if(!payload.email||typeof payload.email!=="string")return null;
 return payload.email.toLowerCase().trim();
}
async function member(env,email){
 return await env.DB.prepare("SELECT role FROM programme_members WHERE email=? AND active=1").bind(email).first();
}
function allowed(role,action){
 if(action==="read")return ["admin","editor","reviewer","viewer"].includes(role);
 if(action==="edit")return ["admin","editor"].includes(role);
 if(action==="restore")return role==="admin";
 return false;
}
function validDocument(doc){
 if(!doc||typeof doc!=="object"||Array.isArray(doc)||!Array.isArray(doc.pages)||doc.pages.length>300)return false;
 const ids=new Set();
 for(const p of doc.pages){
  if(!p||!safeId(p.id)||ids.has(p.id)||typeof p.name!=="string"||p.name.length>200)return false;
  ids.add(p.id);
  if(p.layers!==undefined&&!Array.isArray(p.layers))return false;
  if(p.layers?.length>1200)return false;
 }
 return true;
}
async function payload(request,max=MAX_SNAPSHOT_BYTES){
 const text=await request.text();
 if(bytes(text)>max)throw new Error("Payload exceeds size limit");
 return JSON.parse(text);
}
async function requireIssue(env,id){
 return await env.DB.prepare("SELECT id,title,status,current_version,created_at,updated_at FROM programme_issues WHERE id=?").bind(id).first();
}
async function readIssue(env,id){
 const issue=await requireIssue(env,id);
 if(!issue)return failure("Issue not found",404);
 const rev=await env.DB.prepare("SELECT id,version,snapshot_json,summary,actor,created_at FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,issue.current_version).first();
 if(!rev)return failure("Issue has no readable revision",500);
 return json({ok:true,issue,version:rev.version,document:JSON.parse(rev.snapshot_json)});
}
async function createIssue(env,actor,request){
 const input=await payload(request);if(!safeId(input.id)||typeof input.title!=="string"||!validDocument(input.document))return failure("Invalid issue ID/title/document");
 const text=JSON.stringify(input.document);if(bytes(text)>MAX_SNAPSHOT_BYTES)return failure("Document too large",413);
 const time=now(),revision=uid();
 try{
 await env.DB.batch([
  env.DB.prepare("INSERT INTO programme_issues(id,title,status,current_version,created_at,updated_at,created_by) VALUES (?,?, 'draft',1,?,?,?)").bind(input.id,input.title.trim().slice(0,200),time,time,actor),
  env.DB.prepare("INSERT INTO issue_revisions(id,issue_id,version,snapshot_json,summary,actor,created_at) VALUES (?,?,1,?,'Initial issue',?,?)").bind(revision,input.id,text,actor,time),
  env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,after_json,created_at) VALUES (?,?,?,?, 'issue.create',?,?)").bind(uid(),input.id,revision,actor,JSON.stringify({title:input.title}),time)
 ]);
 }catch{return failure("Issue already exists or could not be created",409)}
 return json({ok:true,id:input.id,version:1},201);
}

function safeAuditField(value){
 if(value===undefined)return null;
 // Audit meaningful attributes without copying huge private photo bytes into D1.
 // The original bytes remain in R2 and archival revisions; logs contain asset IDs.
 const sanitize=(v,depth=0)=>{
  if(typeof v==="string"){
   if(v.startsWith("data:"))return {media:"embedded-data-url",characters:v.length,mime:v.slice(0,120).split(";")[0]};
   if(v.length>1000)return {excerpt:v.slice(0,1000),truncated:true,characters:v.length};
   return v;
  }
  if(v&&typeof v==="object"){
   if(depth>3)return "[deep object]";
   if(Array.isArray(v))return {entries:v.length,sample:v.slice(0,5).map(x=>sanitize(x,depth+1))};
   return Object.fromEntries(Object.entries(v).slice(0,30).map(([k,x])=>[k,sanitize(x,depth+1)]));
  }
  return v;
 };
 return sanitize(value);
}
function detailedDocumentAudit(before,after){
 const changes=[];
 const append=(action,page,layer,field,b,a)=>{
  if(changes.length>=250)return;
  changes.push({action,page,layer,field,before:safeAuditField(b),after:safeAuditField(a)});
 };
 const oldPages=new Map((before.pages||[]).map(p=>[p.id,p]));
 for(const p of after.pages||[]){
  const old=oldPages.get(p.id);
  if(!old){append("page.create",p.id,null,null,null,{name:p.name});continue}
  oldPages.delete(p.id);
  for(const key of ["name","include","source","mode"]){
   if(JSON.stringify(old[key])!==JSON.stringify(p[key]))append("page.property.change",p.id,null,key,old[key],p[key]);
  }
  const oldLayers=new Map((old.layers||[]).map(l=>[String(l.id),l]));
  for(const layer of p.layers||[]){
   const layerId=String(layer.id);
   const prev=oldLayers.get(layerId);
   if(!prev){append("layer.create",p.id,layerId,null,null,layer);continue}
   oldLayers.delete(layerId);
   for(const key of new Set([...Object.keys(prev),...Object.keys(layer)])){
    if(key==="id")continue;
    if(JSON.stringify(prev[key])!==JSON.stringify(layer[key]))
     append("layer.property.change",p.id,layerId,key,prev[key],layer[key]);
   }
  }
  for(const removed of oldLayers.values())append("layer.delete",p.id,String(removed.id),null,removed,null);
 }
 for(const removed of oldPages.values())append("page.delete",removed.id,null,null,{name:removed.name},null);
 const olderIds=(before.pages||[]).map(x=>x.id),newIds=(after.pages||[]).map(x=>x.id);
 if(JSON.stringify(olderIds)!==JSON.stringify(newIds))append("pages.reorder",null,null,"order",olderIds,newIds);
 return changes;
}

function editorialText(t,rules=[],lexicon=null){
 const out=[],typos={"teh":"the","recieve":"receive","recieved":"received","recieving":"receiving","seperate":"separate","seperately":"separately","definately":"definitely","occured":"occurred","untill":"until","alot":"a lot","accomodation":"accommodation","acheive":"achieve","beleive":"believe","begining":"beginning","commited":"committed","embarass":"embarrass","enviroment":"environment","goverment":"government","happend":"happened","immediatly":"immediately","independant":"independent","knowlege":"knowledge","maintainance":"maintenance","neccessary":"necessary","noticable":"noticeable","occassion":"occasion","oportunity":"opportunity","oppurtunity":"opportunity","posession":"possession","prefered":"preferred","publically":"publicly","recomend":"recommend","refered":"referred","remeber":"remember","succesful":"successful","tommorow":"tomorrow","truely":"truly","wierd":"weird","writting":"writing","midfeilder":"midfielder","assit":"assist","goalkeepr":"goalkeeper","subsitute":"substitute","substitue":"substitute","attendence":"attendance","penatly":"penalty","solictors":"solicitors","commercail":"commercial"},names={"Louis Slough":"Louie Slough","Lewis Slough":"Louie Slough","Arron Wellington":"Aaron Wellington","Lewis Jagger Cane":"Louis Jagger Cane","Louie Jagger Cane":"Louis Jagger Cane","Josh Bisset":"Josh Bissett","Josh Bissette":"Josh Bissett","Corey Korner":"Corey Koerner","Corey Keorner":"Corey Koerner","Caleb Price Hall":"Caleb Pryce-Hall","Caleb Pryce Hall":"Caleb Pryce-Hall"};
 for(const r of rules){if(r.kind==="name"&&r.term!=="__proto__")names[r.term]=r.replacement}
 const flag=(m,n,kind)=>{if(!rules.some(r=>r.kind==="accept"&&r.term===m[0]&&r.replacement===kind))out.push({word:m[0],note:n,kind,offset:m.index})};
 for(const m of t.matchAll(/\b([a-z]{2,})(?:\s+\1)+\b/gi))flag(m,"Repeated word","repeat");
 for(const m of t.matchAll(/\b[a-z]+\b/gi)){const v=Object.prototype.hasOwnProperty.call(typos,m[0].toLowerCase())?typos[m[0].toLowerCase()]:null;if(v)flag(m,"Possible spelling: "+v,"spelling")}
 for(const [bad,good] of Object.entries(names)){const re=new RegExp("\\b"+bad.replace(/[.*+?^$(){}|[\]\\]/g,"\\$&")+"\\b","gi");for(const m of t.matchAll(re))flag(m,"Check approved name: "+good,"name")}
 for(const m of t.matchAll(/ {2,}/g))flag(m,"Extra spaces in text","spacing");
 for(const m of t.matchAll(/[ \t]+[,;:!?]/g))flag(m,"Space before punctuation","spacing");
 
 const approved=new Set("tivvy tiverton supermarine swindon louie slough louis jagger cane koita koerner bisse tt bissett pryce hall kennell wellington keates asa grubb inkberrow hartpury mel ksham melksham larkhall paulton westbury exmouth dorchester weymouth willand bideford barnstaple f almouth falmouth shaftesbury slimbridge worcester portland tivvyarchive pitch ing pitching blackwell slee viv curtis darren holmes footballwebpages matchday matchdays kickoffs kickoff goalkeeping goalscorer goalscorers centreback centrebacks squad matchreport sponsorship".split(" ").filter(w=>w.length>2));
 if(lexicon?.size)for(const m of t.matchAll(/\b[a-z]{4,}(?:['’][a-z]+)?\b/gi)){const word=m[0],lower=word.toLowerCase().replace(/’/g,"'"),base=lower.replace(/'s$/,"");if(approved.has(base)||lexicon.has(lower)||lexicon.has(base)||out.some(f=>f.offset<=m.index&&f.offset+f.word.length>=m.index+word.length))continue;flag(m,"Not in British English dictionary · check spelling or approve terminology","dictionary")}
 return out;
}

async function editorialTables(env){
 await env.DB.batch([
 env.DB.prepare("CREATE TABLE IF NOT EXISTS editorial_dictionary (kind TEXT NOT NULL,term TEXT NOT NULL,replacement TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(kind,term,replacement))"),
 env.DB.prepare("CREATE TABLE IF NOT EXISTS editorial_overrides (issue_id TEXT NOT NULL,fingerprint TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(issue_id,fingerprint))")
 ]);
}
async function editorialRules(env){await editorialTables(env);return (await env.DB.prepare("SELECT kind,term,replacement FROM editorial_dictionary ORDER BY created_at").all()).results}
async function editorialReview(env,id,version){
 const issue=await requireIssue(env,id);if(!issue||issue.current_version!==version)return null;
 const rev=await env.DB.prepare("SELECT snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,version).first();if(!rev)return null;
 const rules=await editorialRules(env),overrides=new Set((await env.DB.prepare("SELECT fingerprint FROM editorial_overrides WHERE issue_id=?").bind(id).all()).results.map(x=>x.fingerprint));
 const findings=[];let number=0;
 for(const p of JSON.parse(rev.snapshot_json).pages){if(p.include===false)continue;number++;for(const l of p.layers||[]){if(l.type!=="text"||l.hidden||typeof l.text!=="string")continue;
 for(const f of editorialText(l.text,rules,editorialLexicon)){const raw=JSON.stringify([p.id,l.id,l.text,f.kind,f.word,f.offset,f.note]);const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));const fingerprint=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");findings.push({...f,fingerprint,overridden:overrides.has(fingerprint),blocking:f.kind!=="spacing",pageId:p.id,pageName:p.name,pageNumber:number,layerId:l.id,layer:l.name||l.id})}}}
 const current=await requireIssue(env,id);if(current?.current_version!==version)return null;
 return {ok:true,version,rules,findings,blocking:findings.filter(f=>f.blocking&&!f.overridden).length};
}
async function editorialAction(env,actor,id,request){
 const input=await payload(request,8000);const review=await editorialReview(env,id,Number(input.version));if(!review)return failure("Cloud revision changed; reopen review",409);
 const reason=String(input.reason||"").trim().slice(0,500);if(!reason)return failure("A reason is required");
 if(input.action==="add-name"){const term=String(input.term||"").trim(),replacement=String(input.replacement||"").trim();if(!/^[a-zA-Z][a-zA-Z .\u0027’-]{2,99}$/.test(term)||!/^[a-zA-Z][a-zA-Z .\u0027’-]{2,99}$/.test(replacement)||term.toLowerCase()===replacement.toLowerCase()||!term.includes(" ")||!replacement.includes(" "))return failure("Enter two different full names");await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO editorial_dictionary(kind,term,replacement,actor,created_at) VALUES ('name',?,?,?,?)").bind(term,replacement,actor,now()),env.DB.prepare("INSERT INTO activity_events(id,issue_id,actor,action,detail_json,created_at) VALUES (?,?,?,'editorial.dictionary.add',?,?)").bind(uid(),id,actor,JSON.stringify({term,replacement,reason}),now())]);return json({ok:true})}
 const f=review.findings.find(x=>x.fingerprint===input.fingerprint);if(!f)return failure("Finding no longer exists",409);
 if(input.action==="override"){
 await env.DB.prepare("INSERT OR IGNORE INTO editorial_overrides(issue_id,fingerprint,actor,reason,created_at) VALUES (?,?,?,?,?)").bind(id,f.fingerprint,actor,reason,now()).run();
 }else if(input.action==="remember"){
 if(f.kind==="repeat"||f.kind==="spacing")return failure("Only spelling or name wording may be remembered");
 await env.DB.prepare("INSERT OR IGNORE INTO editorial_dictionary(kind,term,replacement,actor,created_at) VALUES ('accept',?,?,?,?)").bind(f.word,f.kind,actor,now()).run();
 }else return failure("Unknown editorial action");
 await env.DB.prepare("INSERT INTO activity_events(id,issue_id,actor,action,target_page_id,target_layer_id,detail_json,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(uid(),id,actor,"editorial."+input.action,f.pageId,f.layerId,JSON.stringify({fingerprint:f.fingerprint,word:f.word,reason,version:review.version}),now()).run();
 return json({ok:true});
}

async function saveIssue(env,actor,issueId,request){
 const input=await payload(request);
 if(!Number.isSafeInteger(input.expected_version)||input.expected_version<1||!validDocument(input.document))return failure("Expected version and valid page document required");
 const serialized=JSON.stringify(input.document);
 if(bytes(serialized)>MAX_SNAPSHOT_BYTES)return failure("Document exceeds 3MB limit",413);
 const expected=input.expected_version,ver=expected+1,time=now(),rev=uid(),event=uid();
 const summary=String(input.summary||"Save programme").slice(0,300),targetPage=typeof input.page_id==="string"?input.page_id:null,targetLayer=typeof input.layer_id==="string"?input.layer_id:null;
 const previous=await env.DB.prepare("SELECT snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(issueId,expected).first();
 if(!previous)return failure("Expected issue revision not found",409);
 const changes=detailedDocumentAudit(JSON.parse(previous.snapshot_json),input.document);
 // All statements are one atomic D1 batch. Each insert is conditional on
 // the expected issue version. No stale writer can overwrite newer data.
 await env.DB.batch([
  env.DB.prepare("INSERT INTO issue_revisions(id,issue_id,version,snapshot_json,summary,actor,created_at) SELECT ?,id,?,?,?, ?,? FROM programme_issues WHERE id=? AND current_version=?").bind(rev,ver,serialized,summary,actor,time,issueId,expected),
  env.DB.prepare("UPDATE programme_issues SET current_version=?,updated_at=? WHERE id=? AND current_version=? AND EXISTS(SELECT 1 FROM issue_revisions WHERE id=?)").bind(ver,time,issueId,expected,rev),
  env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,target_page_id,target_layer_id,detail_json,created_at) SELECT ?,?,?,?,?,?,?,?,? FROM issue_revisions WHERE id=?").bind(event,issueId,rev,actor,"issue.save",targetPage,targetLayer,JSON.stringify({summary,from_version:expected,to_version:ver,field_changes:changes.length,max_logged:250}),time,rev),
  ...changes.map(c=>env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,target_page_id,target_layer_id,before_json,after_json,detail_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,? FROM issue_revisions WHERE id=?")
   .bind(uid(),issueId,rev,actor,c.action,c.page,c.layer,c.before===null?null:JSON.stringify(c.before),c.after===null?null:JSON.stringify(c.after),JSON.stringify({field:c.field,from_version:expected,to_version:ver}),time,rev))
 ]);
 const ownRevision=await env.DB.prepare("SELECT id FROM issue_revisions WHERE id=? AND issue_id=?").bind(rev,issueId).first();
 const check=await env.DB.prepare("SELECT current_version FROM programme_issues WHERE id=?").bind(issueId).first();
 if(!check)return failure("Issue not found",404);
 if(!ownRevision)return json({ok:false,error:"Version conflict: another editor saved newer changes",current_version:check.current_version},409);
 return json({ok:true,id:issueId,version:ver,revision_id:rev,saved_at:time});
}
async function restoreIssue(env,actor,id,version,request){
 if(!Number.isSafeInteger(version)||version<1)return failure("Invalid restore version");
 const input=await payload(request);if(!Number.isSafeInteger(input.expected_version)||input.expected_version<1)return failure("Expected current version required");
 const previous=await env.DB.prepare("SELECT snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,version).first();
 if(!previous)return failure("Requested revision not found",404);
 const current=await requireIssue(env,id);
 if(!current)return failure("Issue not found",404);
 if(current.current_version!==input.expected_version)return json({ok:false,error:"Version conflict",current_version:current.current_version},409);
 const synthetic=new Request(request.url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expected_version:input.expected_version,document:JSON.parse(previous.snapshot_json),summary:"Restore revision "+version})});
 return await saveIssue(env,actor,id,synthetic);
}
async function uploadAsset(env,actor,id,request){
  // Original bytes are streamed directly to R2: no re-encoding, resizing,
  // lossy compression or in-memory buffering of large photographs.
  // Free/Pro Cloudflare HTTP request-body caps are 100 MB; reserve headroom.
  const MAX_STREAMED_ASSET_BYTES = 95_000_000;
  const mime=(request.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
  if(!TYPES.has(mime))return failure("Unsupported asset MIME type",415);
  const declaredSize=Number(request.headers.get("content-length"));
  if(!Number.isSafeInteger(declaredSize)||declaredSize<=0)
    return failure("A positive Content-Length is required for streamed artwork uploads",411);
  if(declaredSize>MAX_STREAMED_ASSET_BYTES)
    return failure("Single-upload limit is 95 MB; larger original files need multipart upload",413);
  if(!request.body)return failure("Missing upload body",400);
  const filename=(request.headers.get("x-file-name")||"uploaded-file").replace(/[\r\n\\/]/g,"_").slice(0,160);
  const assetId=uid(),key=id+"/"+assetId,time=now();
  const object=await env.ASSETS.put(key,request.body,{
    httpMetadata:{contentType:mime},
    customMetadata:{uploadedBy:actor,originalFilename:filename}
  });
  if(!object)return failure("R2 did not confirm object storage",500);
  if(object.size!==declaredSize){
    await env.ASSETS.delete(key);
    return failure("Uploaded byte count differed from declared size; no asset was retained",422);
  }
  try{
    await env.DB.batch([
      env.DB.prepare("INSERT INTO programme_assets(id,issue_id,r2_key,original_filename,mime_type,byte_size,uploaded_by,uploaded_at) VALUES (?,?,?,?,?,?,?,?)").bind(assetId,id,key,filename,mime,object.size,actor,time),
      env.DB.prepare("INSERT INTO activity_events(id,issue_id,actor,action,detail_json,created_at) VALUES (?,?,?,'asset.upload',?,?)").bind(uid(),id,actor,JSON.stringify({assetId,filename,mime,size:object.size}),time)
    ]);
  }catch(e){await env.ASSETS.delete(key);throw e}
  return json({ok:true,asset_id:assetId,mime_type:mime,byte_size:object.size},201);
}
// Cache only immutable ID-addressed original images requested by our own
// editor as image subresources. Verification/download requests and all
// mutable document/reference metadata remain no-store.
function isEditorImageRequest(request){
 return request.headers.get("sec-fetch-dest")==="image"&&request.headers.get("sec-fetch-site")==="same-origin";
}
function artworkReadHeaders(mime,cacheImage=false){
 return {"content-type":mime,"cache-control":cacheImage&&String(mime).startsWith("image/")?"private, max-age=300, must-revalidate":"private, no-store","vary":"Cookie, Sec-Fetch-Dest, Sec-Fetch-Site","x-content-type-options":"nosniff","content-disposition":"inline"};
}
async function getAsset(env,id,assetId,cacheImage=false){
 const asset=await env.DB.prepare("SELECT * FROM programme_assets WHERE id=? AND issue_id=?").bind(assetId,id).first();
 if(!asset)return failure("Asset not found",404);
 const result=await env.ASSETS.get(asset.r2_key);if(!result)return failure("Stored object missing",404);
 return new Response(result.body,{headers:artworkReadHeaders(asset.mime_type,cacheImage)});
}


// Shared original-artwork library. Files stay in private R2; only metadata goes to D1.
// Idempotent schema bootstrap is required because the existing CI token has only
// Workers Scripts:Edit (not the D1 admin permission to apply remote SQL migrations).
async function ensureAssetLibrary(env){
 await env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS asset_library (id TEXT PRIMARY KEY,r2_key TEXT NOT NULL UNIQUE,original_filename TEXT NOT NULL,title TEXT NOT NULL DEFAULT '',description TEXT NOT NULL DEFAULT '',tags_json TEXT NOT NULL DEFAULT '[]',category TEXT NOT NULL DEFAULT '',credit TEXT NOT NULL DEFAULT '',mime_type TEXT NOT NULL,byte_size INTEGER NOT NULL,sha256 TEXT,created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_by TEXT NOT NULL,updated_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','trash','purging')),trashed_at TEXT,purge_after TEXT,trashed_by TEXT,deleted_at TEXT)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_asset_library_status ON asset_library(status,updated_at DESC)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_asset_library_trash ON asset_library(status,purge_after)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS asset_library_events (id TEXT PRIMARY KEY,asset_id TEXT NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,before_json TEXT,after_json TEXT,detail_json TEXT,created_at TEXT NOT NULL)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_asset_events_id_time ON asset_library_events(asset_id,created_at DESC)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_asset_events_time ON asset_library_events(created_at DESC)")
 ]);
}
function assetSummary(item){
 const {id,original_filename,title,description,tags_json,category,credit,mime_type,byte_size,sha256,created_by,created_at,updated_by,updated_at,status,trashed_at,purge_after,trashed_by}=item;
 let tags;try{tags=JSON.parse(tags_json)}catch{tags=[]}
 return {id,original_filename,title,description,tags,category,credit,mime_type,byte_size,sha256,created_by,created_at,updated_by,updated_at,status,trashed_at,purge_after,trashed_by};
}
function libraryEvent(env,id,actor,action,before,after,detail={}){
 return env.DB.prepare("INSERT INTO asset_library_events(id,asset_id,actor,action,before_json,after_json,detail_json,created_at) VALUES(?,?,?,?,?,?,?,?)")
 .bind(uid(),id,actor,action,before?JSON.stringify(before):null,after?JSON.stringify(after):null,JSON.stringify(detail),now());
}
async function listLibrary(env,url){
 await ensureAssetLibrary(env);
 const query=String(url.searchParams.get("q")||"").trim().slice(0,120);
 const status=url.searchParams.get("status")==="trash"?"trash":"active";
 const term="%"+query.replace(/[%_\\]/g,ch=>"\\"+ch)+"%";
 const result=await env.DB.prepare("SELECT * FROM asset_library WHERE status=? AND (original_filename LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR credit LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT 200")
 .bind(status,term,term,term,term,term,term).all();
 return json({ok:true,items:(result.results||[]).map(assetSummary),query,status});
}
async function uploadLibraryAsset(env,actor,request){
 await ensureAssetLibrary(env);
 const MAX_BYTES=95_000_000;
 const mime=(request.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
 if(!TYPES.has(mime))return failure("Unsupported original artwork type",415);
 const size=Number(request.headers.get("content-length"));
 if(!Number.isSafeInteger(size)||size<1)return failure("Content-Length required for original artwork",411);
 if(size>MAX_BYTES)return failure("Use multipart for originals over 95 MB; the file was not altered",413);
 if(!request.body)return failure("Missing original artwork body",400);
 const filename=(request.headers.get("x-file-name")||"Untitled original").replace(/[\r\n\\/]/g,"_").slice(0,160);
 const checksum=(request.headers.get("x-original-sha256")||"").trim().toLowerCase();
 if(checksum&&!/^[0-9a-f]{64}$/.test(checksum))return failure("Invalid SHA-256 metadata",400);
 const id=uid(),key="library/"+id,t=now();
 const object=await env.ASSETS.put(key,request.body,{httpMetadata:{contentType:mime},customMetadata:{uploadedBy:actor,originalFilename:filename}});
 if(!object||object.size!==size){await env.ASSETS.delete(key);return failure("Original byte count mismatch; upload rejected",422)}
 const title=filename.slice(0,160);
 try{
  await env.DB.batch([
   env.DB.prepare("INSERT INTO asset_library(id,r2_key,original_filename,title,mime_type,byte_size,sha256,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(id,key,filename,title,mime,object.size,checksum||null,actor,t,actor,t),
   libraryEvent(env,id,actor,"asset.upload",null,{original_filename:filename,title,mime_type:mime,byte_size:object.size,sha256:checksum||null},{source:"original bytes; no processing"})
  ]);
 }catch(e){await env.ASSETS.delete(key);throw e}
 return json({ok:true,id,byte_size:object.size,mime_type:mime},201);
}
async function libraryDetail(env,id){
 await ensureAssetLibrary(env);
 const item=await env.DB.prepare("SELECT * FROM asset_library WHERE id=?").bind(id).first();
 return item?item:null;
}
async function libraryOriginal(env,id,cacheImage=false){
 const item=await libraryDetail(env,id);
 if(!item||!["active","trash"].includes(item.status))return failure("Artwork unavailable",404);
 const object=await env.ASSETS.get(item.r2_key);
 if(!object)return failure("Original bytes not found",404);
 return new Response(object.body,{headers:artworkReadHeaders(item.mime_type,cacheImage&&item.status==="active")});
}
async function updateLibraryAsset(env,actor,id,request){
 const item=await libraryDetail(env,id);
 if(!item)return failure("Artwork not found",404);
 const body=await payload(request,32_000);
 const action=String(body.action||"metadata");
 const before=assetSummary(item);
 if(action==="metadata"){
  if(item.status!=="active")return failure("Restore asset before editing metadata",409);
  const title=String(body.title??item.title).trim().slice(0,160);
  const description=String(body.description??item.description).slice(0,1500);
  const category=String(body.category??item.category).slice(0,80);
  const credit=String(body.credit??item.credit).slice(0,160);
  const rawTags=Array.isArray(body.tags)?body.tags:before.tags;
  const tags=[...new Set(rawTags.filter(x=>typeof x==="string").map(x=>x.trim().slice(0,50)).filter(Boolean))].slice(0,40);
  const after={...before,title,description,category,credit,tags,updated_by:actor,updated_at:now()};
  await env.DB.batch([
   env.DB.prepare("UPDATE asset_library SET title=?,description=?,category=?,credit=?,tags_json=?,updated_by=?,updated_at=? WHERE id=? AND status='active'").bind(title,description,category,credit,JSON.stringify(tags),actor,after.updated_at,id),
   libraryEvent(env,id,actor,"asset.metadata.update",before,after)
  ]);
  return json({ok:true,item:after});
 }
 if(action==="trash"){
  if(item.status!=="active")return failure("Only active originals can be moved to trash",409);
  const t=now(),purgeAfter=new Date(Date.now()+90*86400000).toISOString();
  const after={...before,status:"trash",trashed_at:t,purge_after:purgeAfter,trashed_by:actor,updated_by:actor,updated_at:t};
  await env.DB.batch([
   env.DB.prepare("UPDATE asset_library SET status='trash',trashed_at=?,purge_after=?,trashed_by=?,updated_by=?,updated_at=? WHERE id=? AND status='active'").bind(t,purgeAfter,actor,actor,t,id),
   libraryEvent(env,id,actor,"asset.trash",before,after,{retentionDays:90})
  ]);
  return json({ok:true,item:after});
 }
 if(action==="restore"){
  if(item.status!=="trash")return failure("Artwork is not in trash",409);
  if(item.purge_after<=now())return failure("The 90-day recovery period has expired",410);
  const t=now();
  const after={...before,status:"active",trashed_at:null,purge_after:null,trashed_by:null,updated_by:actor,updated_at:t};
  await env.DB.batch([
   env.DB.prepare("UPDATE asset_library SET status='active',trashed_at=NULL,purge_after=NULL,trashed_by=NULL,updated_by=?,updated_at=? WHERE id=? AND status='trash' AND purge_after>?").bind(actor,t,id,t),
   libraryEvent(env,id,actor,"asset.restore",before,after)
  ]);
  return json({ok:true,item:after});
 }
 return failure("Unknown library action",400);
}
async function libraryAudit(env,url){
 await ensureAssetLibrary(env);
 const id=url.searchParams.get("asset");
 const limit=Math.min(500,Math.max(1,Number(url.searchParams.get("limit"))||200));
 const query=id&&/^[a-f0-9-]{36}$/.test(id)?"SELECT * FROM asset_library_events WHERE asset_id=? ORDER BY created_at DESC LIMIT ?":"SELECT * FROM asset_library_events ORDER BY created_at DESC LIMIT ?";
 const result=id&&/^[a-f0-9-]{36}$/.test(id)?await env.DB.prepare(query).bind(id,limit).all():await env.DB.prepare(query).bind(limit).all();
 return json({ok:true,events:result.results||[]});
}
// Delete only expired, unreferenced files. A historical issue revision referencing
// the artwork protects it from irreversible deletion, even after 90 days.
async function purgeExpiredLibrary(env){
 await ensureAssetLibrary(env);
 const expired=await env.DB.prepare("SELECT * FROM asset_library WHERE status='trash' AND purge_after<=? ORDER BY purge_after ASC LIMIT 20").bind(now()).all();
 for(const item of expired.results||[]){
  const used=await env.DB.prepare("SELECT 1 AS used FROM issue_revisions WHERE instr(snapshot_json, ?) > 0 LIMIT 1").bind(item.id).first();
  if(used)continue;
  const t=now();
  await env.DB.batch([
   env.DB.prepare("UPDATE asset_library SET status='purging',deleted_at=?,updated_at=? WHERE id=? AND status='trash' AND purge_after<=?").bind(t,t,item.id,t),
   libraryEvent(env,item.id,"system:retention","asset.purge.begin",assetSummary(item),null,{retentionDays:90})
  ]);
  // Restore and purge may race. Only delete when the DB still records purging.
  const still=await env.DB.prepare("SELECT status FROM asset_library WHERE id=?").bind(item.id).first();
  if(still?.status!=="purging")continue;
  await env.ASSETS.delete(item.r2_key);
  await env.DB.batch([
   env.DB.prepare("DELETE FROM asset_library WHERE id=? AND status='purging'").bind(item.id),
   libraryEvent(env,item.id,"system:retention","asset.purge.complete",null,null,{originalFilename:item.original_filename,expiredAt:item.purge_after})
  ]);
 }
}

async function globalActivity(env,url){
 await ensureAssetLibrary(env);
 const limit=Math.min(300,Math.max(1,Number(url.searchParams.get("limit"))||200));
 const offset=Math.min(1000000,Math.max(0,Number(url.searchParams.get("offset"))||0));
 const sql="SELECT 'programme' AS kind,id,issue_id,NULL AS asset_id,actor,action,target_page_id,target_layer_id,before_json,after_json,detail_json,created_at FROM activity_events UNION ALL SELECT 'artwork' AS kind,id,NULL AS issue_id,asset_id,actor,action,NULL AS target_page_id,NULL AS target_layer_id,before_json,after_json,detail_json,created_at FROM asset_library_events ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?";
 const result=await env.DB.prepare(sql).bind(limit,offset).all();
 const events=result.results||[];
 return json({ok:true,events,offset,next_offset:offset+events.length,has_more:events.length===limit});
}
async function appendAuditNote(env,actor,request){
 const data=await payload(request,20000);
 const note=String(data.text||"").trim().slice(0,8000);
 const issueId=String(data.issue_id||"").trim();
 if(note.length<2)return failure("A meaningful note is required",400);
 if(!safeId(issueId)||!await requireIssue(env,issueId))return failure("Select a valid issue",400);
 const time=now(),event=uid();
 await env.DB.prepare("INSERT INTO activity_events(id,issue_id,actor,action,detail_json,created_at) VALUES(?,?,?,'project.note',?,?)").bind(event,issueId,actor,JSON.stringify({text:note,source:"authenticated user note"}),time).run();
 return json({ok:true,id:event,created_at:time,actor});
}



async function enqueuePageRequest(env,actor,id,request){
 const input=await payload(request,12000);
 const version=input.version,pageId=String(input.page_id||""),text=String(input.text||"").trim();
 const requestId=String(input.request_id||"");
 if(!Number.isInteger(version)||version<1||!safeId(pageId)||!/^[0-9a-f-]{36}$/.test(requestId)||text.length<2||text.length>2000)return failure("Specify a valid page, verified revision and request",400);
 const prior=await env.DB.prepare("SELECT issue_id,target_page_id,actor,detail_json FROM activity_events WHERE id=? AND action='page.request'").bind(requestId).first();
 if(prior){
  let details={};try{details=JSON.parse(prior.detail_json)}catch{}
  if(prior.issue_id===id&&prior.target_page_id===pageId&&prior.actor===actor&&details.version===version&&details.text===text){const receipt=await requestReceipt(env,id,requestId,actor);return json(receipt?{ok:true,...receipt,duplicate:true}:{ok:true,id:requestId,status:"queued",duplicate:true})}
  return failure("Request ID is already in use",409);
 }
 const issue=await requireIssue(env,id);
 if(!issue||!id.startsWith("work_")||issue.status!=="draft")return failure("Select an editable working programme",400);
 if(issue.current_version!==version)return failure("Cloud revision changed; reload the page before queueing",409);
 const rev=await env.DB.prepare("SELECT id,snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,version).first();
 const page=rev&&JSON.parse(rev.snapshot_json).pages.find(p=>p.id===pageId);
 if(!page)return failure("Selected page does not belong to the verified revision",400);
 const detail=JSON.stringify({text,version,page_name:String(page.name||"Untitled").slice(0,160),status:"queued",dispatch:"not_connected"});
 const result=await env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,target_page_id,detail_json,created_at) SELECT ?,?,?,?,'page.request',?,?,? FROM programme_issues WHERE id=? AND current_version=?").bind(requestId,id,rev.id,actor,pageId,detail,now(),id,version).run();
 if(result.meta?.changes!==1)return failure("Cloud revision changed; request was not queued",409);
 return json({ok:true,id:requestId,status:"queued",dispatch:"not_connected"},201);
}
// The first executable request type is deliberately narrow: a known cover
// footer alignment. Other natural-language requests remain queued for review.
const COVER_FOOTER_REQUEST=/^(?:(?:can|could|would) you )?(?:please )?(?:centre|center) the three lines(?: of text)? at the bottom[.!?]?$/i;
function footerAlignment(doc,pageId){
 const cover=doc.pages.find(p=>p.include!==false);
 if(!cover||cover.id!==pageId||pageId!=="issue-20261114-p01"||cover.locked||cover.signedOff||cover.automationProtected)throw Error("This command is only available on the editable standard cover.");
 const rules=[/^TIVERTON TOWN V .+$/i,/^SOUTHERN LEAGUE DIVISION ONE SOUTH$/i,/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]* \d{1,2}.*\bKO\b.*\bStadium$/i];
 const layers=rules.map(re=>{
  const found=(cover.layers||[]).filter(l=>l.type==="text"&&typeof l.text==="string"&&re.test(l.text.trim()));
  if(found.length!==1||found[0].hidden||found[0].locked||found[0].automationProtected||!Number.isFinite(found[0].x)||!Number.isFinite(found[0].w)||found[0].w<=0||/(?:text-align\s*:|\balign\s*=)/i.test(found[0].richHtml||""))throw Error("Cover footer not safely identifiable. Manual review needed.");
  return found[0];
 });
 if(new Set(layers.map(l=>l.id)).size!==3||layers.some(l=>Math.abs(l.x-layers[0].x)>0.01||Math.abs(l.w-layers[0].w)>0.01)||Math.abs(layers[0].x+layers[0].w/2-297.5)>1||layers.some(l=>!Number.isFinite(l.y)||l.y<650))throw Error("Cover footer frames differ. Manual review needed.");
 return layers.map(l=>({id:l.id,before:l.align,after:"center"}));
}
async function requestReceipt(env,id,requestId,actor){
 const result=await env.DB.prepare("SELECT detail_json FROM activity_events WHERE id=? AND issue_id=? AND actor=? AND action='page.request.applied'").bind(requestId+":applied",id,actor).first();
 return result?JSON.parse(result.detail_json):null;
}
async function listPageRequests(env,id,actor){
 const issue=await requireIssue(env,id);if(!issue)return failure("Issue not found",404);
 const rows=await env.DB.prepare("SELECT q.id,q.issue_id,q.target_page_id,q.actor,q.detail_json,q.created_at,a.detail_json AS receipt_json FROM activity_events q LEFT JOIN activity_events a ON a.id=q.id||':applied' AND a.issue_id=q.issue_id AND a.actor=q.actor AND a.action='page.request.applied' WHERE q.issue_id=? AND q.actor=? AND q.action='page.request' ORDER BY q.created_at DESC LIMIT 100").bind(id,actor).all();
 const requests= [];
 for(const row of rows.results||[]){
  const detail=JSON.parse(row.detail_json),receipt=row.receipt_json?JSON.parse(row.receipt_json):null;
  requests.push({id:row.id,issue_id:row.issue_id,page_id:row.target_page_id,created_at:row.created_at,...detail,status:receipt?"applied":issue.current_version!==detail.version?"review": "queued",supported:COVER_FOOTER_REQUEST.test(detail.text),receipt});
 }
 return json({ok:true,requests});
}
// A future assistant poll reads only its authenticated owner's current,
 // unanswered requests. It never exposes programme snapshots or other editors.
async function pendingPageRequests(env,actor){
 const rows=await env.DB.prepare("SELECT q.id,q.issue_id,q.target_page_id,q.detail_json,q.created_at,p.title,p.current_version FROM activity_events q JOIN programme_issues p ON p.id=q.issue_id LEFT JOIN activity_events a ON a.id=q.id||':applied' AND a.issue_id=q.issue_id AND a.actor=q.actor AND a.action='page.request.applied' WHERE q.actor=? AND q.action='page.request' AND p.status='draft' AND substr(p.id,1,5)='work_' AND a.id IS NULL AND json_extract(q.detail_json,'$.version')=p.current_version ORDER BY q.created_at ASC LIMIT 30").bind(actor).all();
 return json({ok:true,requests:(rows.results||[]).map(row=>{const d=JSON.parse(row.detail_json);return {id:row.id,issue_id:row.issue_id,issue_title:row.title,page_id:row.target_page_id,page_name:d.page_name,version:d.version,text:d.text,created_at:row.created_at,supported:COVER_FOOTER_REQUEST.test(d.text)}})});
}
async function applyPageRequest(env,actor,id,requestId){
 if(!/^[0-9a-f-]{36}$/.test(requestId))return failure("Invalid request identifier",400);
 const queued=await env.DB.prepare("SELECT id,target_page_id,detail_json,revision_id FROM activity_events WHERE id=? AND issue_id=? AND actor=? AND action='page.request'").bind(requestId,id,actor).first();
 if(!queued)return failure("Your request was not found",404);
 const existing=await requestReceipt(env,id,requestId,actor);
 if(existing)return json({ok:true,...existing,duplicate:true});
 const detail=JSON.parse(queued.detail_json);
 if(!COVER_FOOTER_REQUEST.test(detail.text))return failure("This request is awaiting manual review. No changes made.",400);
 const issue=await requireIssue(env,id);
 if(!issue||!id.startsWith("work_")||issue.status!=="draft"||issue.current_version!==detail.version)return failure("Cloud revision changed; request needs review against the new version.",409);
 const previous=await env.DB.prepare("SELECT id,snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,detail.version).first();
 if(!previous||previous.id!==queued.revision_id)return failure("Request revision cannot be verified.",409);
 const doc=JSON.parse(previous.snapshot_json);
 let plan;try{plan=footerAlignment(doc,queued.target_page_id)}catch(e){return failure(e.message,409)}
 const page=doc.pages.find(p=>p.id===queued.target_page_id),changes=plan.filter(x=>x.before!==x.after);
 for(const c of changes)page.layers.find(l=>l.id===c.id).align=c.after;
 const time=now(),rev=changes.length?uid():previous.id,version=detail.version+(changes.length?1:0),event=requestId+":applied";
 const receipt={id:requestId,status:"applied",issue_id:id,page_id:queued.target_page_id,page_name:detail.page_name,version,revision_id:rev,changes:changes.length,layer_ids:plan.map(x=>x.id)};
 const batch=[];
 if(changes.length){
  const serialized=JSON.stringify(doc);if(bytes(serialized)>MAX_SNAPSHOT_BYTES)return failure("Document size limit",413);
  batch.push(env.DB.prepare("INSERT INTO issue_revisions(id,issue_id,version,snapshot_json,summary,actor,created_at) SELECT ?,id,?,?,?,?,? FROM programme_issues WHERE id=? AND current_version=? AND NOT EXISTS(SELECT 1 FROM activity_events WHERE id=?)").bind(rev,version,serialized,"Ask Tivvy: centre cover footer",actor,time,id,detail.version,event));
  batch.push(env.DB.prepare("UPDATE programme_issues SET current_version=?,updated_at=? WHERE id=? AND current_version=? AND EXISTS(SELECT 1 FROM issue_revisions WHERE id=?)").bind(version,time,id,detail.version,rev));
  batch.push(env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,target_page_id,detail_json,created_at) SELECT ?,?,?,?,'page.request.applied',?,?,? FROM issue_revisions WHERE id=?").bind(event,id,rev,actor,queued.target_page_id,JSON.stringify(receipt),time,rev));
  for(const c of changes)batch.push(env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,target_page_id,target_layer_id,before_json,after_json,detail_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,? FROM issue_revisions WHERE id=?").bind(uid(),id,rev,actor,"layer.property.change",queued.target_page_id,c.id,JSON.stringify(c.before??null),JSON.stringify(c.after),JSON.stringify({field:"align",from_version:detail.version,to_version:version}),time,rev));
 }else{
  batch.push(env.DB.prepare("INSERT INTO activity_events(id,issue_id,revision_id,actor,action,target_page_id,detail_json,created_at) SELECT ?,?,?,?,'page.request.applied',?,?,? FROM programme_issues WHERE id=? AND current_version=? AND NOT EXISTS(SELECT 1 FROM activity_events WHERE id=?)").bind(event,id,rev,actor,queued.target_page_id,JSON.stringify(receipt),time,id,detail.version,event));
 }
 // Revision, exact completed receipt and field audit commit atomically.
 try{await env.DB.batch(batch)}catch(e){const replay=await requestReceipt(env,id,requestId,actor);if(replay)return json({ok:true,...replay,duplicate:true});throw e}
 const confirmed=await requestReceipt(env,id,requestId,actor);
 if(!confirmed)return failure("Cloud changed while applying the request; review required.",409);
 return json({ok:true,...confirmed});
}

// Immutable original printed-programme reference JPEGs. These are separate from
// editable V3 page layers and cannot be accidentally overwritten by layer autosave.
async function ensureReferencePages(env){
 await env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS programme_reference_pages (issue_id TEXT NOT NULL,pdf_page INTEGER NOT NULL,asset_id TEXT NOT NULL,sha256 TEXT NOT NULL,byte_size INTEGER NOT NULL,updated_by TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(issue_id,pdf_page))"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_programme_reference_asset ON programme_reference_pages(asset_id)")
 ]);
}
async function listReferencePages(env,issueId){
 await ensureReferencePages(env);
 const rows=await env.DB.prepare("SELECT pdf_page,asset_id,sha256,byte_size,updated_by,updated_at FROM programme_reference_pages WHERE issue_id=? ORDER BY pdf_page").bind(issueId).all();
 return json({ok:true,issue_id:issueId,pages:rows.results||[],expected_pages:54});
}
async function setReferencePage(env,actor,issueId,pageNumber,request){
 if(!/^work_[a-f0-9]{32}$/.test(issueId)||!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>54)return failure("Only isolated trial reference pages 1-54 may be imported",400);
 const body=await payload(request,4096),assetId=String(body.asset_id||"");
 const checksum=String(body.sha256||"").toLowerCase();
 if(!/^[0-9a-f-]{36}$/.test(assetId)||!/^[0-9a-f]{64}$/.test(checksum))return failure("Verified asset ID and SHA-256 required",400);
 const issue=await requireIssue(env,issueId);
 if(!issue)return failure("Cloud trial issue not found",404);
 const latest=await env.DB.prepare("SELECT snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(issueId,issue.current_version).first();
 if(!latest||JSON.parse(latest.snapshot_json).migrationState!=="CLOUD_EDIT_TRIAL")return failure("Not an isolated cloud editing trial",403);
 const asset=await env.DB.prepare("SELECT id,r2_key,mime_type,byte_size FROM programme_assets WHERE issue_id=? AND id=?").bind(issueId,assetId).first();
 if(!asset||asset.mime_type!=="image/jpeg"||asset.byte_size>25_000_000)return failure("Verified original JPEG under 25 MB required",400);
 const original=await env.ASSETS.get(asset.r2_key);if(!original)return failure("Stored original JPEG not found",404);
 const raw=await original.arrayBuffer();
 if(raw.byteLength!==asset.byte_size)return failure("Original byte size mismatch",422);
 const image=new Uint8Array(raw);
 if(image[0]!==255||image[1]!==216||image[2]!==255)return failure("Original JPEG signature invalid",422);
 const calculated=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),v=>v.toString(16).padStart(2,"0")).join("");
 if(calculated!==checksum)return failure("Uploaded reference SHA-256 does not match original",422);
 await ensureReferencePages(env);
 const previous=await env.DB.prepare("SELECT pdf_page,asset_id,sha256,byte_size FROM programme_reference_pages WHERE issue_id=? AND pdf_page=?").bind(issueId,pageNumber).first();
 if(previous&&previous.sha256===checksum)return json({ok:true,pdf_page:pageNumber,sha256:checksum,asset_id:previous.asset_id,already_present:true});
 const t=now();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO programme_reference_pages(issue_id,pdf_page,asset_id,sha256,byte_size,updated_by,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(issue_id,pdf_page) DO UPDATE SET asset_id=excluded.asset_id,sha256=excluded.sha256,byte_size=excluded.byte_size,updated_by=excluded.updated_by,updated_at=excluded.updated_at")
    .bind(issueId,pageNumber,assetId,checksum,asset.byte_size,actor,t),
  env.DB.prepare("INSERT INTO activity_events(id,issue_id,actor,action,before_json,after_json,detail_json,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .bind(uid(),issueId,actor,previous?"reference.replace":"reference.import",previous?JSON.stringify(previous):null,JSON.stringify({pdf_page:pageNumber,asset_id:assetId,sha256:checksum,byte_size:asset.byte_size}),JSON.stringify({source:"original imported PDF reference ZIP",unchangedOriginalBytes:true}),t)
 ]);
 return json({ok:true,pdf_page:pageNumber,sha256:checksum,asset_id:assetId,byte_size:asset.byte_size},previous?200:201);
}
async function getReferencePage(env,issueId,pageNumber){
 if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>54)return failure("Invalid source PDF page",400);
 await ensureReferencePages(env);
 const row=await env.DB.prepare("SELECT asset_id FROM programme_reference_pages WHERE issue_id=? AND pdf_page=?").bind(issueId,pageNumber).first();
 if(!row)return failure("Source PDF reference not migrated for this page",404);
 return getAsset(env,issueId,row.asset_id);
}

// Read-only discovery and originals from the existing public Viv catalogue.
const VIV_OWNER="90186291@N04";
const VIV_INDEXES=[
 ["repository","https://raw.githubusercontent.com/nickabull/Tiverton-Town-Control-Centre/main/data/flickr-gallery.json"],
 ["published","https://nickabull.github.io/Tiverton-Town-Control-Centre/data/flickr-gallery.json"]
];
const VIV_ORIGINAL_LIMIT=25_000_000;
function validVivCatalogue(c){return c?.owner_id===VIV_OWNER&&Array.isArray(c.rows)&&Array.isArray(c.photo_fields)}
async function loadVivCatalogue(){
 // A cached older endpoint must never win the race against a newer catalogue.
 const candidates=await Promise.allSettled(VIV_INDEXES.map(async ([label,index])=>{
   const response=await fetch(index,{redirect:"error",signal:AbortSignal.timeout(6500),cf:{cacheEverything:true,cacheTtl:300}});
   if(!response.ok||Number(response.headers.get("content-length")||0)>12_000_000)throw Error(label+" unavailable");
   const raw=await response.text();
   if(raw.length>12_000_000)throw Error(label+" is too large");
   const c=JSON.parse(raw);
   if(!validVivCatalogue(c)||!Number.isFinite(Date.parse(c.updated_at)))throw Error(label+" has not been verified");
   return {catalogue:c,from_snapshot:false};
 }));
 const found=candidates.filter(r=>r.status==="fulfilled").map(r=>r.value);
 if(validVivCatalogue(vivCatalogueSnapshot)&&Number.isFinite(Date.parse(vivCatalogueSnapshot.updated_at)))found.push({catalogue:vivCatalogueSnapshot,from_snapshot:true});
 found.sort((a,b)=>Date.parse(b.catalogue.updated_at)-Date.parse(a.catalogue.updated_at)||Number(a.from_snapshot)-Number(b.from_snapshot));
 if(!found.length)throw Error("Viv’s Flickr catalogue is temporarily unavailable");
 const {catalogue,from_snapshot}=found[0];
 const get=(row,key)=>String(row[catalogue.photo_fields.indexOf(key)]||"");
 const albums=new Map((catalogue.albums||[]).filter(a=>/^\d{6,24}$/.test(String(a.album_id))).map(a=>[String(a.album_id),a]));
 return {catalogue,get,albums,from_snapshot};
}
function vivStaticURL(raw,id,original=false){
 try{
  const u=new URL(raw);
  if(u.origin!=="https://live.staticflickr.com"||u.username||u.password||u.search||u.hash)return "";
  const m=u.pathname.match(/^\/\d{1,10}\/(\d{6,24})_[a-f0-9]{6,32}(?:_([a-z0-9]{1,4}))?\.(?:jpe?g|png|webp|gif|avif)$/i);
  return m&&m[1]===id&&(!original||m[2]==="o")?u.href:"";
 }catch{return ""}
}
async function vivFlickrDiscovery(url){
 const q=String(url.searchParams.get("q")||"").trim().toLowerCase().slice(0,120);
 const normalise=v=>String(v||"").normalize("NFKD").toLowerCase().replace(/\p{M}/gu,"").replace(/\.(?:jpe?g|png|webp|avif|gif)$/i,"").replace(/[^a-z0-9]+/g," ").trim();
 const photoLink=q.match(/^https:\/\/www\.flickr\.com\/photos\/90186291@n04\/(\d{6,24})\/?$/i);
 const terms=photoLink?[photoLink[1]]:normalise(q).split(/\s+/).filter(Boolean);
 const album=String(url.searchParams.get("album")||"");
 const offset=Number(url.searchParams.get("offset")||0);
 if(!Number.isSafeInteger(offset)||offset<0||offset>100000)return failure("Invalid Flickr results offset",400);
 if(album&&!/^\d{6,24}$/.test(album))return failure("Invalid Flickr album",400);
 try{
  const {catalogue,get,albums,from_snapshot}=await loadVivCatalogue(),results=[];
  let total_matches=0;
  for(const row of catalogue.rows){
   if(!Array.isArray(row))continue;
   const photo_id=get(row,"photo_id"),album_id=get(row,"album_id");
   if(!/^\d{6,24}$/.test(photo_id)||(album&&album!==album_id))continue;
   const details=albums.get(album_id),album_title=String(details?.title||""),title=get(row,"title"),date_taken=get(row,"date_taken"),tags=get(row,"tags");
   const haystack=normalise([title,album_title,date_taken,tags,photo_id,album_id,String(details?.description||"")].join(" "));
   if(terms.some(term=>!haystack.includes(term)))continue;
   total_matches++;
   if(total_matches>offset&&results.length<100)results.push({photo_id,album_id,album_title,title,date_taken,tags,
    thumbnail_url:vivStaticURL(get(row,"thumbnail_url"),photo_id)||null,original_available:!!vivStaticURL(get(row,"original_url"),photo_id,true),
    source_url:"https://www.flickr.com/photos/"+VIV_OWNER+"/"+photo_id+"/",credit:"Viv Curtis",license:get(row,"license")||"Unverified; check rights before reuse"});
  }
  return json({ok:true,provider:"Viv Curtis Flickr public index",source_updated_at:catalogue.updated_at||null,from_snapshot,total:catalogue.rows.length,total_matches,offset,limit:100,
   albums:Array.from(albums,([id,a])=>({id,title:String(a.title||"Flickr album")})),results});
 }catch(e){return failure(e.message||"Viv’s Flickr discovery is unavailable",503)}
}
async function vivFlickrOriginal(id){
 try{
  const {catalogue,get}=await loadVivCatalogue();
  const row=catalogue.rows.find(x=>Array.isArray(x)&&get(x,"photo_id")===id&&vivStaticURL(get(x,"original_url"),id,true));
  if(!row)return failure("No full-resolution original is indexed for this photo",404);
  const source=vivStaticURL(get(row,"original_url"),id,true);
  const res=await fetch(source,{redirect:"error",signal:AbortSignal.timeout(18000)});
  if(!res.ok||!res.body)return failure("Flickr did not provide that original",502);
  const mime=(res.headers.get("content-type")||"").split(";")[0].trim();
  if(!/^image\/(jpeg|png|webp|gif|avif)$/.test(mime))return failure("Flickr did not return a supported original image",415);
  const length=Number(res.headers.get("content-length")||0);
  if(length>VIV_ORIGINAL_LIMIT){await res.body.cancel();return failure("Original is over 25 MB; download it from Flickr and use Upload New Artwork",413)}
  const reader=res.body.getReader(),parts=[];
  let size=0;
  try{while(true){
   const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;
   if(size>VIV_ORIGINAL_LIMIT){await reader.cancel();return failure("Original is over 25 MB; download it from Flickr and use Upload New Artwork",413)}
   parts.push(value);
  }}finally{reader.releaseLock()}
  if(!size||(length&&size!==length))return failure("Flickr returned an incomplete original",502);
  return new Response(new Blob(parts,{type:mime}),{headers:artworkReadHeaders(mime,false)});
 }catch{return failure("Could not retrieve the full-resolution original. Open the photo on Flickr or try again.",502)}
}


// Safe, read-only adapter to the existing Tivvy Live collector.
// Southern League, FootballWebPages and official X updates stay in their existing
// shared collector, avoiding duplicate paid API requests or independent scrapers.
// ESPN is not present in the verified collector source and is NOT represented as live.
async function existingLiveSources(url){
 const date=String(url.searchParams.get("date")||"");
 if(!/^202[6-9]-\d{2}-\d{2}$/.test(date))return failure("Provide a valid date YYYY-MM-DD",400);
 const type=url.searchParams.get("view")==="audit"?"log":"live";
 const origin="https://tivvy-live-collector.nickabull.workers.dev/";
 let res;try{res=await fetch(origin+type+"?date="+date,{cf:{cacheTtl:20,cacheEverything:true}})}
 catch{return json({ok:false,error:"Existing live collector unavailable"},503)}
 if(!res.ok)return json({ok:false,error:"Live collector returned HTTP "+res.status},503);
 const content=await res.text();
 if(content.length>3_000_000)return failure("Live source data too large for preview",413);
 let data;try{data=JSON.parse(content)}catch{return failure("Invalid live collector response",502)}
 return json({ok:true,provider:"Existing Tivvy Live collector",queriedDate:date,
  sources:["Southern League API","FootballWebPages cross-check","Official club X API when enabled"],
  espnConnected:false,data});
}

// Programme cover verification uses the official match feed directly. The live
// commentary collector remains unchanged; its availability is not a cover dependency.
function normaliseOfficialProgrammeFixtures(payload,date){
 if(!Array.isArray(payload?.items)||payload.items.length>100||payload.pagination?.hasNextPage!==false||payload.pagination?.currentPage!==1||payload.pagination?.totalItems!==payload.items.length)throw Error("Incomplete Southern League schedule");
 const club=s=>String(s||"").trim().toLowerCase().replace(/ (?:afc|fc)$/,"");
 const matches=[];
 for(const row of payload.items){
  if(!row||typeof row!=="object")continue;
  const home=row.homeTeam?.fullName||row.homeTeamName,away=row.awayTeam?.fullName||row.awayTeamName;
  if(club(home)!=="tiverton town"&&club(away)!=="tiverton town")continue;
  const at=new Date(row.dateTime),local=Number.isFinite(+at)&&new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",day:"2-digit",timeZone:"Europe/London"}).format(at);
  if(local!==date||row.date&&row.date!==date)throw Error("Official fixture date could not be verified");
  const kickoff=new Intl.DateTimeFormat("en-GB",{hour:"2-digit",minute:"2-digit",hourCycle:"h23",timeZone:"Europe/London"}).format(at);
  matches.push({id:String(row.id||row._id||""),home,away,kickoff,status:String(row.status||""),competition:row.competition?.type==="league"&&row.competition?.name==="Division One South"?"onesouth":"other"});
 }
 return {ok:true,queriedDate:date,data:{matchday:{date,status:"ok",source:"Southern League public match API",checkedAt:now(),matches}}};
}
async function officialProgrammeFixture(url){
 const date=String(url.searchParams.get("date")||"");
 if(!/^202[6-9]-\d{2}-\d{2}$/.test(date))return failure("Provide a valid date YYYY-MM-DD",400);
 const query=new URLSearchParams({period:"Custom",startDate:date+"T00:00:00.000Z",endDate:date+"T23:59:59.999Z",limit:"100",status:"any"});
 try{
  const res=await fetch("https://api.southern-football-league.co.uk/matches?"+query,{headers:{"Accept":"application/json","X-TENANT-ID":"sfl","Origin":"https://www.southern-football-league.co.uk","Referer":"https://www.southern-football-league.co.uk/live"},signal:AbortSignal.timeout(5500),cf:{cacheTtl:20,cacheEverything:true}});
  if(!res.ok)return failure("Southern League fixture API returned HTTP "+res.status,503);
  const body=await res.text();if(body.length>1000000)return failure("Southern League fixture response too large",502);
  return json(normaliseOfficialProgrammeFixtures(JSON.parse(body),date));
 }catch{return failure("The official fixture could not be verified. Try preview again later.",503)}
}

// The Match Centre season schedule suggests a date only; the cover step
// independently rechecks the exact fixture via the official programme route.
function nextProgrammeHomeFixture(fixtures,today){
 if(!Array.isArray(fixtures)||fixtures.length>1000||!/^\d{4}-\d{2}-\d{2}$/.test(today))return null;
 const eligible=fixtures.filter(f=>f&&f.homeAway==="H"&&f.competition==="SLD1S"&&typeof f.date==="string"&&f.date>=today&&/^\d{4}-\d{2}-\d{2}$/.test(f.date)&&typeof f.opposition==="string"&&f.opposition.trim().length>1&&f.opposition.length<=80&&!String(f.result||"").trim()&&!/postponed|cancelled|abandoned/i.test(String(f.status||"")+" "+String(f.notes||""))&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(f.kickOff||""));
 eligible.sort((a,b)=>a.date.localeCompare(b.date));
 if(!eligible.length)return null;
 const nearest=eligible.filter(f=>f.date===eligible[0].date);
 const same=new Set(nearest.map(f=>JSON.stringify([f.opposition.trim().toLowerCase(),f.kickOff])));
 if(same.size!==1)return null;
 const f=nearest[0];return {date:f.date,opponent:f.opposition.trim(),kickoff:f.kickOff};
}
async function programmeFixtureSuggestion(){
 try{
  const r=await fetch("https://nickabull.github.io/Tiverton-Town-Get-Player-Info/match-centre-fixtures-2026-27.json",{cf:{cacheTtl:60,cacheEverything:true},signal:AbortSignal.timeout(4500)});
  if(!r.ok)return failure("Match Centre schedule unavailable",503);
  const body=await r.text();
  if(body.length>250000)return failure("Match Centre schedule exceeds preview bounds",413);
  const today=new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",day:"2-digit",timeZone:"Europe/London"}).format(new Date());
  return json({ok:true,fixture:nextProgrammeHomeFixture(JSON.parse(body).fixtures,today)});
 }catch{return failure("Could not read Match Centre schedule",503)}
}

// Authenticated, read-only cloud vault. Hosted on this Worker origin so Access
// cookies and the same-origin API never have to be exposed to GitHub Pages.
function storagePortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy V3 Cloud Vault</title>
 <style>body{font:15px system-ui,Arial;background:#18191b;color:#eee;margin:0}
 main{max-width:950px;margin:auto;padding:24px}h1{color:#ffda00}
 button,select{background:#303237;color:#fff;border:1px solid #777;border-radius:4px;padding:10px;cursor:pointer}
 button:disabled{opacity:.45;cursor:not-allowed}a{color:#ffda00}section{border:1px solid #505050;padding:17px;margin:14px 0;border-radius:8px}
 .muted{color:#ccc}.good{color:#8cdb9c}.bad{color:#ffaaa9}
 pre{white-space:pre-wrap;word-break:break-word}#status{font-weight:bold}
 </style><main>
 <h1>TIVVY · CLOUD VAULT</h1>
 <p class="muted">Secure read-only storage view · no browser drafts are uploaded, replaced or deleted here.</p>
 <p id="status" role="status">Checking protected connection…</p>
 <section><h2>Stored issues</h2><button id="refresh">REFRESH LIST</button>
 <p><label for="issue">Choose a cloud issue</label></p><select id="issue"><option value="">Select an issue</option></select>
 <p id="details" class="muted">Nothing selected.</p>
 <button id="download" disabled>DOWNLOAD SELECTED ISSUE JSON</button>
 </section><section><h2>Revision history</h2><button id="history" disabled>LOAD REVISIONS</button><pre id="revisions">No revisions loaded.</pre></section>
 <p class="muted">Local design drafts remain on GitHub Pages in your browser. Cloud edit/sync and full-size R2 migration are not connected. Download is a recovery copy, not an editor restore.</p>
 <p><a href="/cloud-workspace">CLOUD WORKING COPY (EDITING TRIAL)</a> · <a href="/cloud-import">SAFE CLOUD MIGRATION — CREATE VERIFIED COPY</a> · <a href="https://nickabull.github.io/Tiverton-Town-Control-Centre/programme-designer-v3.html">RETURN TO DESIGNER</a></p></main>
 <script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id);
 let issueData=null;
 async function get(path){
  const r=await fetch(path,{credentials:"same-origin",cache:"no-store"});
  if(!r.ok)throw Error("HTTP "+r.status+" from "+path);
  const body=await r.json();if(!body.ok)throw Error(body.error||"Request failed");return body;
 }
 function error(e){$("status").textContent="Cloud request failed: "+e.message;$("status").className="bad"}
 async function selected(){
  const id=$("issue").value;issueData=null;$("download").disabled=true;$("history").disabled=true;
  $("revisions").textContent="No revisions loaded.";
  if(!id){$("details").textContent="Nothing selected.";return}
  try{const body=await get("/api/issues/"+encodeURIComponent(id));
   issueData=body;$("details").textContent="Version "+body.version+" · "+body.document.pages.length+" pages · cloud record only";
   $("download").disabled=false;$("history").disabled=false;
  }catch(e){error(e)}
 }
 async function refresh(){
  try{
   const me=await get("/api/me");
   $("status").textContent="Protected connection verified · role: "+me.role;
   $("status").className="good";
   const body=await get("/api/issues");const sel=$("issue");sel.replaceChildren(new Option("Select an issue",""));
   for(const item of body.issues)sel.add(new Option(item.title+" · v"+item.current_version,item.id));
   $("details").textContent=body.issues.length+" cloud issue(s) found. Browser-only artwork is not included.";
   issueData=null;$("download").disabled=true;$("history").disabled=true;$("revisions").textContent="No revisions loaded.";
  }catch(e){error(e)}
 }
 $("refresh").addEventListener("click",refresh);
 $("issue").addEventListener("change",selected);
 $("history").addEventListener("click",async()=>{try{
  const b=await get("/api/issues/"+encodeURIComponent($("issue").value)+"/revisions");
  $("revisions").textContent=b.revisions.map(x=>"Version "+x.version+" · "+x.created_at+" · "+x.summary).join("\\n")||"No revisions found";
 }catch(e){error(e)}});
 $("download").addEventListener("click",()=>{
  if(!issueData)return;
  const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),source:"tivvy-v3-cloud-vault",...issueData},null,2)],{type:"application/json"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="tivvy-cloud-"+$("issue").value+"-v"+issueData.version+".json";a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 });
 refresh();
 })();
 </script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


function cloudImportPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy V3 · Protected cloud migration</title>
 <style>
 body{margin:0;background:#171819;color:#f3f3f3;font:15px system-ui,Arial}
 main{max-width:900px;margin:auto;padding:24px}
 h1,h2{color:#ffda00}a{color:#ffda00}section{border:1px solid #545454;border-radius:8px;padding:17px;margin:16px 0}
 button,input{font:inherit}button{background:#ffda00;color:#111;padding:12px;border:0;border-radius:4px;font-weight:bold;cursor:pointer}
 button:disabled{background:#555;color:#aaa;cursor:not-allowed}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto;background:#222;padding:12px}
 .note{color:#ccc}.bad{color:#ff9999}.good{color:#9beca2}
 </style><main>
 <h1>TIVVY · SAFE CLOUD MIGRATION</h1>
 <p class="note">Creates a separate, versioned cloud copy. Your original programme in this browser is not replaced, edited or deleted.</p>
 <p id="identity" role="status">Verifying administrator access…</p>
 <section><h2>0. Check cloud storage safely</h2><p class="note">Creates a disposable issue, verifies one tiny PNG in R2 byte-for-byte and checks D1 versioned recovery. It never touches your real programme.</p><button id="storageTest" disabled>RUN DISPOSABLE STORAGE TEST</button><pre id="testResult">Not tested in this browser session.</pre></section>
 <section>
 <h2>1. Choose the compact migration package or full local backup</h2>
 <p>In Programme Designer, use BACKUP JSON first. Choose that downloaded complete issue backup here. The compact migration package is supported; the smaller readiness report cannot be migrated.</p>
 <input id="source" type="file" accept=".json,application/json">
 <p><button id="inspect" disabled>ANALYSE BACKUP — NO UPLOAD</button></p>
 <pre id="report">No backup selected.</pre>
 </section>
 <section>
 <h2>2. Make a separate cloud copy</h2>
 <p class="note">The source file must pass validation. Images are transferred as their unchanged original bytes, downloaded again and SHA-256 checked. Duplicate image bytes are uploaded only once. If anything fails, this stage stays incomplete and the browser original is untouched.</p>
 <button id="migrate" disabled>UPLOAD VERIFIED CLOUD COPY</button>
 <p id="progress" role="status">No cloud upload started.</p>
 <pre id="log"></pre>
 </section>
 <section><h2>3. Recover a completed cloud archive (read-only)</h2>
 <p class="note">After an archival import reaches version 2, reconstruct a full browser-compatible JSON backup containing the byte-identical original image files. No browser drafts are overwritten. This can consume substantial browser memory for a 316 MB programme.</p>
 <p><button id="listArchives" disabled>FIND CLOUD ARCHIVES</button></p>
 <select id="archive" aria-label="Choose completed archive"><option value="">Select a completed cloud archive</option></select>
 <p><button id="recoverArchive" disabled>VERIFY AND DOWNLOAD PORTABLE BACKUP</button></p>
 <pre id="recoverStatus">No archival recovery requested.</pre>
 </section>
 <p class="note"><strong>Limits:</strong> 95 MB single image upload; 3 MB metadata JSON. Assets above 95 MB need multipart support. Unsupported embedded formats are blocked until reviewed. Reference-only source PDF images stored in a separate browser database are not part of the issue JSON backup. This is an archival cloud copy, not yet automatic live editor sync.</p>
 <p><a href="/cloud-workspace">OPEN CLOUD WORKING COPY (EDITING TRIAL)</a> · <a href="/cloud-vault">RETURN TO CLOUD VAULT</a></p>
 </main>
 <script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id),encoder=new TextEncoder();
 const allowed=new Set(["image/png","image/jpeg","image/webp","image/gif","image/avif","application/pdf"]);
 const limit=95000000;
 let prepared=null,busy=false;
 function line(t){$("log").textContent+=t+"\\n";$("log").scrollTop=$("log").scrollHeight}
 function fail(e){$("progress").textContent="NOT COMPLETE: "+e.message;$("progress").className="bad";line("FAILED: "+e.message)}
 async function api(path,opts){
   const res=await fetch(path,{credentials:"same-origin",cache:"no-store",...opts});
   let body;try{body=await res.json()}catch{throw Error(path+" returned HTTP "+res.status)}
   if(!res.ok||!body.ok)throw Error((body.error||path+" HTTP "+res.status));
   return body;
 }
 async function identity(){
   try{const me=await api("/api/me");
     if(!["admin","editor"].includes(me.role))throw Error("Editor or admin role required");
     $("identity").textContent="Authenticated · "+me.role;$("identity").className="good";$("inspect").disabled=false;$("storageTest").disabled=false;$("listArchives").disabled=false;
   }catch(e){$("identity").textContent="Access unavailable: "+e.message;$("identity").className="bad"}
 }
 function decode(uri){
   const match=/^data:([^;,]+)(;base64)?,(.*)$/is.exec(uri);
   if(!match)return null;
   const mime=match[1].toLowerCase();
   const raw=match[2]?atob(match[3]):decodeURIComponent(match[3]);
   const data=Uint8Array.from(raw,c=>c.charCodeAt(0));
   return {mime,data};
 }
 async function sha(bytes){
   const digest=await crypto.subtle.digest("SHA-256",bytes);
   return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
 }
 // Visit every nested image value; no code or HTML is ever evaluated.
 function visit(value,handler,path="",seen=new WeakSet()){
   if(typeof value==="string"){
     if(value.startsWith("data:"))handler(value,path);
     return;
   }
   if(!value||typeof value!=="object"||seen.has(value))return;
   seen.add(value);
   for(const [key,child] of Object.entries(value))visit(child,handler,path+"/"+key,seen);
 }
 function replaceUrls(value,assetMap){
   if(typeof value==="string"&&value.startsWith("data:")){
     const rec=assetMap.get(value);
     if(!rec)throw Error("An embedded asset was not verified");
     return {v3CloudAsset:rec.asset_id,mime_type:rec.mime,sha256:rec.sha,size:rec.size};
   }
   if(Array.isArray(value))return value.map(x=>replaceUrls(x,assetMap));
   if(value&&typeof value==="object")
     return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replaceUrls(v,assetMap)]));
   return value;
 }
 async function inspect(){
   if(busy)return;busy=true;$("migrate").disabled=true;prepared=null;
   $("report").textContent="Reading and validating backup file…";$("log").textContent="";
   try{
     const file=$("source").files[0];if(!file)throw Error("Select a full issue JSON backup");
     if(file.size>550000000)throw Error("Backup exceeds this browser migration tool's 550 MB inspection limit");
     let content=JSON.parse(await file.text());
     if(content.format==="tivvy-v3-compact-migration-v1"){
       const pkg=content,assets=pkg.assets;
       if(!assets||!Array.isArray(pkg.pages)||!Array.isArray(pkg.trash)||!Array.isArray(pkg.referencePages)||pkg.referencePages.length!==54)throw Error("Invalid compact migration package");
       for(const [key,uri] of Object.entries(assets)){
         if(typeof uri!=="string")throw Error("Invalid original asset");
         const decoded=decode(uri);
         if(!decoded||!allowed.has(decoded.mime)||decoded.data.length>limit||key!==decoded.mime+":"+await sha(decoded.data))throw Error("Compact original verification failed");
       }
       const used=new Set();
       function expand(v){
         if(v&&typeof v==="object"&&!Array.isArray(v)&&typeof v.v3CloudAsset==="string"){
           const key=v.mime_type+":"+v.sha256,uri=assets[key];if(typeof uri!=="string")throw Error("Missing original asset "+key);used.add(key);return uri;
         }
         if(Array.isArray(v))return v.map(expand);
         if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,expand(x)]));
         return v;
       }
       const layerData={},strip=p=>{const {layers,...meta}=p;layerData[p.id]=expand(layers);return meta};
       const pages=pkg.pages.map(strip),trash=pkg.trash.map(strip);
       if(pages.filter(p=>p.include).length!==55)throw Error("Expected 55 production pages");
       const refs=pkg.referencePages.map((ref,i)=>{
         if(ref.page!==i+1)throw Error("Invalid reference order");
         const key="image/jpeg:"+ref.sha256,uri=assets[key];if(typeof uri!=="string")throw Error("Missing reference "+ref.page);
         used.add(key);return {...ref,original:uri};
       });
       if(used.size!==Object.keys(assets).length)throw Error("Unreferenced compact original");
       content={format:"tivvy-v3-draft-v2",pages,trash,active:pkg.active,activity:pkg.activity,layerData,referencePages:refs,issue:pkg.issue,compact:true};
     }
     if(content.format!=="tivvy-v3-draft-v2"||!Array.isArray(content.pages)||!content.layerData)
       throw Error("This is not a full Tivvy V3 issue BACKUP JSON");
     if(content.pages.length<1||content.pages.length>300)throw Error("Invalid page count");
     const targets=[],trashTargets=[],problems=[],occurrences=[],seenIds=new Set();
     for(const page of content.pages){
       if(!/^[A-Za-z0-9_-]{1,90}$/.test(page.id)||seenIds.has(page.id))throw Error("Invalid/duplicate page ID");
       seenIds.add(page.id);
       const layers=content.layerData[page.id]||[];
       if(!Array.isArray(layers))throw Error("Invalid layers on "+page.name);
       targets.push({...page,name:String(page.name||"Untitled"),layers});
       visit(layers,(value,path)=>occurrences.push({value,page:page.name,path}));
     }
     for(const page of content.trash||[]){
       if(!/^[A-Za-z0-9_-]{1,90}$/.test(page.id)||seenIds.has(page.id))throw Error("Invalid/duplicate deleted-page ID");
       seenIds.add(page.id);
       const layers=content.layerData[page.id]||[];
       if(!Array.isArray(layers))throw Error("Invalid recovered layers on "+page.name);
       trashTargets.push({...page,name:String(page.name||"Untitled"),layers});
       visit(layers,(value,path)=>occurrences.push({value,page:"RECOVERY: "+page.name,path}));
     }
     if(content.referencePages)visit(content.referencePages,(value,path)=>occurrences.push({value,page:"PDF REFERENCE",path}));
     const types={},unique=new Map(),encountered=occurrences.length;
     for(let i=0;i<occurrences.length;i++){
       const item=occurrences[i],m=/^data:([^;,]+)(;base64)?,/i.exec(item.value);
       const mime=m?.[1]?.toLowerCase()||"unknown";
       types[mime]=(types[mime]||0)+1;
       if(!allowed.has(mime)){problems.push("Unsupported "+mime+" on "+item.page+" "+item.path);continue}
       const body=item.value.slice(m[0].length);
       const approx=m[2]?Math.floor(body.length*3/4)-(body.endsWith("==")?2:body.endsWith("=")?1:0):new TextEncoder().encode(decodeURIComponent(body)).length;
       if(approx>limit){problems.push("Original over 95 MB on "+item.page+" "+item.path);continue}
       // Same data URL reused by several pages is one upload.
       if(!unique.has(item.value))unique.set(item.value,{mime,size:approx});
     }
     // Existing full backup may contain unsaved source PDF reference pages
     // separately in another IndexedDB database: do not claim a complete print issue.
     const tiny=targets.map(x=>({...x,layers:[]}));
     if(encoder.encode(JSON.stringify({pages:tiny})).length>2900000)problems.push("Metadata alone exceeds D1 limit");
     // Simulate the exact asset-reference schema BEFORE upload, so a D1 size
     // failure cannot come as a surprise after transferring hundreds of MB.
     const placeholders=new Map();
     for(const [value,info] of unique)placeholders.set(value,{
       asset_id:"00000000-0000-4000-8000-000000000000",
       sha:"0".repeat(64),mime:info.mime,size:info.size
     });
     if(!problems.length){
       try{
         const candidate={pages:targets.map(x=>({...x,layers:replaceUrls(x.layers,placeholders)})),
           trash:trashTargets.map(x=>({...x,layers:replaceUrls(x.layers,placeholders)})),
           sourceActivity:content.activity||[],sourceActivePage:content.active||null,
           source:"tivvy-v3-browser-backup",migrationState:"ARCHIVAL_COPY_NOT_EDITOR_READY",
           migratedAt:new Date().toISOString(),sourcePageCount:targets.length,
           assetCount:unique.size,referencePdfArtIncluded:!!content.referencePages,referencePages:content.referencePages?replaceUrls(content.referencePages,placeholders):[]};
         const bytes=encoder.encode(JSON.stringify({expected_version:1,document:candidate,summary:"Verified lossless artwork migration to archival cloud copy"})).byteLength;
         if(bytes>2900000)problems.push("Cloud metadata would need "+bytes+" bytes (3MB limit); no upload permitted");
       }catch(e){problems.push("Cannot prepare reversible asset references: "+e.message)}
     }
     prepared={content,targets,trashTargets,unique,problems};
     $("report").textContent=[
       "SOURCE: "+file.name+" ("+(file.size/1000000).toFixed(1)+" MB)",
       "Active pages: "+targets.length+" · deleted-page recovery: "+trashTargets.length+" · embedded image occurrences: "+encountered,
       "Distinct data URL values: "+unique.size+" · MIME types: "+JSON.stringify(types),
       "Blocking issues: "+problems.length,
       ...problems.slice(0,30),
       problems.length>30?"... plus "+(problems.length-30)+" more":""
     ].filter(Boolean).join("\\n");
     $("migrate").disabled=problems.length>0;
     $("progress").textContent=problems.length?"Resolve blocking issues first — nothing uploaded.":"Ready for a separately labelled CLOUD COPY. Nothing has been uploaded.";
   }catch(e){$("report").textContent="PREPARATION FAILED: "+e.message;prepared=null;$("progress").textContent="No upload started."}
   finally{busy=false}
 }
 async function migrate(){
   if(busy||!prepared||prepared.problems.length)return;
   busy=true;$("inspect").disabled=true;$("migrate").disabled=true;$("log").textContent="";
   const job="import_"+crypto.randomUUID().replaceAll("-","");
   const root="/api/issues/"+job;
   try{
     if(!confirm("Create a SEPARATE cloud staging copy? Your browser originals remain unchanged. Continue?"))return;
     $("progress").textContent="Creating isolated cloud staging issue…";
     await api("/api/issues",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
       id:job,title:"CLOUD ARCHIVAL COPY · "+new Date().toISOString(),
       document:{pages:[],source:"browser-backup-migration",state:"INCOMPLETE",sourcePageCount:prepared.targets.length}
     })});
     line("Staging issue: "+job+" (version 1, incomplete)");
     let number=0;
     const assetMap=new Map(),hashed=new Map();
     for(const [value,info] of prepared.unique){
       const decoded=decode(value);if(!decoded)throw Error("Unable to decode an embedded image");
       if(decoded.data.byteLength>limit)throw Error("Original exceeds 95 MB");
       const checksum=await sha(decoded.data);
       let record=hashed.get(decoded.mime+":"+checksum);
       if(!record){
         const response=await api(root+"/assets",{
           method:"POST",headers:{"content-type":decoded.mime,"x-file-name":"original-"+checksum.slice(0,16)},
           body:new Blob([decoded.data],{type:decoded.mime})
         });
         const read=await fetch(root+"/assets/"+response.asset_id,{credentials:"same-origin",cache:"no-store"});
         if(!read.ok)throw Error("Asset read-back failed HTTP "+read.status);
         const copy=new Uint8Array(await read.arrayBuffer());
         if(copy.length!==decoded.data.length||await sha(copy)!==checksum)throw Error("Uploaded asset checksum mismatch");
         record={asset_id:response.asset_id,sha:checksum,size:copy.length,mime:decoded.mime};
         hashed.set(decoded.mime+":"+checksum,record);
       }
       assetMap.set(value,record);
       number++;
       $("progress").textContent="Verified "+number+" of "+prepared.unique.size+" image values";
       line("Verified asset "+number+"/"+prepared.unique.size+" · "+(record.size/1000000).toFixed(2)+" MB");
       await new Promise(done=>setTimeout(done,0));
     }
     const doc={pages:prepared.targets.map(x=>({...x,layers:replaceUrls(x.layers,assetMap)})),
       trash:prepared.trashTargets.map(x=>({...x,layers:replaceUrls(x.layers,assetMap)})),
       sourceActivity:prepared.content.activity||[], sourceActivePage:prepared.content.active||null,
       source:"tivvy-v3-browser-backup",migrationState:"ARCHIVAL_COPY_NOT_EDITOR_READY",
       migratedAt:new Date().toISOString(),sourcePageCount:prepared.targets.length,
       assetCount:hashed.size,referencePdfArtIncluded:!!prepared.content.referencePages,referencePages:prepared.content.referencePages?replaceUrls(prepared.content.referencePages,assetMap):[],sourceIssue:prepared.content.issue||null};
     const json=JSON.stringify({expected_version:1,document:doc,summary:"Verified lossless artwork migration to archival cloud copy"});
     if(encoder.encode(json).length>3000000)throw Error("Cloud layout exceeds 3MB limit, staging issue remains incomplete");
     const saved=await api(root,{method:"PUT",headers:{"content-type":"application/json"},body:json});
     const checked=await api(root);
     if(saved.version!==2||checked.version!==2||checked.document.pages.length!==doc.pages.length)
       throw Error("Final cloud snapshot read-back mismatch");
     $("progress").textContent="ARCHIVAL CLOUD COPY VERIFIED · "+doc.pages.length+" pages · "+hashed.size+" distinct originals · "+job;
     $("progress").className="good";
     line("Cloud staging now version 2. Browser original untouched. Original PDF references included: "+doc.referencePages.length);
   }catch(e){fail(e);line("Any cloud staging issue remains marked incomplete until a version-2 save succeeds.")}
   finally{busy=false;$("inspect").disabled=false;$("migrate").disabled=!prepared||prepared.problems.length>0}
 }
 // Rebuild the browser backup ONLY from a completed, versioned archival copy.
 // Download every distinct cloud asset once and verify the original bytes.
 function hydrate(value,urls){
  if(value&&typeof value==="object"&&!Array.isArray(value)&&typeof value.v3CloudAsset==="string"){
   const found=urls.get(value.v3CloudAsset);
   if(!found)throw Error("Missing verified artwork "+value.v3CloudAsset);
   return found;
  }
  if(Array.isArray(value))return value.map(x=>hydrate(x,urls));
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,hydrate(v,urls)]));
  return value;
 }
 $("listArchives").addEventListener("click",async()=>{
  const status=$("recoverStatus"),select=$("archive");
  $("recoverArchive").disabled=true;select.replaceChildren(new Option("Select a completed cloud archive",""));
  try{
   const data=await api("/api/issues");let completed=0;
   for(const x of data.issues){
    if(x.current_version<2||!x.id.startsWith("import_"))continue;
    const document=await api("/api/issues/"+encodeURIComponent(x.id));
    if(document.document?.migrationState!=="ARCHIVAL_COPY_NOT_EDITOR_READY")continue;
    select.add(new Option(x.title+" · v"+document.version,x.id));completed++;
   }
   status.textContent="Found "+completed+" completed archival copies. Source PDF reference library is not included.";
  }catch(e){status.textContent="Unable to load archives: "+e.message}
 });
 $("archive").addEventListener("change",()=>{$("recoverArchive").disabled=!$("archive").value});
 $("recoverArchive").addEventListener("click",async()=>{
  if(busy)return;busy=true;const btn=$("recoverArchive"),status=$("recoverStatus");
  btn.disabled=true;status.textContent="Loading completed archive…";
  try{
   const id=$("archive").value;
   if(!id.startsWith("import_"))throw Error("Select a completed archival issue");
   const data=await api("/api/issues/"+encodeURIComponent(id));
   const doc=data.document;
   if(data.version<2||doc.migrationState!=="ARCHIVAL_COPY_NOT_EDITOR_READY")throw Error("Archive is not marked complete");
   const records=new Map();
   visit(doc,(value)=>{}, ""); // Does not modify archival metadata.
   function collect(node){
    if(Array.isArray(node)){for(const x of node)collect(x);return}
    if(!node||typeof node!=="object")return;
    if(typeof node.v3CloudAsset==="string"){
      const old=records.get(node.v3CloudAsset);
      if(old&&(old.sha256!==node.sha256||old.mime_type!==node.mime_type))throw Error("Inconsistent asset metadata");
      records.set(node.v3CloudAsset,node);return;
    }
    for(const value of Object.values(node))collect(value);
   }
   collect(doc.pages);collect(doc.trash||[]);collect(doc.referencePages||[]);
   const urls=new Map();let processed=0;
   for(const [assetId,record] of records){
    const response=await fetch("/api/issues/"+encodeURIComponent(id)+"/assets/"+encodeURIComponent(assetId),{credentials:"same-origin",cache:"no-store"});
    if(!response.ok)throw Error("Cannot retrieve asset "+assetId+" HTTP "+response.status);
    const image=new Uint8Array(await response.arrayBuffer());
    if(image.byteLength!==record.size||await sha(image)!==record.sha256)throw Error("Restored asset SHA-256/size mismatch: "+assetId);
    // Encode the exact verified bytes; preserve their original MIME and data URI format.
    let binary="";const chunk=32768;
    for(let off=0;off<image.length;off+=chunk)binary+=String.fromCharCode(...image.subarray(off,off+chunk));
    urls.set(assetId,"data:"+record.mime_type+";base64,"+btoa(binary));
    processed++;status.textContent="Restored and verified "+processed+"/"+records.size+" distinct originals…";
    await new Promise(done=>setTimeout(done,0));
   }
   const strip=p=>{const {layers,...meta}=p;return meta};
   const active=doc.pages.map(strip);
   const trash=(doc.trash||[]).map(strip);
   const portable={format:"tivvy-v3-draft-v2",created:new Date().toISOString(),issue:doc.sourceIssue||"Recovered cloud archival copy",
     pages:active,trash,active:doc.sourceActivePage||active[0]?.id||null,activity:doc.sourceActivity||[],
     storage:"Restored from verified R2 + D1 archival cloud copy"};
   const parts=[new Blob([JSON.stringify(portable).slice(0,-1)+',"layerData":{'])];
   let count=0;
   for(const page of [...doc.pages,...(doc.trash||[])])parts.push(new Blob([(count++?",":"")+JSON.stringify(page.id)+":"+JSON.stringify(hydrate(page.layers,urls))]));
   parts.push(new Blob(["}"]));
   if(doc.referencePdfArtIncluded)parts.push(new Blob([',"referencePages":'+JSON.stringify(hydrate(doc.referencePages,urls))]));
   parts.push(new Blob(["}"]));
   const blob=new Blob(parts,{type:"application/json"});
   const link=document.createElement("a");link.href=URL.createObjectURL(blob);
   link.download="tivvy-cloud-recovered-"+id+".json";link.click();
   setTimeout(()=>URL.revokeObjectURL(link.href),30000);
   status.textContent="PORTABLE BACKUP GENERATED · "+active.length+" pages · "+records.size+" original assets verified · "+(blob.size/1000000).toFixed(1)+" MB. Downloaded locally. Original browser drafts unchanged. PDF reference art: "+(doc.referencePages||[]).length+" stored separately in recovered JSON.";
  }catch(e){status.textContent="RECOVERY NOT COMPLETE: "+e.message+". Original browser drafts unchanged."}
  finally{busy=false;btn.disabled=false}
 });
 $("storageTest").addEventListener("click",async()=>{
  if(busy)return;busy=true;const btn=$("storageTest"),out=$("testResult");
  btn.disabled=true;out.textContent="Testing a disposable D1 issue and R2 PNG…";
  try{
   const id="smoke_"+crypto.randomUUID().replaceAll("-",""),root="/api/issues/"+id;
   const bytes=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmh8AAAAASUVORK5CYII="),x=>x.charCodeAt(0));
   const hash=await sha(bytes);
   await api("/api/issues",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
    id,title:"DISPOSABLE CLOUD STORAGE TEST",document:{pages:[{id:"test",name:"Test only",layers:[]}]}
   })});
   const a=await api(root+"/assets",{method:"POST",headers:{"content-type":"image/png","x-file-name":"disposable-test.png"},body:new Blob([bytes],{type:"image/png"})});
   const response=await fetch(root+"/assets/"+a.asset_id,{credentials:"same-origin",cache:"no-store"});
   if(!response.ok)throw Error("Asset read-back HTTP "+response.status);
   const copy=new Uint8Array(await response.arrayBuffer());
   if(copy.length!==bytes.length||await sha(copy)!==hash)throw Error("PNG checksum mismatch");
   const document={pages:[{id:"test",name:"Verified test",layers:[]}],testAsset:a.asset_id};
   const saved=await api(root,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expected_version:1,document,summary:"Disposable storage and checksum verified"})});
   const check=await api(root);
   if(saved.version!==2||check.version!==2||check.document.testAsset!==a.asset_id)throw Error("D1 version/read-back mismatch");
   out.textContent="PASS: D1 versioned save, R2 original byte upload/download, matching SHA-256. No real artwork changed. Disposable issue: "+id;
   out.className="good";
  }catch(e){out.textContent="FAIL: "+e.message+". Do not upload your real backup yet.";out.className="bad"}
  finally{busy=false;btn.disabled=false}
 });
 $("source").addEventListener("change",()=>{$("migrate").disabled=true;prepared=null;$("report").textContent="Backup selected. Click ANALYSE BACKUP."});
 $("inspect").addEventListener("click",inspect);
 $("migrate").addEventListener("click",migrate);
 identity();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


function cloudWorkspacePortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy V3 · Cloud editing trial</title>
 <style>
 *{box-sizing:border-box}body{margin:0;background:#151619;color:#eee;font:14px system-ui,Arial}main{max-width:1250px;margin:auto;padding:20px}
 h1{font-size:28px;color:#ffda00;margin:0 0 9px}h2{font-size:18px}a{color:#ffda00}
 button,input,select,textarea{font:inherit}button,select,input,textarea{background:#2c2e33;border:1px solid #676971;color:#fff;padding:9px;border-radius:4px}
 button{cursor:pointer}button:disabled{opacity:.4;cursor:not-allowed}.gold{background:#ffda00;color:#151515;border-color:#ffda00;font-weight:bold}
 .box{border:1px solid #484b52;border-radius:7px;padding:14px;margin:14px 0}.muted{color:#c7c9cf}.good{color:#92e5a4}.bad{color:#ff9999}
 #layout{display:grid;grid-template-columns:minmax(0,1fr) 290px;gap:18px;align-items:start}
 #previewWrap{overflow:auto;max-height:76vh;background:#292b31;padding:12px}
 #pagePreview{position:relative;width:595px;height:842px;background:white;color:#191919;transform-origin:top left;overflow:hidden;box-shadow:0 2px 12px #0008}
 .layer{position:absolute;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid transparent;cursor:pointer}
 .layer.selected{border:2px dashed #dcb900;z-index:9999!important}.layer.missing{background:#ddd;color:#777;display:grid;place-items:center}
 .layer img{width:100%;height:100%;object-fit:fill;display:block}
 label{display:block;font-size:12px;margin:8px 0 3px;color:#bbb}.input{width:100%}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}#layers{max-height:190px;overflow:auto}#layers button{display:block;text-align:left;width:100%;margin:3px 0;font-size:12px}
 #status{min-height:21px}#hidden{display:none}@media(max-width:940px){#layout{display:block}#pagePreview{transform:scale(.65);margin-bottom:-295px}#previewWrap{max-height:600px}}
 </style><main>
 <h1>TIVVY · CLOUD WORKING COPY</h1>
 <p class="muted">Protected experimental editor. Creates a separate working copy of a completed cloud archive. The historical cloud archive and browser drafts remain unchanged.</p>
 <p id="auth" role="status">Checking access…</p>
 <section class="box"><h2>Choose a programme</h2>
 <button id="refresh">REFRESH CLOUD ISSUES</button>
 <label for="existing">Open an existing cloud working copy</label><select class="input" id="existing"><option value="">Select a working copy</option></select>
 <button id="open" disabled>OPEN WORKING COPY</button>
 <label for="archive">Or create a new working copy from a verified archive</label>
 <select class="input" id="archive"><option value="">Select a verified archive</option></select>
 <button class="gold" id="clone" disabled>CREATE SEPARATE WORKING COPY</button>
 </section>
 <section class="box" id="workspace" hidden>
 <h2 id="issueTitle">Working copy</h2>
 <p id="version" class="muted"></p>
 <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
 <label for="page" style="margin:0">Page</label><select id="page"></select>
 <button id="save" class="gold" disabled>SAVE NOW / RETRY CLOUD SYNC</button>
 <button id="reload">RELOAD CLOUD VERSION</button>
 </div>
 <p id="status" role="status" class="muted">Select a layer to edit.</p>
 <div id="layout"><div id="previewWrap"><div id="pagePreview"></div></div>
 <aside>
 <h2>Layers on this page</h2><div id="layers"></div>
 <h2>Insert cloud artwork</h2><input class="input" id="librarySearch" placeholder="Search saved original photos…">
 <button id="findLibrary">FIND ARTWORK</button><div id="libraryResults" style="max-height:200px;overflow:auto"></div>
 <div id="properties" hidden>
 <h2>Edit selected layer</h2><label for="layerName">Layer name</label><input class="input" id="layerName">
 <label for="textValue">Editable text</label><textarea class="input" id="textValue" rows="6"></textarea>
 <div class="grid"><div><label for="x">X</label><input class="input" id="x" type="number" step=".1"></div>
 <div><label for="y">Y</label><input class="input" id="y" type="number" step=".1"></div>
 <div><label for="w">Width</label><input class="input" id="w" type="number" step=".1"></div>
 <div><label for="h">Height</label><input class="input" id="h" type="number" step=".1"></div></div>
 <p class="muted" id="layerInfo"></p>
 </div></aside></div>
 </section>
 <p class="muted"><strong>Trial limitations:</strong> text/position editing and cloud revisions with debounced autosave and local emergency backup. Not yet the full V3 canvas editor, no source PDF reference images, no complete print PDF. Original PNG, JPEG and AVIF images are served directly from their verified private R2 objects; no conversion or compression.</p>
 <p><a id="fullEditorLink" href="/full-designer">OPEN ORIGINAL FULL V3 DESIGNER · CLOUD TRIAL</a> · <a href="/cloud-import">ARCHIVE AND RECOVERY</a> · <a href="/cloud-vault">CLOUD VAULT</a></p>
 </main><script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id);
 let role="",record=null,selectedPage=0,selectedLayer=-1,dirty=false;
 let saveTimer=null,saveInFlight=false,editSerial=0,saveBlocked=false;
 const backupKey=id=>"tivvy-cloud-unsaved-"+id;
 function safeLocalBackup(){
  if(!record||!dirty)return true;
  try{
   const json=JSON.stringify({savedAt:new Date().toISOString(),version:record.version,document:record.document});
   localStorage.setItem(backupKey(record.issue.id),json);return true;
  }catch(e){state("WARNING: Browser could not retain unsaved backup: "+e.message+". Keep this tab open until cloud saving succeeds.",true);return false}
 }
 function scheduleCloudSave(){
  if(!record||!dirty||saveBlocked)return;
  clearTimeout(saveTimer);
  const backed=safeLocalBackup();
  if(backed)state("Unsaved changes backed up locally; cloud autosave pending…");
  saveTimer=setTimeout(()=>saveCloud(true),1800);
 }
 async function api(path,options){
  const r=await fetch(path,{credentials:"same-origin",cache:"no-store",...options});
  let j;try{j=await r.json()}catch{throw Error(path+" HTTP "+r.status)}
  if(!r.ok||!j.ok)throw Error(j.error||"HTTP "+r.status);return j;
 }
 function state(message,bad=false){$("status").textContent=message;$("status").className=bad?"bad":"muted"}
 const editable=()=>role==="admin"||role==="editor";
 const layers=()=>record?.document.pages[selectedPage]?.layers||[];
 const imageUrl=assetId=>"/api/issues/"+encodeURIComponent(record.document.assetSourceIssueId||record.issue.id)+"/assets/"+encodeURIComponent(assetId);
 function boxStyle(el,l){
   for(const prop of ["x","y","w","h"]){const val=Number(l[prop]);if(!Number.isFinite(val))return}
   el.style.left=(Number(l.x)||0)+"px";el.style.top=(Number(l.y)||0)+"px";
   el.style.width=Math.max(1,Number(l.w)||100)+"px";el.style.height=Math.max(1,Number(l.h)||35)+"px";
   el.style.transform="rotate("+Math.max(-360,Math.min(360,Number(l.rotate)||0))+"deg)";
   el.style.zIndex=String(Math.max(0,Math.min(999,Number(l.z)||0)));
   el.style.opacity=String(Math.max(0,Math.min(1,1-(Number(l.transparency)||0)/100)));
 }
 function render(){
  if(!record)return;
  const page=record.document.pages[selectedPage];
  if(!page)return;
  $("issueTitle").textContent=record.issue.title+" · "+page.name;
  $("version").textContent="Cloud version "+record.version+" · "+record.document.pages.length+" pages · protected workspace";
  const canvas=$("pagePreview");canvas.replaceChildren();
  const list=$("layers");list.replaceChildren();
  layers().forEach((l,i)=>{
   if(!l||typeof l!=="object")return;
   const choose=document.createElement("button");choose.type="button";
   choose.textContent=(i===selectedLayer?"● ":"")+"#"+(i+1)+" "+(l.name||l.type||"Layer");
   choose.onclick=()=>selectLayer(i);list.append(choose);
   if(l.hidden)return;
   const el=document.createElement("div");el.className="layer"+(selectedLayer===i?" selected":"");boxStyle(el,l);
   if(l.type==="text"){
    el.textContent=String(l.text||"");
    el.style.fontFamily=String(l.family||l.fontFamily||"Arial,sans-serif").slice(0,90);
    el.style.fontSize=Math.max(5,Math.min(120,Number(l.font)||22))+"px";
    el.style.fontWeight=String(l.weight||"normal");
    el.style.textAlign=["left","center","right","justify"].includes(l.align)?l.align:"left";
    el.style.color=/^#[0-9a-fA-F]{3,8}$/.test(l.color||"")?l.color:"#161616";
   }else if(l.type==="image"){
    const ref=l.src?.v3CloudAsset;
    const lib=l.src?.v3LibraryAsset;
    if(typeof ref==="string"||typeof lib==="string"){
     const image=document.createElement("img");
     image.src=typeof lib==="string"?"/api/library/assets/"+encodeURIComponent(lib)+"/original":imageUrl(ref);
     image.alt=l.name||"Cloud artwork";image.loading="lazy";el.append(image);
    }else {el.classList.add("missing");el.textContent="Reference image not available in cloud"}
   }else{
    el.style.background=/^#[0-9a-fA-F]{3,8}$/.test(l.color||"")?l.color:"transparent";
   }
   el.onclick=()=>selectLayer(i);canvas.append(el);
  });
  $("save").disabled=!editable()||!dirty;
 }
 function selectLayer(i){
  selectedLayer=i;const l=layers()[i];
  $("properties").hidden=!l;
  if(!l){render();return}
  $("layerName").value=String(l.name||"");
  $("textValue").value=String(l.text||"");
  $("textValue").disabled=l.type!=="text";
  $("layerInfo").textContent="Type: "+String(l.type||"other")+". Original artwork bytes are not modified here.";
  for(const k of ["x","y","w","h"])$(k).value=Number(l[k])||0;
  render();
 }
 function change(k,value){
  if(!record||selectedLayer<0)return;const l=layers()[selectedLayer];if(!l)return;
  if(k==="text"&&l.type!=="text")return;
  if(["x","y","w","h"].includes(k)){
   const n=Number(value);if(!Number.isFinite(n)||n<-1000||n>5000)return;
   l[k]=n;
  }else l[k]=String(value).slice(0,k==="text"?50000:200);
  dirty=true;editSerial++;render();scheduleCloudSave();
 }
 $("layerName").oninput=e=>change("name",e.target.value);
 $("textValue").oninput=e=>change("text",e.target.value);
 for(const k of ["x","y","w","h"])$(k).onchange=e=>change(k,e.target.value);
 function load(data){
  clearTimeout(saveTimer);record=data;dirty=false;saveBlocked=false;selectedPage=0;selectedLayer=-1;
  $("fullEditorLink").href="/full-designer?issue="+encodeURIComponent(data.issue.id);
  const stored=localStorage.getItem(backupKey(data.issue.id));
  if(stored){
   try{
    const local=JSON.parse(stored);
    if(local.version===data.version&&JSON.stringify(local.document)!==JSON.stringify(data.document)){
     if(confirm("Unsaved local backup found from "+local.savedAt+". Restore it into this working copy without overwriting cloud until autosave confirms?")){
      record.document=local.document;dirty=true;editSerial++;scheduleCloudSave();
     }
    }else if(local.version!==data.version)state("An older unsaved local backup exists. Cloud version has advanced. Export before manually reconciling.",true);
   }catch(e){state("Saved browser recovery data could not be read. Keep this tab open.",true)}
  }
  const sel=$("page");sel.replaceChildren();
  record.document.pages.forEach((p,i)=>sel.add(new Option((i+1)+". "+p.name,i)));
  $("workspace").hidden=false;$("properties").hidden=true;render();
  state("Cloud working copy opened. Select a layer to edit.");
 }
 async function refresh(){
  try{
   const data=await api("/api/issues"),archive=$("archive"),existing=$("existing");
   archive.replaceChildren(new Option("Select a verified archive",""));existing.replaceChildren(new Option("Select a working copy",""));
   for(const x of data.issues){
    if(x.id.startsWith("import_")&&x.current_version>=2){
     const d=await api("/api/issues/"+encodeURIComponent(x.id));
     if(d.document?.migrationState==="ARCHIVAL_COPY_NOT_EDITOR_READY")archive.add(new Option(x.title,x.id));
    }else if(x.id.startsWith("work_")){
     const d=await api("/api/issues/"+encodeURIComponent(x.id));
     if(d.document?.migrationState==="CLOUD_EDIT_TRIAL")existing.add(new Option(x.title+" · v"+x.current_version,x.id));
    }
   }
   $("clone").disabled=!editable()||!archive.value;
   $("open").disabled=!existing.value;
  }catch(e){$("auth").textContent="Cloud listing failed: "+e.message;$("auth").className="bad"}
 }
 $("archive").onchange=()=>{$("clone").disabled=!editable()||!$("archive").value};
 $("existing").onchange=()=>{$("open").disabled=!$("existing").value};
 $("open").onclick=async()=>{
  if(dirty&&!confirm("Discard unsaved trial edits and open the selected cloud version?"))return;
  try{const d=await api("/api/issues/"+encodeURIComponent($("existing").value));
   if(d.document?.migrationState!=="CLOUD_EDIT_TRIAL")throw Error("Not a cloud working copy");
   load(d)}catch(e){state(e.message,true)}
 };
 $("clone").onclick=async()=>{
  const source=$("archive").value;if(!source)return;
  if(!confirm("Create an independent editable trial from this archived issue? The archive remains unchanged."))return;
  $("clone").disabled=true;
  try{
   const original=await api("/api/issues/"+encodeURIComponent(source));
   if(original.version<2||original.document?.migrationState!=="ARCHIVAL_COPY_NOT_EDITOR_READY")throw Error("Source archive not verified");
   const copy=structuredClone(original.document);
   copy.migrationState="CLOUD_EDIT_TRIAL";copy.assetSourceIssueId=source;
   copy.derivedFromArchive=source;copy.cloudTrialStartedAt=new Date().toISOString();
   const id="work_"+crypto.randomUUID().replaceAll("-","");
   await api("/api/issues",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
    id,title:"CLOUD EDIT TRIAL · "+new Date().toISOString(),document:copy
   })});
   const result=await api("/api/issues/"+id);load(result);
   state("New independent cloud working copy created. Historical archive and original browser drafts unchanged.");
  }catch(e){state("Could not create working copy: "+e.message,true)}
  finally{$("clone").disabled=false}
 };
 $("page").onchange=e=>{selectedPage=Number(e.target.value);selectedLayer=-1;$("properties").hidden=true;render()};
 $("reload").onclick=async()=>{
  if(!record)return;if(dirty&&!confirm("Discard unsaved changes and reload last cloud revision?"))return;
  try{const d=await api("/api/issues/"+encodeURIComponent(record.issue.id));load(d)}catch(e){state(e.message,true)}
 };
 async function saveCloud(automatic=false){
  if(!record||!dirty||!editable()||saveInFlight||saveBlocked)return;
  clearTimeout(saveTimer);saveInFlight=true;$("save").disabled=true;
  const id=record.issue.id,expected=record.version,serial=editSerial;
  const snapshot=structuredClone(record.document);
  state(automatic?"Autosaving cloud revision…":"Saving cloud revision…");
  try{
   const res=await api("/api/issues/"+encodeURIComponent(id),{method:"PUT",headers:{"content-type":"application/json"},
    body:JSON.stringify({expected_version:expected,document:snapshot,summary:automatic?"Autosave from protected cloud editor":"Manual save from protected cloud editor",
      page_id:record.document.pages[selectedPage]?.id,layer_id:layers()[selectedLayer]?.id||null})
   });
   if(res.version!==expected+1)throw Error("Unexpected cloud version returned");
   const latest=await api("/api/issues/"+encodeURIComponent(id));
   if(latest.version!==res.version||JSON.stringify(latest.document)!==JSON.stringify(snapshot))
     throw Error("Cloud save read-back does not match requested revision");
   record.version=latest.version;record.issue=latest.issue;
   if(serial===editSerial){
    record.document=latest.document;dirty=false;localStorage.removeItem(backupKey(id));
    render();state("CLOUD AUTOSAVED & VERIFIED · v"+latest.version+" · "+new Date().toLocaleTimeString());
   }else{
    // User typed while the save was in flight: their newer local edits take priority.
    dirty=true;render();state("Cloud saved v"+latest.version+"; newer edits pending autosave.");
   }
  }catch(e){
   saveBlocked=true;dirty=true;safeLocalBackup();
   state("CLOUD SAVE FAILED / CONFLICT: "+e.message+". Local recovery copy retained. Do not reload; reconcile before retrying.",true);
  }finally{
   saveInFlight=false;$("save").disabled=!dirty||!editable();
   if(dirty&&!saveBlocked)scheduleCloudSave();
  }
 }
 $("save").onclick=()=>{saveBlocked=false;saveCloud(false)};
 window.addEventListener("beforeunload",e=>{
  if(dirty){safeLocalBackup();e.preventDefault();e.returnValue=""}
 });
 document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden"&&dirty&&!saveInFlight&&!saveBlocked)saveCloud(true)});

 $("findLibrary").onclick=async()=>{
  const box=$("libraryResults");box.textContent="Searching original artwork…";
  try{
   const data=await api("/api/library/assets?status=active&q="+encodeURIComponent($("librarySearch").value.trim()));
   box.replaceChildren();
   if(!data.items.length){box.textContent="No matching saved originals.";return}
   for(const item of data.items){
    const btn=document.createElement("button");btn.type="button";btn.style.display="block";btn.style.width="100%";
    btn.textContent="ADD · "+(item.title||item.original_filename)+" · "+(item.credit||"credit unknown");
    btn.disabled=!editable()||!record||!item.mime_type.startsWith("image/");
    btn.onclick=()=>{
     if(!record||!editable())return;
     const page=record.document.pages[selectedPage];
     if(!page)return;
     const layer={id:"lib-"+crypto.randomUUID().slice(0,12),name:item.title||item.original_filename,
      type:"image",src:{v3LibraryAsset:item.id,mime_type:item.mime_type},
      x:45,y:100,w:280,h:180,z:(page.layers||[]).length+1,
      locked:false,hidden:false,transparency:0,scale:100,rotate:0};
     page.layers=page.layers||[];page.layers.push(layer);
     selectedLayer=page.layers.length-1;dirty=true;editSerial++;
     render();selectLayer(selectedLayer);scheduleCloudSave();
     state("Added original cloud artwork reference; awaiting verified autosave. Photographer: "+(item.credit||"unspecified"));
    };
    box.append(btn);
   }
  }catch(e){box.textContent="Artwork search failed: "+e.message}
 };
 $("refresh").onclick=refresh;
 (async()=>{try{const me=await api("/api/me");role=me.role;$("auth").textContent="Protected connection verified · "+role;$("auth").className="good";await refresh()}
  catch(e){$("auth").textContent="Access denied: "+e.message;$("auth").className="bad"}})();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


function assetLibraryPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy · Original artwork library</title>
 <style>
 :root{--gold:#ffda00}*{box-sizing:border-box}body{font:14px system-ui,Arial;background:#17181a;color:#eee;margin:0}
 main{max-width:1200px;margin:auto;padding:24px}h1{color:var(--gold);font-size:29px;margin:0 0 12px}
 h2{color:var(--gold);font-size:19px}section{border:1px solid #505256;border-radius:8px;padding:18px;margin:16px 0}
 label{display:block;font-size:12px;color:#ccc;margin:10px 0 4px}
 input,select,textarea,button{font:inherit;border:1px solid #65686e;border-radius:5px;padding:11px;background:#2d3035;color:#fff}
 input,textarea{width:100%}button{cursor:pointer}button:disabled{opacity:.4;cursor:not-allowed}
 button.gold{background:var(--gold);border-color:var(--gold);color:#161616;font-weight:bold}
 a{color:var(--gold)}.muted{color:#c5c6ca}.good{color:#8feb9e}.bad{color:#ff9999}
 .toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.toolbar input{flex:1;min-width:180px}
 #files{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
 .item{border:1px solid #505256;padding:10px;border-radius:6px;overflow:hidden}
 .item img{width:100%;height:150px;object-fit:contain;background:#292a2e;display:block}
 .item button{margin:8px 0 0;width:100%;text-align:left;font-size:12px}
 .item small{color:#bbb}#detail{max-width:700px}#status{min-height:20px}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
 pre{white-space:pre-wrap;word-break:break-word;max-height:330px;overflow:auto}
 </style><main>
 <h1>TIVVY · ORIGINAL ARTWORK LIBRARY</h1>
 <p>Keep original files in private cloud storage. Search by filename, title, tags, credit, category or description. Trash retains recoverable items for 90 days; existing programme versions protect referenced originals.</p>
 <p id="identity" role="status">Checking protected access…</p>
 <section><h2>Upload original artwork</h2>
 <input id="uploadFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,application/pdf">
 <p class="muted">Original bytes only: no compression, resizing or format conversion. Single upload limit 95 MB; multipart for larger files is still to come.</p>
 <button id="upload" class="gold" disabled>STORE ORIGINAL IN CLOUD</button>
 <p id="uploadStatus" role="status"></p></section>
 <section><h2>Find and reuse artwork</h2>
 <div class="toolbar"><input id="query" placeholder="Search by player, opponent, photographer, match, tag…">
 <select id="mode"><option value="active">Saved artwork</option><option value="trash">Trash · 90 days</option></select>
 <button id="search" class="gold">SEARCH</button></div>
 <p id="status" role="status"></p><div id="files"></div></section>
 <section id="detail" hidden><h2>Selected artwork</h2>
 <p id="fileInfo"></p><div class="grid"><div><label for="title">Title</label><input id="title"></div>
 <div><label for="category">Category</label><input id="category" placeholder="Match photography"></div></div>
 <label for="description">Description and match notes</label><textarea id="description" rows="3"></textarea>
 <div class="grid"><div><label for="credit">Credit / photographer</label><input id="credit" placeholder="Viv Curtis"></div>
 <div><label for="tags">Searchable tags (comma-separated)</label><input id="tags" placeholder="Tiverton, Melksham, 2026"></div></div>
 <p id="recoverInfo"></p><div class="toolbar">
 <button id="saveMeta" class="gold">SAVE METADATA</button><button id="copyUrl">COPY PRIVATE ARTWORK URL</button>
 <button id="trash">MOVE TO TRASH</button><button id="restore">RESTORE FROM TRASH</button>
 </div><p id="editStatus" role="status"></p></section>
 <section><h2>Discover Viv Curtis photographs</h2>
 <p class="muted">Search our existing hourly Flickr index. These are source references, not yet copies saved in our private R2 library. Check attribution and usage rights before importing an original.</p>
 <div class="toolbar"><input id="vivQuery" placeholder="Player, match, album or date…"><button id="vivSearch">SEARCH VIV'S FLICKR CATALOGUE</button></div>
 <p id="vivStatus"></p><div id="vivPhotos" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:9px"></div></section>
 <section><h2>Detailed audit history</h2>
 <button id="audit">REFRESH AUDIT LOG</button> <button id="csv">DOWNLOAD AUDIT CSV</button>
 <p class="muted">Shows who uploaded, changed metadata, moved or restored an asset, with timestamps and before/after records.</p>
 <pre id="events">No audit records loaded.</pre></section>
 <p class="muted">External imagery from Flickr/X is linked to its source and usage rights before any separate download. We will add direct provider integrations as authenticated, source-specific services rather than silently copying third-party images.</p>
 <p><a href="/full-designer">ORIGINAL FULL DESIGNER TRIAL</a> · <a href="/cloud-workspace">CLOUD WORKSPACE</a> · <a href="/cloud-vault">CLOUD VAULT</a></p>
 </main><script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id);let role="",selected=null,rows=[],events=[];
 async function api(path,options){
  const res=await fetch(path,{credentials:"same-origin",cache:"no-store",...options});
  const data=await res.json();
  if(!res.ok||!data.ok)throw Error(data.error||"HTTP "+res.status);
  return data;
 }
 function setText(id,value,bad=false){$(id).textContent=value;$(id).className=bad?"bad":"muted"}
 const canEdit=()=>["admin","editor"].includes(role);
 const path=id=>"/api/library/assets/"+encodeURIComponent(id);
 async function refresh(){
  $("files").textContent="Searching cloud library…";
  try{
   const data=await api("/api/library/assets?status="+$("mode").value+"&q="+encodeURIComponent($("query").value));
   rows=data.items;$("files").replaceChildren();
   setText("status",rows.length+" asset(s) found in "+data.status+".");
   for(const item of rows){
    const card=document.createElement("div");card.className="item";
    if(item.mime_type.startsWith("image/")&&item.status==="active"){
     const image=document.createElement("img");image.src=path(item.id)+"/original";image.alt=item.title||item.original_filename;image.loading="lazy";card.append(image);
    }
    const label=document.createElement("button");label.textContent=item.title||item.original_filename;label.onclick=()=>choose(item.id);card.append(label);
    const meta=document.createElement("small");meta.textContent=item.original_filename+" · "+(item.byte_size/1000000).toFixed(2)+" MB · "+(item.credit||"Uncredited");card.append(meta);
    $("files").append(card);
   }
  }catch(e){setText("status","SEARCH FAILED: "+e.message,true);$("files").replaceChildren()}
 }
 function choose(id){
  selected=rows.find(x=>x.id===id);if(!selected)return;
  $("detail").hidden=false;
  for(const k of ["title","category","description","credit"])$(k).value=selected[k]||"";
  $("tags").value=(selected.tags||[]).join(", ");
  $("fileInfo").textContent=selected.original_filename+" · original "+selected.mime_type+" · "+selected.byte_size+" bytes · "+selected.id;
  $("recoverInfo").textContent=selected.status==="trash"?"Recoverable until "+selected.purge_after+" (unless protected by programme revision)":"Stored in cloud; no automatic expiry.";
  $("saveMeta").disabled=!canEdit()||selected.status!=="active";
  $("trash").disabled=!canEdit()||selected.status!=="active";
  $("restore").disabled=!canEdit()||selected.status!=="trash";
  $("copyUrl").disabled=selected.status!=="active";
  setText("editStatus","");
 }
 async function modify(action){
  if(!selected)return;
  const old=selected.id;
  try{
   const body={action};
   if(action==="metadata")Object.assign(body,{title:$("title").value,category:$("category").value,
    description:$("description").value,credit:$("credit").value,
    tags:$("tags").value.split(",").map(x=>x.trim()).filter(Boolean)});
   if(action==="trash"&&!confirm("Move original to recoverable trash for 90 days? The artwork is not immediately destroyed."))return;
   const data=await api(path(old),{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
   setText("editStatus","Saved · "+action+" · "+new Date().toLocaleString());
   await refresh();choose(data.item.id);await audit();
  }catch(e){setText("editStatus","Could not "+action+": "+e.message,true)}
 }
 $("saveMeta").onclick=()=>modify("metadata");$("trash").onclick=()=>modify("trash");$("restore").onclick=()=>modify("restore");
 $("copyUrl").onclick=()=>{if(selected)navigator.clipboard.writeText(location.origin+path(selected.id)+"/original").then(()=>setText("editStatus","Private artwork URL copied. Login required to view."))};
 $("search").onclick=refresh;$("query").onkeydown=e=>{if(e.key==="Enter")refresh()};$("mode").onchange=refresh;
 $("upload").onclick=async()=>{
  const file=$("uploadFile").files[0];if(!file)return;
  if(file.size>95000000){setText("uploadStatus","Original over 95MB: multipart upload not yet supported. File unchanged.",true);return}
  $("upload").disabled=true;
  try{
   setText("uploadStatus","Storing original bytes without processing…");
   const original=new Uint8Array(await file.arrayBuffer());
   const digest=x=>crypto.subtle.digest("SHA-256",x).then(buffer=>Array.from(new Uint8Array(buffer),b=>b.toString(16).padStart(2,"0")).join(""));
   const checksum=await digest(original);
   const resp=await api("/api/library/assets",{method:"POST",headers:{"content-type":file.type,"x-file-name":file.name,"x-original-sha256":checksum},body:file});
   const fetched=await fetch(path(resp.id)+"/original",{credentials:"same-origin",cache:"no-store"});
   if(!fetched.ok)throw Error("Original read-back HTTP "+fetched.status);
   const recovered=new Uint8Array(await fetched.arrayBuffer());
   if(recovered.byteLength!==original.byteLength||await digest(recovered)!==checksum)
    throw Error("Cloud original failed SHA-256 or exact-byte count verification");
   setText("uploadStatus","ORIGINAL VERIFIED · "+file.name+" · "+resp.byte_size+" bytes · SHA-256 identical. Add tags/photographer to make it searchable.");
   $("mode").value="active";$("query").value="";await refresh();choose(resp.id);await audit();
  }catch(e){setText("uploadStatus","UPLOAD NOT VERIFIED: "+e.message,true)}
  finally{$("upload").disabled=!canEdit()}
 };
 async function audit(){
  try{
   const data=await api("/api/library/activity?limit=200");events=data.events;
   $("events").textContent=events.map(x=>x.created_at+" · "+x.actor+" · "+x.action+" · "+x.asset_id+"\\n"+(x.detail_json||"")).join("\\n\\n")||"No asset events yet.";
  }catch(e){setText("events","AUDIT ERROR: "+e.message,true)}
 }

 $("vivSearch").onclick=async()=>{
  const target=$("vivPhotos");target.replaceChildren();setText("vivStatus","Searching public photo catalogue…");
  try{
   const data=await api("/api/sources/viv?q="+encodeURIComponent($("vivQuery").value.trim()));
   setText("vivStatus",data.results.length+" matching indexed photo(s). Last source refresh: "+(data.source_updated_at||"unknown")+".");
   for(const photo of data.results){
    const card=document.createElement("div");card.className="item";
    if(photo.thumbnail_url&&photo.thumbnail_url.startsWith("https://")){
     const img=document.createElement("img");img.src=photo.thumbnail_url;img.alt=photo.title;img.loading="lazy";card.append(img);
    }
    const title=document.createElement("p");title.textContent=photo.title||"Untitled photograph";card.append(title);
    const credit=document.createElement("small");credit.textContent="Viv Curtis · "+(photo.date_taken||"Date unknown")+" · License: "+photo.license;card.append(credit);
    const link=document.createElement("a");link.href=photo.source_url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="View original on Flickr";card.append(document.createElement("p"),link);
    target.append(card);
   }
  }catch(e){setText("vivStatus","Flickr discovery unavailable: "+e.message+". Existing uploaded originals remain safe.",true)}
 };
 $("audit").onclick=audit;
 $("csv").onclick=()=>{
  const cols=["created_at","actor","action","asset_id","before_json","after_json","detail_json"];
  const quote=x=>'"'+String(x??"").replace(/"/g,'""')+'"';
  const csv=[cols.join(","),...events.map(x=>cols.map(k=>quote(x[k])).join(","))].join("\\n");
  const link=document.createElement("a");link.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));link.download="tivvy-artwork-audit.csv";link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
 };
 (async()=>{try{
  const data=await api("/api/me");role=data.role;$("identity").textContent="Protected connection verified · "+role;$("identity").className="good";
  $("upload").disabled=!canEdit();await refresh();await audit();
 }catch(e){$("identity").textContent="ACCESS FAILED: "+e.message;$("identity").className="bad"}})();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https://live.staticflickr.com https://*.staticflickr.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


function activityLogPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy · Complete activity log</title><style>
 body{background:#161719;color:#eee;margin:0;font:14px system-ui,Arial}main{max-width:1200px;margin:auto;padding:22px}h1{color:#ffda00}
 button,input,select,textarea{background:#2d2f33;color:#fff;border:1px solid #646870;border-radius:4px;padding:10px;font:inherit}
 button{cursor:pointer}button:disabled{opacity:.4}a{color:#ffda00}.box{border:1px solid #54575b;padding:16px;border-radius:8px;margin:15px 0}
 .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}textarea{width:100%}table{width:100%;border-collapse:collapse;font-size:13px;table-layout:fixed}
 td,th{text-align:left;vertical-align:top;border-bottom:1px solid #46484c;padding:12px 10px;overflow-wrap:anywhere;line-height:1.55}tbody tr:nth-child(odd){background:#ffffff06}.event-time{white-space:nowrap}.event-summary{line-height:1.55}.event-detail{margin-top:8px}.event-detail summary{color:#ffda00;cursor:pointer;font-size:12px}.event-detail pre{white-space:pre-wrap;word-break:break-word;background:#111215;padding:10px;border-radius:4px;max-height:350px;overflow:auto}.event-label{background:#34363b;padding:4px 7px;border-radius:4px;display:inline-block}th{color:#ffda00}
 .muted{color:#ccc}.good{color:#90e8a7}.bad{color:#ffa6a6}pre{white-space:pre-wrap;overflow:auto;max-height:300px}
 </style><main><h1>TIVVY · COMPLETE ACTIVITY HISTORY</h1>
 <p>Who did what, when and to which page, layer or original photograph. Times are displayed in the UK timezone; full original UTC timestamps and previous values remain in expandable details.</p>
 <p id="identity">Checking protected access…</p>
 <section class="box"><div class="row"><button id="load">REFRESH ACTIVITY</button><button id="more" disabled>LOAD OLDER EVENTS</button><button id="export">EXPORT ALL CSV AUDIT</button>
 <input id="filter" placeholder="Filter by actor, action, page, note…" style="flex:1;min-width:240px"></div>
 <p id="summary"></p><div style="overflow:auto"><table><colgroup><col style="width:155px"><col style="width:145px"><col style="width:160px"><col style="width:155px"><col></colgroup><thead><tr><th>When (UK)</th><th>Who</th><th>Action</th><th>Where</th><th>Summary / details</th></tr></thead>
 <tbody id="entries"></tbody></table></div></section>
 <section class="box"><h2>Record a project decision or instruction</h2>
 <p class="muted">Notes are attributed to your authenticated account, with an exact time. This does not automatically read ChatGPT messages.</p>
 <select id="issue"><option value="">Choose issue</option></select><textarea rows="3" id="note" placeholder="e.g. Request: retain Viv's full-resolution originals. No compression."></textarea>
 <p><button id="submit" disabled>ADD TIMESTAMPED AUDIT NOTE</button></p><p id="noteStatus"></p>
 </section><p><a href="/artwork-library">ARTWORK LIBRARY</a> · <a href="/cloud-workspace">CLOUD WORKING COPY</a></p>
 </main><script>
 (()=>{"use strict";const $=id=>document.getElementById(id);
 let logs=[],role="",nextOffset=0;
 async function api(url,opts){const response=await fetch(url,{credentials:"same-origin",cache:"no-store",...opts});const d=await response.json();
  if(!response.ok||!d.ok)throw Error(d.error||"HTTP "+response.status);return d}
 function parsed(raw){try{return JSON.parse(raw)}catch{return raw||null}}
 function when(raw){const d=new Date(raw);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(d):String(raw||"—")}
 function who(raw){return String(raw||"Unknown").split("@")[0]}
 function actionLabel(a){return ({"layer.property.change":"Layer edited","issue.save":"Cloud saved","issue.create":"Working copy created","asset.upload":"Artwork uploaded","asset.metadata.update":"Metadata edited","asset.trash":"Moved to Trash","asset.restore":"Restored from Trash","project.note":"Project note","layer.create":"Layer added","layer.delete":"Layer removed","reference.import":"Original PDF page uploaded","reference.replace":"Original PDF page replaced"})[a]||String(a||"Event").replaceAll("."," · ")}
 function short(v,max=130){if(v===null||v===undefined)return "—";const raw=typeof v==="string"?v:JSON.stringify(v);const str=raw.split("\\n").join(" ").trim();return str.length>max?str.slice(0,max-1)+"…":str}
 function synopsis(e){
  const meta=parsed(e.detail_json)||{},before=parsed(e.before_json),after=parsed(e.after_json);
  if(e.action==="layer.property.change")return "Changed "+(meta.field||"property")+": "+short(before,80)+" → "+short(after,100);
  if(e.action==="issue.save")return (meta.summary||"Saved cloud revision")+" · v"+(meta.from_version||"?")+" → v"+(meta.to_version||"?");
  if(e.action==="asset.trash")return "Moved "+short(before?.title||before?.original_filename||"original",100)+" into recoverable Trash";
  if(e.action==="asset.restore")return "Recovered "+short(after?.title||after?.original_filename||"original",100)+" from Trash";
  if(e.action==="asset.metadata.update")return "Updated metadata for "+short(after?.title||e.asset_id,100);
  if(e.action==="project.note")return short(meta.text||"Project note",220);
  if(e.action==="reference.import"||e.action==="reference.replace")return "Verified original source PDF page "+(after?.pdf_page||"?")+" · "+(after?.byte_size||"?")+" bytes · SHA-256 stored";
  if(e.action==="asset.upload")return "Stored original image "+short(after?.original_filename||e.asset_id,100);
  return short(meta.summary||meta.text||e.action,200);
 }
 function full(e){return ["UTC: "+e.created_at,"Account: "+e.actor,"Action: "+e.action,"Issue: "+(e.issue_id||"—"),"Page: "+(e.target_page_id||"—"),"Layer: "+(e.target_layer_id||"—"),"Artwork: "+(e.asset_id||"—"),"Details: "+(e.detail_json||"—"),"Before: "+(e.before_json||"—"),"After: "+(e.after_json||"—")].join("\\n")}
 function filtered(){const q=$("filter").value.toLowerCase().trim();return q?logs.filter(e=>JSON.stringify(e).toLowerCase().includes(q)):logs}
 function display(){
  const items=filtered();$("entries").replaceChildren();$("summary").textContent=items.length+" event(s) shown · Newest first · Load older events for complete history";
  for(const e of items){
   const tr=document.createElement("tr");
   for(const [value,kind] of [[when(e.created_at),"event-time"],[who(e.actor),"event-who"],[actionLabel(e.action),"event-label"],[e.target_page_id||e.asset_id||e.issue_id||"—","event-where"]]){
    const td=document.createElement("td");if(kind==="event-label"){const span=document.createElement("span");span.className=kind;span.textContent=value;td.append(span)}else{td.className=kind;td.textContent=value}tr.append(td);
   }
   const td=document.createElement("td"),summary=document.createElement("div");summary.className="event-summary";summary.textContent=synopsis(e);td.append(summary);
   const details=document.createElement("details");details.className="event-detail";
   const toggle=document.createElement("summary");toggle.textContent="Full details / before & after";details.append(toggle);
   const pre=document.createElement("pre");pre.textContent=full(e);details.append(pre);td.append(details);tr.append(td);$("entries").append(tr);
  }
 }
 async function load(append=false){
  if(!append){nextOffset=0;logs=[]}
  try{
   const r=await api("/api/activity?limit=300&offset="+nextOffset);
   logs.push(...r.events);nextOffset=r.next_offset;$("more").disabled=!r.has_more;display();
  }catch(e){$("summary").textContent="Audit fetch failed: "+e.message}
 }
 $("load").onclick=()=>load(false);
 $("more").onclick=()=>load(true);
 $("filter").oninput=display;
 $("export").onclick=async()=>{
  const button=$("export");button.disabled=true;
  const fields=["created_at","actor","kind","action","issue_id","asset_id","target_page_id","target_layer_id","before_json","after_json","detail_json"];
  const quote=x=>'"'+String(x??"").replace(/"/g,'""')+'"';
  try{
   const all=[];let offset=0;let batches=0;
   do{
    const r=await api("/api/activity?limit=300&offset="+offset);
    all.push(...r.events);offset=r.next_offset;batches++;
    $("summary").textContent="Preparing full audit export: "+all.length+" events…";
    if(!r.has_more)break;
    if(batches>=4000)throw Error("Export reached a safety limit; contact admin for archival export");
    await new Promise(resolve=>setTimeout(resolve,0));
   }while(true);
   const csv=[fields.join(","),...all.map(x=>fields.map(k=>quote(x[k])).join(","))].join("\\n");
   const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));
   a.download="tivvy-complete-activity-"+new Date().toISOString().slice(0,10)+".csv";a.click();
   setTimeout(()=>URL.revokeObjectURL(a.href),15000);display();
  }catch(e){$("summary").textContent="Full audit export failed: "+e.message}
  finally{button.disabled=false}
 };
 $("submit").onclick=async()=>{
  try{const text=$("note").value.trim(),issue_id=$("issue").value;
   if(!issue_id||!text)throw Error("Select an issue and enter a note");
   const r=await api("/api/activity/notes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text,issue_id})});
   $("note").value="";$("noteStatus").textContent="Saved by "+r.actor+" at "+r.created_at;await load();
  }catch(e){$("noteStatus").textContent="Note not saved: "+e.message}
 };
 (async()=>{try{const me=await api("/api/me");role=me.role;$("identity").textContent="Authenticated as "+role;
  $("submit").disabled=!["admin","editor"].includes(role);
  const issues=await api("/api/issues");for(const x of issues.issues)$("issue").add(new Option(x.title,x.id));
  await load();
 }catch(e){$("identity").textContent="Access failed: "+e.message}})();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


function sourcesHubPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy · Programme data sources</title><style>
 body{background:#17181a;color:#eee;margin:0;font:14px system-ui,Arial}main{max-width:1150px;margin:auto;padding:24px}h1{color:#ffda00}
 section{border:1px solid #505256;padding:16px;border-radius:8px;margin:15px 0}h2{color:#ffda00;font-size:19px}
 button,input{font:inherit;background:#313337;color:#fff;padding:10px;border:1px solid #62646b;border-radius:4px}
 button{cursor:pointer}a{color:#ffda00}.muted{color:#ccc}.good{color:#9ce9ae}.bad{color:#ffaaaa}
 .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px}
 .card{border:1px solid #55575c;border-radius:6px;padding:12px;background:#222326}
 .card p{margin:5px 0}small{color:#bbb}pre{white-space:pre-wrap;max-height:270px;overflow:auto}
 </style><main><h1>TIVVY · LIVE SOURCE HUB</h1>
 <p>Bring existing match feeds and image catalogues into programme research. This is a read-only source browser, not an automatic overwrite of published match facts or artwork.</p>
 <p id="identity">Checking staff login…</p>
 <section><h2>Matchday feeds</h2>
 <p class="muted">Reuses the existing Tivvy Live collector: Southern League's match feed, optional FootballWebPages cross-check and authorised club X API updates. No duplicate X scraping or second paid polling system.</p>
 <label for="date">Match date</label> <input id="date" type="date"><button id="load">LOAD MATCHDAY SOURCES</button>
 <p id="status"></p><div class="grid" id="summary"></div>
 <h3>Southern League matches</h3><div class="grid" id="matches"></div>
 <h3>FootballWebPages cross-check</h3><div class="grid" id="fwp"></div>
 <h3>Official club X posts</h3><div id="posts"></div>
 </section>
 <section><h2>Viv Curtis photography</h2><p>The existing hourly Flickr catalogue supplies searchable public album titles, photographs and photographer metadata, with links back to original sources.</p>
 <a href="/artwork-library">SEARCH VIV'S PHOTO CATALOGUE AND SAVED ORIGINAL ARTWORK</a></section>
 <section><h2>Other feeds</h2><p><strong>ESPN:</strong> Not connected in this verified collector. We can add a compliant source adapter once its data endpoint and permitted use are confirmed.</p>
 <p>Source priority: Southern League verified fixtures/results, FootballWebPages as a cross-check where configured, X for club announcements with provenance. Conflicting sources should be flagged for review rather than silently replacing programme text.</p></section>
 <p><a href="/cloud-workspace">EDIT CLOUD WORKING COPY</a> · <a href="/activity-log">AUDIT HISTORY</a></p>
 </main><script>
 (()=>{"use strict";const $=id=>document.getElementById(id);
 async function api(url){const r=await fetch(url,{credentials:"same-origin",cache:"no-store"});const x=await r.json();if(!r.ok||!x.ok)throw Error(x.error||"HTTP "+r.status);return x}
 function div(text,parent,cls="card"){const e=document.createElement("div");e.className=cls;e.textContent=text;parent.append(e);return e}
 function fixture(x){
  const score=x.score&&x.score.home!==undefined?String(x.score.home)+"–"+String(x.score.away):"—";
  return (x.home||"?")+" "+score+" "+(x.away||"?")+" · "+(x.status||"unknown");
 }
 $("date").value=new Date().toISOString().slice(0,10);
 $("load").onclick=async()=>{
  const date=$("date").value;if(!date)return;
  for(const id of ["summary","matches","fwp","posts"])$(id).replaceChildren();
  $("status").textContent="Reading existing collector for "+date+"…";
  try{
   const data=await api("/api/sources/live?date="+encodeURIComponent(date));
   const feed=data.data||{},league=feed.matchday||{},fwp=feed.fwp||{},x=feed.x||{};
   div("Southern League · "+(league.status||"not available")+" · checked "+(league.checkedAt||"not recorded"),$("summary"));
   div("FootballWebPages · "+(fwp.status||"not available")+" · checked "+(fwp.checkedAt||"not recorded"),$("summary"));
   div("Club X API · "+(x.status||feed.xCollectionMode||"not available")+" · checked "+(x.checkedAt||"not recorded"),$("summary"));
   const matches=[...(league.featured?[league.featured]:[]),...(league.matches||[])];
   for(const row of matches.slice(0,100))div(fixture(row)+" · "+(row.competition||"competition not classified"),$("matches"));
   if(!matches.length)div("No league matches supplied for this date; don't infer a nil-nil result.",$("matches"));
   for(const row of (fwp.matches||[]).slice(0,100))div(fixture(row),$("fwp"));
   if(!(fwp.matches||[]).length)div(fwp.warning||"No FootballWebPages cross-check supplied.",$("fwp"));
   for(const row of (x.posts||[]).slice(0,40)){
    const card=document.createElement("div");card.className="card";
    const header=document.createElement("strong");header.textContent="Official club X · "+(row.createdAt||"time unavailable");card.append(header);
    const message=document.createElement("p");message.textContent=row.text||"";card.append(message);$("posts").append(card);
   }
   if(!(x.posts||[]).length)div("No X posts returned; check whether this date is within the enabled collection window.",$("posts"));
   $("status").textContent="Source view loaded. Date "+date+". Always verify conflicts before publishing.";
  }catch(e){$("status").textContent="Source retrieval unavailable: "+e.message}
 };
 (async()=>{try{const me=await api("/api/me");$("identity").textContent="Protected login verified · "+me.role}
 catch(e){$("identity").textContent="Access unavailable: "+e.message}})();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


async function originalFullEditorFrame(url,env){
 const issueId=url.searchParams.get("cloudIssue")||"";
 const pageId=url.searchParams.get("page")||"";
 if(url.searchParams.get("cloudTrial")!=="1"||!/^work_[a-f0-9]{32}$/.test(issueId)||!safeId(pageId))
  return failure("A valid isolated cloud working copy and page are required",400);
 const issue=await requireIssue(env,issueId);
 if(!issue)return failure("Cloud working copy not found",404);
 // The full, approved V3 renderer is fetched from this repository's source.
 // It runs within this Access-protected Worker origin; the GitHub Pages
 // browser draft database and published site are not changed.
 const upstream="https://raw.githubusercontent.com/nickabull/Tiverton-Town-Control-Centre/295638e96be5e9016d78b3685e8ec4498043e539/programme-designer-v3-editor.html";
 let res;try{res=await fetch(upstream,{cf:{cacheTtl:60}})}catch{return failure("Original V3 editor source temporarily unavailable",503)}
 if(!res.ok)return failure("Original V3 editor source not published: HTTP "+res.status,503);
 let html=await res.text();
 if(html.length<100000||html.length>2500000||!html.includes("V3_CLOUD_TRIAL")||!html.includes("tivvy-v3-ready"))
  return failure("Full editor source failed integrity markers; refusing fallback renderer",503);
 // The native editor references these two scripts relative to its original
 // GitHub Pages URL. The protected Worker serves the HTML on another origin.
 // Load only these exact repository-owned dependencies, before the editor,
 // and fail closed if either is unavailable. Never render a partial draft.
 const dependencies=[
  {tag:'<script src="tivvy-results-matrix-layer.js?v=3.0.1-verified"></script>',file:"tivvy-results-matrix-layer.js",marker:"window.TivvyMatrix="},
  {tag:'<script src="tivvy-v3-league-table-layer.js?v=3.6.5"></script>',file:"tivvy-v3-league-table-layer.js",marker:"window.TivvyV3Standings="}
 ];
 try{
  const scripts=await Promise.all(dependencies.map(async d=>{
   const response=await fetch("https://raw.githubusercontent.com/nickabull/Tiverton-Town-Control-Centre/b4d38eef00985c8cf7f98b72ea32b9782e8ad831/"+d.file,{cf:{cacheTtl:60}});
   if(!response.ok)throw Error("Renderer dependency unavailable: "+d.file);
   const code=await response.text();
   if(code.length<1000||code.length>200000||!code.includes(d.marker)||/<\/script/i.test(code))throw Error("Renderer dependency failed integrity checks: "+d.file);
   return code;
  }));
  for(let i=0;i<dependencies.length;i++){
   if(html.split(dependencies[i].tag).length!==2)throw Error("Native editor renderer dependency tag changed");
   html=html.replace(dependencies[i].tag,()=>"<script>"+scripts[i]+"</script>");
  }
 }catch(e){return failure(String(e.message||e),503)}
 return new Response(html,{headers:{
  "content-type":"text/html; charset=utf-8","cache-control":"no-store",
  "x-content-type-options":"nosniff","referrer-policy":"no-referrer",
  "content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https://raw.githubusercontent.com/nickabull/Tiverton-Town-Get-Player-Info/main/assets/locked-crests/; connect-src 'self' https://nickabull.github.io/Tiverton-Town-Get-Results/; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
 }});
}
function fullDesignerTrialPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Can'tva · Tivvy Programme Designer V3.7</title><link href="https://fonts.googleapis.com/css2?family=Antonio:wght@400;500;600;700&display=swap" rel="stylesheet">
 <style>
 *{box-sizing:border-box}html,body{margin:0;background:#141517;color:#f2f2f3;font:13px system-ui,Arial}
 header{display:flex;flex-direction:column;gap:7px;padding:8px 12px;border-bottom:3px solid #ffda00;background:#17181b}header .brandbar,header .toolbar{display:flex;align-items:center;gap:7px;flex-wrap:wrap}header .brandbar{gap:10px}header .brandbar img{width:46px;height:46px;object-fit:contain}header .wordmark{width:126px;height:46px;flex:none}header h1{font-family:Arial,sans-serif;font-size:17px;line-height:1.2;border-left:1px solid #ffda00;padding-left:10px}header h1 small{display:block;color:#d4d4d4;font-size:11px;letter-spacing:1.5px}header .toolbar button,header .toolbar select,header .toolbar a{font-family:Arial,sans-serif;min-height:32px;padding:6px 10px;display:inline-flex;align-items:center;justify-content:center;line-height:18px;white-space:nowrap}header .toolbar a{background:#2e3136;border:1px solid #666971;border-radius:4px;text-decoration:none}header #working,header #pages{flex:1;min-width:170px;max-width:420px}header #cloudStatus{min-width:170px;font-family:Arial,sans-serif}
 h1{font-size:19px;color:#ffda00;margin:0 10px 0 0}p{margin:0}
 button,select{background:#2e3136;color:white;padding:9px;border:1px solid #666971;border-radius:4px;font:inherit}
 button{cursor:pointer}button:disabled{opacity:.5;cursor:not-allowed}button.gold{background:#ffda00;color:#161616;font-weight:bold}
 #state{padding:9px 16px;min-height:40px;color:#d5d6db;border-bottom:1px solid #444}
 #state.good{color:#95e7a5}#state.bad{color:#ffabab}
 #conflict{display:none;padding:14px 16px;background:#351f20;border-bottom:2px solid #e39b47;color:#fff}
 #conflict.visible{display:block}#conflict strong{color:#ffd27d}
 #conflict button{margin:8px 8px 0 0}#conflict p{margin-top:6px;line-height:1.5}
 body{height:100dvh;display:flex;flex-direction:column;overflow:hidden}header,#state,#conflict{flex:none}#workspace{display:flex;align-items:stretch;flex:1;min-height:0}#navSticky{flex:none;font-family:Arial,sans-serif}#navigation h2,#navigation button,#navigation input,#pageCount,#pageListHint{font-family:Arial,sans-serif}#state{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#navigation{width:245px;flex:0 0 245px;background:#202226;border-right:1px solid #555;padding:10px;height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden}#navigation[hidden]{display:none}#navigation button{width:100%;text-align:left;margin:2px 0;padding:7px}#navigation button.active{border-color:#ffda00;color:#ffda00}#navigation h2{font-size:13px;color:#ffda00;margin:8px 0}#navigation .warning{color:#ffd27d;font-size:12px}#frame{flex:1;min-width:0;width:100%;height:100%;min-height:0;border:0;display:block}#frame[hidden]{display:none}
 #initial{max-width:800px;margin:70px auto;border:1px solid #56575d;padding:22px;border-radius:7px}
 #initial h2{color:#ffda00}a{color:#ffda00}
 #pageList .pageItem{display:flex;align-items:center;gap:8px;min-height:70px}
 .miniPage{width:42px;height:60px;flex:0 0 42px;position:relative;overflow:hidden;background:white;color:#111;border:1px solid #777}
 .miniCanvas{position:absolute;width:595px;height:842px;transform:scale(.069);transform-origin:top left;overflow:hidden;background:white}
 .miniCanvas div{position:absolute;overflow:hidden;white-space:pre-wrap}
 .miniCanvas img{width:100%;height:100%;display:block}
 .miniNote{font:9px system-ui;color:#555}
 #jumpPage{width:72px;background:#303238;color:white;border:1px solid #666;padding:7px}
 #navigation .jumpRow{display:flex;align-items:center;gap:5px;margin:6px 0}
 #navigation .jumpRow button{width:auto}
 #navScroll{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;overscroll-behavior:contain}
 #navSticky .pageManage{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin:6px 0}
 #navSticky .pageManage button{width:auto;padding:6px 3px;font-size:10px;font-weight:700}
 #pageList .pageItem.floated{opacity:.68;border-style:dashed}
 #pageList .pageItem.floated.active{opacity:1}
 #pageCount,#pageListHint{font-family:Arial,sans-serif;font-size:12px;line-height:18px;min-height:18px;color:#bbb;margin:0}#pageCount{margin-top:5px}#pageListHint{margin-bottom:6px}
 #navSticky{flex:0 0 auto;background:#202226;padding:0 0 8px;border-bottom:1px solid #555}#navSticky h2,#navSticky .jumpRow label,#navSticky button{font-family:Arial,sans-serif}#navSticky h2{font-size:15px}#navSticky .pageManage button{font-size:12px;line-height:16px;min-height:30px}
 #artInventory{max-height:85vh;width:min(900px,95vw);overflow:auto;background:#202226;color:white;border:2px solid #ffda00;padding:18px}
 #artInventory::backdrop{background:#000b}
 #artInventoryList{max-height:55vh;overflow:auto}
 #artInventoryList p{padding:8px;border-bottom:1px solid #555;overflow-wrap:anywhere}
 #artworkDialog{width:min(1080px,95vw);max-height:90vh;overflow:auto;background:#202226;color:#fff;border:2px solid #ffda00;border-radius:7px;padding:18px}
 #artworkDialog::backdrop{background:#000b}
 #artworkDialog h2{color:#ffda00;margin-top:0}
 #artworkDialog label{display:block;margin:9px 0;font-weight:600}
 #artworkDialog input:not([type=file]):not([type=checkbox]),#artworkDialog select,#artworkDialog textarea{width:100%;box-sizing:border-box;background:#141517;color:white;border:1px solid #777;padding:8px;margin-top:3px;font:inherit}
 #artworkDialog textarea{min-height:65px}
 #artworkDialog .artRow{display:flex;gap:8px;align-items:center}
 #artworkDialog .artRow>*{flex:1}
 #artworkResults{max-height:230px;overflow:auto}
 #artworkResults button{display:block;width:100%;text-align:left;margin:4px 0}
 #artworkResults button.artVivResult{display:grid;grid-template-columns:72px minmax(0,1fr);gap:8px;align-items:center;overflow-wrap:anywhere}
 #artworkResults .artVivResult img{width:72px;height:52px;object-fit:contain;background:#141517}
 #artVivOptions{margin:8px 0}
 #artworkDialog .artPickerGrid{display:grid;grid-template-columns:minmax(180px,1fr) minmax(260px,1.65fr);gap:12px}
 @media(max-width:640px){#artworkDialog .artPickerGrid{grid-template-columns:1fr}#artworkDialog .artRow{flex-wrap:wrap}}
 #artVivSource{color:#ffe051}
 #artworkResults button.chosen{border-color:#ffda00;color:#ffda00}
 #artworkStatus{padding:10px 0;color:#ffd27d;white-space:pre-wrap}
 #proofAlert{margin:6px 0;padding:7px;background:#292b30;border:1px solid #777;border-radius:4px;font-size:11px;line-height:1.4}#proofAlert[data-level="red"]{border-color:#ee7979;color:#ffb1b1}#proofAlert[data-level="amber"]{border-color:#e9bb66;color:#ffd27d}#proofAlert button{font-size:10px}#proofDialog{background:#202226;color:#eee;border:2px solid #ffda00;border-radius:7px;padding:16px}#proofDialog::backdrop{background:#000b}#proofDialog h2{color:#ffda00}#proofResults p{padding:9px 0;border-bottom:1px solid #555;line-height:1.5}#proofResults button{padding:5px;margin:4px;font-size:11px}#proofResults u{color:#ffabab}#pageList .pageItem[data-proof="red"] .pageLabel::after{content:" · !";color:#ff9393;font-weight:bold}#pageList .pageItem[data-proof="amber"] .pageLabel::after{content:" · !";color:#ffd27d;font-weight:bold}
 /* The cloud shell and native frame share the same UI-only typography rules. */
 :root{--editor-display-font:Arial,sans-serif;--editor-reading-font:Arial,sans-serif}
 body{font-family:var(--editor-reading-font)}
 :is(h1,h2,h3,h4,button,summary),header .toolbar a,#navSticky .jumpRow label{font-family:var(--editor-display-font)}
 header #cloudStatus,#navSticky,#navigation #jumpPage,#pageCount,#pageListHint,:is(input,select,textarea),[role="status"],[aria-live]{font-family:var(--editor-reading-font)}
 #working,#pages{font-family:var(--editor-display-font)}
 </style>
 <header><div class="brandbar"><img src="https://raw.githubusercontent.com/nickabull/Tiverton-Town-Get-Player-Info/main/assets/locked-crests/tivertontown.png" alt="Tiverton Town FC"><svg class="wordmark" viewBox="0 0 240 88" role="img" aria-label="Can'tva"><path fill="#f4f4f4" fill-rule="evenodd" d="M70,32 73,35 72,44 67,54 64,57 61,58 58,55 58,48 62,37 67,32ZM151,13 145,13 141,22 139,24 135,24 135,26 138,26 139,29 137,33 134,49 136,55 139,57 147,56 156,46 156,41 154,45 147,52 144,52 142,50 142,44 147,27 148,26 155,26 156,23 150,23 149,22 152,14ZM6,53 7,58 12,66 19,70 30,70 40,65 46,59 49,54 51,59 56,63 60,63 64,61 69,55 72,60 79,61 87,53 88,54 88,59 93,60 95,59 96,52 99,44 104,36 109,31 112,32 108,45 108,55 111,58 116,58 120,56 125,50 129,43 129,41 128,40 123,49 119,53 117,53 115,51 115,48 120,34 120,28 117,25 110,26 101,36 100,33 102,28 101,27 94,27 91,42 88,48 81,56 79,56 78,55 78,48 84,29 80,28 77,29 75,32 73,30 67,28 61,30 56,34 51,43 50,48 40,60 32,64 26,64 20,60 17,54 17,38 22,24 26,18 33,11 37,9 44,9 47,13 47,20 43,27 44,29 50,27 54,21 54,12 53,10 46,5 38,4 26,8 14,20 10,27 7,36Z"/><path fill="#ffce00" fill-rule="evenodd" d="M68,84 78,80 94,76 110,74 111,73 119,73 120,72 131,72 132,71 168,71 169,72 185,73 201,77 191,72 173,67 159,66 158,65 129,65 128,66 113,67 108,69 96,71 82,76ZM208,26 210,28 211,32 210,37 204,48 200,51 197,51 195,48 195,42 198,33 203,27ZM157,48 158,52 161,56 167,56 173,52 181,40 187,40 188,41 187,42 187,49 188,52 193,56 200,55 206,49 208,51 208,53 213,56 219,54 224,49 229,41 229,39 228,38 224,45 218,51 216,51 215,50 215,42 222,25 221,23 216,23 213,26 209,23 201,23 197,25 192,30 190,35 185,39 182,37 184,33 185,26 181,22 176,26 176,34 178,37 176,42 169,51 166,51 165,50 165,36 168,25 167,24 161,24 159,26ZM133,7 128,7 125,10 125,13 129,17 128,22 124,26 129,25 134,18 135,10Z"/></svg><h1>TIVVY PROGRAMME DESIGNER<small>V3.7 · CLOUD EDITION</small></h1></div><div class="toolbar"><select id="working"><option value="">Choose separate cloud working copy</option></select>
 <button id="open">OPEN</button><select id="pages" disabled><option value="">Choose page</option></select>
 <button id="save" class="gold" disabled>SAVE CLOUD REVISION</button>
 </div><div class="toolbar"><span id="cloudStatus" role="status" style="font-weight:700;color:#ffd27d">Cloud not opened</span><button id="backupNow" disabled>DOWNLOAD RECOVERY JSON</button><a href="/editorial-import" target="_blank" rel="noopener">EDITORIAL IMPORT</a><button id="refresh" disabled>RELOAD CLOUD COPY</button><button id="check" disabled>CHECK FOR OTHER EDITS</button>
 <button id="downloadProgramme" class="gold" disabled>DOWNLOAD PROGRAMME</button><button id="proofOpen" disabled>EDITORIAL CHECK</button><button id="assistantOpen" disabled>ASK TIVVY</button><button id="productionOpen" class="gold" disabled>⚡ PRODUCTION CENTRE</button></div><div class="toolbar"><button id="reviewArtwork" disabled>ARTWORK INVENTORY</button><a id="referenceMigrationLink" href="/reference-migration">REFERENCE PAGES</a>
 <button id="viewReference" disabled>VIEW SOURCE PDF PAGE</button>
 <a href="/cloud-workspace">PREVIOUS CLOUD WORKSPACE</a></div></header>
 <div id="state" role="status">Verifying cloud access and listing working copies…</div>
 <section id="conflict" role="alert" aria-live="assertive">
 <strong id="conflictTitle">A newer cloud revision exists.</strong>
 <p id="conflictDescription">Nothing has been overwritten. Your unsaved work is preserved in this tab and, where possible, in a local recovery copy.</p>
 <button id="exportRecovery">DOWNLOAD UNSAVED RECOVERY JSON</button>
 <button id="discardAndReload">DISCARD THIS TAB'S CHANGES AND LOAD LATEST CLOUD VERSION</button>
 </section>
 <div id="initial"><h2>Your original editing tools, without the old browser storage dependency</h2>
 <p>Open a previously created separate cloud working copy. The full V3 editor will appear unchanged, with its typography, rich text, layer controls, resizing and zoom. Changes are automatically sent to D1 with a read-back confirmation and local browser recovery.</p>
 <p style="margin-top:12px"><strong>Cloud edition:</strong> your original GitHub Pages drafts and historical cloud archive are not changed. Reference PDF pages can be imported from the ORIGINAL ZIP using the REFERENCE PAGES link; native preview/tracing only activates after verified import. Brand-new embedded images still require cloud asset registration.</p></div>
 <div id="workspace"><aside id="navigation" hidden><div id="navSticky"><h2>PROGRAMME PAGES</h2><div class="jumpRow"><label for="jumpPage">JUMP TO</label><input id="jumpPage" type="number" min="1" step="1" placeholder="Page" aria-label="Jump to included programme page"><button id="jumpGo">GO</button></div><div class="pageManage"><button type="button" id="renamePage" disabled>RENAME PAGE</button><button type="button" id="floatPage" disabled>FLOAT PAGE</button><button id="newPage" disabled>+ PAGE</button><button id="duplicatePage" disabled>DUPLICATE PAGE</button><button id="pageUp" disabled>↑ MOVE PAGE</button><button id="pageDown" disabled>↓ MOVE PAGE</button><button id="deletePage" disabled>DELETE PAGE</button><button id="recoverPage" disabled>RECOVER PAGE</button></div><p id="pageCount" aria-live="polite"></p><p id="pageListHint">↑ ↓ on page list · previews show current layers</p></div><div id="navScroll"><section id="proofAlert" hidden aria-live="polite"><button type="button" id="proofAlertX" aria-label="Dismiss page warning" style="float:right;padding:2px 8px;width:auto">×</button><strong id="proofAlertTitle"></strong><p id="proofAlertText"></p><button id="proofAlertReview" type="button">REVIEW ERRORS</button><button id="proofAlertLater" type="button">DISMISS FOR NOW</button></section><div id="pageList"></div><details><summary style="cursor:pointer">Legacy page tools</summary><button id="convertLegacy" class="gold" disabled>USE ORIGINAL PAGE ARTWORK</button><p id="convertHint" style="font-size:11px;margin:6px 0"></p></details><h2>EDITORIAL CHECK · CURRENT PAGE</h2><label><input type="checkbox" id="proofLines" checked> Red underlines</label><div id="editorialWarnings" aria-live="polite"></div></div></aside><iframe id="frame" title="Tivvy Programme Designer" hidden></iframe></div>
 <dialog id="productionDialog" style="width:min(1050px,94vw);max-height:88vh;background:#202226;color:#fff;border:2px solid #ffda00;border-radius:8px;padding:20px;overflow:auto"><button id="productionClose" style="float:right" aria-label="Close production centre">×</button><h2 style="color:#ffda00">TIVVY · PROGRAMME MISSION CONTROL</h2><p id="productionRevision"></p><p style="margin:8px 0">Verified matrix, standings, date captions and dependent team summaries. Other sections are checks only. Manual artwork and overrides are protected.</p><label>Matchday source date <input id="productionDate" type="date"></label> <span id="fixtureSuggestion" aria-live="polite" style="display:block;margin:7px 0"></span><button id="productionRun" class="gold" style="font-size:18px;padding:15px">⚡ RUN PRODUCTION CHECKS</button><details id="productionCover" open style="margin:12px 0;padding:12px;border:1px solid #777;border-radius:8px"><summary><strong>1. Cover · fixture, issue number and crest</strong></summary><p>Keep the photo and crop you’ve chosen. The fixture date above supplies the opponent, date and kick-off. Enter the issue number and optionally name the cover player.</p><label>Issue number <input id="coverIssue" type="text" inputmode="numeric" maxlength="3" size="5"></label> <label>Cover player (optional) <input id="coverPlayer" type="text" maxlength="50" placeholder="Keep current name"></label> <button type="button" id="coverPreview">PREVIEW COVER</button> <button type="button" id="coverApply" class="gold" disabled>APPLY COVER UPDATE</button><p id="coverStatus" role="status"></p><ul id="coverDiff"></ul></details><p id="productionStatus" role="status" style="margin:10px 0"></p><section style="padding:12px;background:#17191c;border:1px solid #666;margin:12px 0"><strong id="missionVerdict" style="font-size:22px;color:#ffd200">STANDBY</strong><p id="missionCount"></p><progress id="missionBar" max="4" value="0" style="width:100%;height:24px;accent-color:#ffd200"></progress><p id="missionReadiness"></p><div id="missionLog" role="log" style="max-height:130px;overflow:auto"></div></section><div id="productionGrid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(255px,1fr));gap:8px"></div><details style="margin:12px 0"><summary>Technical audit log / exact changes</summary><section id="productionDataPreview" aria-live="polite"></section></details><label><input type="checkbox" id="productionDataConsent" disabled> Approve displayed data and dependent text changes, including reviewed standings overrides.</label> <button id="productionApply" class="gold" disabled style="font-size:19px;padding:15px">🚀 LAUNCH PROGRAMME REFRESH</button><p style="margin:12px 0"><label><input id="productionApproval" type="checkbox" disabled> I have reviewed this revision, including manually sourced content and artwork.</label></p><button id="productionExport" disabled>OPEN PDF / PNG EXPORT</button><button id="productionProof">EDITORIAL HEALTH CHECK</button></dialog><aside id="assistantPanel" hidden style="position:fixed;right:14px;bottom:14px;width:min(360px,90vw);max-height:75vh;overflow:auto;z-index:1100;background:#24262a;border:2px solid #ffda00;border-radius:8px;padding:14px;box-shadow:0 6px 24px #0009"><button id="assistantClose" style="float:right" aria-label="Close assistant">×</button><h2 style="color:#ffda00;font-size:16px">ASK TIVVY</h2><p id="assistantContext"></p><p style="margin:8px 0;color:#ccc">Local commands · no external AI connection. Try “swap page 3 with page 29”, “move page 12 to page 20”, “float page 17”, or “rename page: New title”, “float page”, “include page”, or “replace text: old wording → new wording”.</p><div id="assistantLog" role="log" aria-live="polite" style="white-space:pre-wrap;max-height:230px;overflow:auto"></div><textarea id="assistantInput" rows="3" maxlength="2000" style="width:100%;margin:8px 0" placeholder="What would you like to change?"></textarea><button id="assistantPrepare">PREVIEW CHANGE</button> <button id="assistantApply" class="gold" disabled>APPLY CHANGE</button><button id="assistantCancel" disabled>CANCEL</button><hr><h3 style="color:#ffda00">REQUEST WORK ON THIS PAGE</h3><p>Save a private page-specific request. Supported cover requests can be applied here after review. Other requests are recorded for manual review; automated assistant dispatch is not connected.</p><button id="assistantQueue" type="button" class="gold">QUEUE PAGE REQUEST</button> <button id="assistantQueueRefresh" type="button">VIEW QUEUED</button><div id="assistantQueueLog" role="status" style="margin-top:8px"></div></aside><section id="liveProofAlert" hidden role="status" style="position:fixed;top:105px;right:24px;z-index:1000;width:min(390px,85vw);background:#303236;border:2px solid #ffda00;color:#fff;padding:12px;box-shadow:0 5px 20px #0008;border-radius:5px"><button type="button" id="liveProofClose" aria-label="Dismiss editorial notification" style="float:right;padding:2px 8px">×</button><strong style="color:#ffda00">EDITORIAL CHECK · NEW FINDING</strong><div id="liveProofRows"></div></section><dialog id="proofDialog" style="max-width:850px;width:90vw;max-height:80vh;overflow:auto"><h2>EDITORIAL HEALTH CHECK · WHOLE PROGRAMME</h2><p id="proofSummary"></p><button id="proofClose">CLOSE</button> <button id="proofAddName">TEACH NAME VARIATION</button><div id="proofResults"></div></dialog>
 <dialog id="artworkDialog"><h2>TIVVY · ADD / REPLACE ARTWORK</h2><p id="artworkTarget"></p><div class="artRow"><button id="artNew" class="gold">UPLOAD NEW ARTWORK</button><button id="artExisting">SEARCH ARTWORK LIBRARY</button><button id="artViv">SEARCH VIV’S FLICKR</button></div><section id="artUpload"><label>Original image <input id="artFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif"></label><label>Artwork title<input id="artTitle" maxlength="160"></label><div class="artRow"><label>Category<select id="artCategory"><option>Promotional artwork</option><option>Match photograph</option><option>Player graphic</option><option>Sponsor advert</option><option>Club crest</option><option>Background / branding</option><option>Other</option></select></label><label>Photographer / artwork credit<input id="artCredit" maxlength="160"></label></div><label>Opponent / fixture<input id="artFixture" maxlength="180"></label><label>Description<textarea id="artDescription" maxlength="1200"></textarea></label><label>Search tags (comma separated)<input id="artTags" maxlength="600"></label></section><section id="artSearch" hidden><div class="artRow"><input id="artQuery" aria-label="Search artwork" placeholder="Search titles, tags, credits…"><button id="artFind">SEARCH</button></div><div id="artVivOptions" hidden><label>Flickr album <select id="artVivAlbum"><option value="">All Flickr albums</option></select></label><label><input id="artVivRights" type="checkbox"> I have permission to use this photo in the programme. Credit: Viv Curtis.</label><div class="artRow" id="artVivPaging" hidden><button id="artVivPrev" type="button" disabled>PREVIOUS</button><span id="artVivRange"></span><button id="artVivNext" type="button" disabled>NEXT</button></div></div><div class="artPickerGrid"><div id="artworkResults"></div><div><img id="artPreview" hidden alt="Selected artwork preview" style="width:100%;height: min(42vh,440px);object-fit:contain;background:#141517"><p id="artPreviewLabel">Choose an image to preview it.</p><a id="artVivSource" hidden target="_blank" rel="noopener noreferrer">View original on Flickr</a></div></div></section><label>Layer name in programme<input id="artLayerName" maxlength="90"></label><label id="artPlacementLabel">Placement<select id="artPlacement"><option value="auto">Automatic · A4 fills page</option><option value="full">Fit to full A4 page</option><option value="standard">Standard image layer</option></select></label><p id="artworkStatus" role="status"></p><div class="artRow"><button id="artInsert" class="gold">VERIFY &amp; INSERT</button><button id="artCancel">CANCEL</button></div></dialog>
 <dialog id="artInventory"><h2 style="color:#ffda00">ARTWORK INVENTORY · CURRENT PROGRAMME</h2><p>Review unique artwork references and suggested names from the pages and layers using them. No metadata or image bytes are changed by this review. Archived artwork needs separate safe library registration.</p><p id="artInventorySummary"></p><div id="artInventoryList"></div><p><button id="inventoryDownload" class="gold">DOWNLOAD METADATA REVIEW</button> <a href="/artwork-library" target="_blank" rel="noopener">Open Artwork Library</a> <button id="inventoryClose">CLOSE</button></p></dialog>
 <script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id);
 const API="/api/issues/",WORK=/^work_[a-f0-9]{32}$/;
 let role="",copy=null,pageId="",frameReady=false,loaded=false,dirty=false,blocked=false,serial=0,timer=null,saving=false,savePromise=null,waiters=[];
 let conflictDetected=false,remoteVersion=null,checkRunning=false;
 let pendingSave=null,retryDelay=2000,connectionWarning="",lastVerifiedAt="",conversionPageId="";
 const originalAssetRefs=new Map(),referencePages=new Map();
 let artworkContext=null,artworkBusy=false,artworkMode="new",chosenArtwork=null,verifiedUpload=null,artworkSearchSerial=0,navBusy=false,previewObserver=null;
 const navButtons=new Map();
 function sourcePdfPage(p){
  if(!p)return 0;
  if(p.matchContinuation)return 0;
  const direct=Number(p.source||p.masterSource||0);
  if(Number.isInteger(direct)&&direct>=1&&direct<=54)return direct;
  // Old backup provenance: page IDs such as issue-20261114-p06
  // retain the original PDF number even if the manifest source field
  // was missing during a legacy backup. Do not guess from the display
  // order or page title (copies/duplicates can reorder freely).
  const found=String(p.id||"").match(/^issue-[0-9]{8}-p([0-9]{2})$/);
  const inferred=found?Number(found[1]):0;
  return inferred>=1&&inferred<=54?inferred:0;
 }
 function renderCloudStatus(){
  const el=$("cloudStatus");$("backupNow").disabled=!copy;$("reviewArtwork").disabled=!copy;$("downloadProgramme").disabled=!copy||dirty||saving||blocked||conflictDetected||!!pendingSave||!!connectionWarning;updatePageManagement();$("assistantOpen").disabled=!copy;$("productionOpen").disabled=!copy;updateAssistantContext();if($("productionDialog").open)productionGate();
  if(!copy){el.textContent="Cloud not opened";el.style.color="#ffd27d";return}
  const opt=Array.from($("working").options).find(o=>o.value===copy.issue.id);
  if(opt)opt.textContent=copy.issue.title+" · v"+copy.version;
  let label,color;
  if(conflictDetected){label="CONFLICT · export recovery";color="#ffabab"}
  else if(blocked){label="SAVE BLOCKED · recovery available";color="#ffabab"}
  else if(saving){label="SAVING / VERIFYING";color="#ffd27d"}
  else if(dirty||pendingSave){label=connectionWarning?"LOCAL CHANGES · RETRYING":"UNSAVED CHANGES";color="#ffd27d"}
  else if(connectionWarning){label="LAST VERIFIED v"+copy.version+" · connection unavailable";color="#ffd27d"}
  else{label="CLOUD VERIFIED v"+copy.version+(lastVerifiedAt?" · "+lastVerifiedAt:"");color="#95e7a5"}
  el.textContent=label;el.style.color=color;
 }
 function state(text,kind=""){const el=$("state");el.textContent=text;el.className=kind;renderCloudStatus()}
 async function api(url,opts){
  const r=await fetch(url,{credentials:"same-origin",cache:"no-store",...opts});let j;
  try{j=await r.json()}catch{const e=Error("Cloud returned HTTP "+r.status);e.status=r.status;throw e}
  if(!r.ok||!j.ok){const e=Error(j.error||"HTTP "+r.status);e.status=r.status;throw e}return j
 }
 function transient(e){return e instanceof TypeError||[408,425,429,500,502,503,504].includes(e.status)}
 async function snapshotHash(doc){const raw=new TextEncoder().encode(JSON.stringify(doc));return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),x=>x.toString(16).padStart(2,"0")).join("")}
 function revisionState(id,verify){return api(API+encodeURIComponent(id)+"/revision-state"+(verify?"?verify_version="+verify:""))}
 // This tab owns a distinct emergency recovery key, so competing browser
 // tabs cannot silently replace one another's unsaved local draft.
 const tabId=(()=>{let id;try{id=sessionStorage.getItem("tivvy-v3-cloud-tab-id")}catch{}
  if(!id){id=crypto.randomUUID();try{sessionStorage.setItem("tivvy-v3-cloud-tab-id",id)}catch{}}
  return id;
 })();
 const storageKey=()=>copy?"tivvy-full-v3-trial-unsaved-"+copy.issue.id+"-"+tabId:"";
 const legacyStorageKey=()=>copy?"tivvy-full-v3-trial-unsaved-"+copy.issue.id:"";
 function showConflict(remote,reason){
  blocked=true;conflictDetected=true;remoteVersion=remote??null;
  clearTimeout(timer);if(dirty)keepLocal();
  $("conflictTitle").textContent="Edit conflict · "+(remote!=null?"cloud revision "+remote+" is newer":"cloud version changed");
  $("conflictDescription").textContent=reason+" Your editor's existing changes have NOT overwritten the cloud. Download your recovery JSON before deciding whether to discard this tab's work.";
  $("conflict").classList.add("visible");
  $("save").disabled=true;
  state("CONFLICT — CLOUD SAVE BLOCKED. No changes overwritten. Export recovery before reloading.","bad");
 }
 function clearConflict(){
  conflictDetected=false;remoteVersion=null;$("conflict").classList.remove("visible");
 }
 function exportRecovery(){
  if(!copy)return;
  const data={type:"TIVVY_V3_CONFLICT_RECOVERY",exported_at:new Date().toISOString(),
   cloud_issue:copy.issue.id,expected_version:copy.version,observed_remote_version:remoteVersion,
   page_id:pageId,unsaved_changes:dirty,document:copy.document};
  if(blocked||dirty){try{const raw=$("frame").contentWindow.v3Pack();if(typeof raw==="string")data.native_page_recovery=JSON.parse(raw)}catch{}}
  const blob=new Blob([JSON.stringify(data)],{type:"application/json"});
  const link=document.createElement("a"),url=URL.createObjectURL(blob);
  link.href=url;link.download="tivvy-unsaved-conflict-"+copy.issue.id+"-"+Date.now()+".json";
  link.click();setTimeout(()=>URL.revokeObjectURL(url),15000);
 }
 async function checkRemote(){
  if(!copy||saving||pendingSave||checkRunning||conflictDetected)return false;
  checkRunning=true;const active=copy,expected=copy.version;
  try{
   const latest=await revisionState(active.issue.id);
   if(copy!==active||saving||pendingSave||copy.version!==expected)return false;
   if(latest.version!==expected){showConflict(latest.version,"The cloud revision differs from this tab's verified revision "+expected+".");return false}
   connectionWarning="";renderCloudStatus();return true;
  }catch(e){if(copy===active&&!saving&&!pendingSave&&copy.version===expected){connectionWarning=e.message;state("Cloud revision check unavailable: "+e.message+". Last verified revision retained.","bad")}return false}
  finally{checkRunning=false}
 }
 function keepLocal(){
  if(!copy||!dirty)return true;
  try{localStorage.setItem(storageKey(),JSON.stringify({version:copy.version,pageId,document:copy.document,stored:new Date().toISOString()}));return true}
  catch(e){state("WARNING: cloud pending and browser emergency copy could not be written: "+e.message,"bad");return false}
 }
 function sourceUrl(node){
  if(!node||typeof node!=="object")return node;
  if(node.v3CloudAsset)return "/api/issues/"+encodeURIComponent(copy.document.assetSourceIssueId||copy.document.derivedFromArchive||copy.issue.id)+"/assets/"+encodeURIComponent(node.v3CloudAsset);
  if(node.v3LibraryAsset)return "/api/library/assets/"+encodeURIComponent(node.v3LibraryAsset)+"/original";
  return node;
 }
 function toEditor(layers){
  return structuredClone(layers||[]).map(l=>{
   if(l&&l.type==="image"&&l.src&&typeof l.src==="object")l.src=sourceUrl(l.src);
   return l;
  });
 }
 function fromEditor(layers){
  return structuredClone(layers||[]).map(l=>{
   if(l&&l.type==="image"&&typeof l.src==="string"){
    const raw=l.src;
    const asset=raw.match(/^\\/api\\/issues\\/([A-Za-z0-9_-]+)\\/assets\\/([0-9a-f-]{36})$/);
    const library=raw.match(/^\\/api\\/library\\/assets\\/([0-9a-f-]{36})\\/original$/);
    if(asset)l.src=structuredClone(originalAssetRefs.get(pageId+"|"+String(l.id))?.v3CloudAsset===asset[2]?
      originalAssetRefs.get(pageId+"|"+String(l.id)):{v3CloudAsset:asset[2]});
    else if(library)l.src=structuredClone(originalAssetRefs.get(pageId+"|"+String(l.id))?.v3LibraryAsset===library[1]?
      originalAssetRefs.get(pageId+"|"+String(l.id)):{v3LibraryAsset:library[1]});
    else if(raw.startsWith("data:"))throw Error("New embedded image is not yet in the cloud library. The local trial draft was kept; upload that image to Artwork Library before cloud save.");
   }
   return l;
  });
 }
 function referenceUrl(n){const ref=referencePages.get(n);if(!ref)return null;return ref.original?.v3CloudAsset?sourceUrl(ref.original):"/api/issues/"+encodeURIComponent(copy.issue.id)+"/reference-pages/"+n;}
 function page(){return copy?.document.pages.find(x=>x.id===pageId)}
 function defaultMapOnly(layers){return Array.isArray(layers)&&layers.length===1&&layers[0].id==="map"&&layers[0].name==="Map Background"&&layers[0].type==="image"&&layers[0].locked===true&&layers[0].base===true}
 function legacyEligible(p){return !!p&&["fixed","hybrid"].includes(p.mode)&&p.include!==false&&(!p.layers||p.layers.length===0||defaultMapOnly(p.layers))&&!!referenceUrl(sourcePdfPage(p))}
 function updateLegacyControl(){const eligible=legacyEligible(page());$("convertLegacy").disabled=!eligible||!loaded||blocked||saving||dirty;$("convertHint").textContent=eligible?"Fixed or empty hybrid reference page: create one editable image layer from its exact archived JPEG.":"Only included fixed or hybrid pages with no layers or just the locked default Map Background, and a mapped source, are eligible."}
 $("convertLegacy").onclick=async()=>{
  if(!legacyEligible(page())||!loaded||blocked||saving||dirty)return;
  const target=page(),issue=copy.issue.id,version=copy.version,at=serial,n=sourcePdfPage(target),url=referenceUrl(n),ref=referencePages.get(n);
  if(!confirm("Convert "+target.name+" to an editable full-page image using original PDF page "+n+"? The archived reference stays untouched."))return;
  $("convertLegacy").disabled=true;
  try{
   const response=await fetch(url,{credentials:"same-origin",cache:"no-store"});
   if(!response.ok)throw Error("Original reference page "+n+" is unavailable (HTTP "+response.status+")");
   const raw=new Uint8Array(await response.arrayBuffer());
   if(raw.length<3||raw[0]!==255||raw[1]!==216||raw[2]!==255)throw Error("Reference is not a valid JPEG");
   const expected=ref.sha256||ref.original?.sha256;
   if(!expected)throw Error("Original reference checksum unavailable; conversion stopped");
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),v=>v.toString(16).padStart(2,"0")).join("");
   if(hash!==expected)throw Error("Reference checksum mismatch; conversion stopped");
   if(copy.issue.id!==issue||copy.version!==version||page()!==target||serial!==at||dirty||blocked||saving||!legacyEligible(target))throw Error("Page or revision changed during verification; try again");
   const src=ref.original?.v3CloudAsset?structuredClone(ref.original):url;
   target.layers=[...(target.layers||[]),{id:"original-advert-"+n,name:"Original PDF artwork · page "+n,type:"image",src,x:0,y:0,w:595,h:842,z:Math.max(0,...(target.layers||[]).map(l=>Number(l.z)||0))+1,locked:false,hidden:false,transparency:0,scale:100,rotate:0,base:false,fit:"fill",strokeWidth:0,strokeColor:"#ffffff"}];
   target.mode="editable";target.preferReference=false;serial++;dirty=true;
   const layer=target.layers[target.layers.length-1];if(typeof layer.src==="object")originalAssetRefs.set(target.id+"|"+String(layer.id),structuredClone(layer.src));
   conversionPageId=target.id;loaded=false;$("frame").style.pointerEvents="none";keepLocal();
   if(!await save(false))state("Conversion awaiting cloud verification. Recovery retained; do not reload.","bad");
  }catch(e){state("Conversion stopped: "+e.message,"bad")}
  finally{updateLegacyControl()}
 };
 function inject(){
  if(!copy||!page()||!frameReady)return;
  const draft=toEditor(page().layers);
  const pdfPage=sourcePdfPage(page());
  const referenceURL=referenceUrl(pdfPage);
  $("frame").contentWindow.postMessage({type:"tivvy-cloud-load",cloudIssue:copy.issue.id,pageId,layers:draft,referenceURL},location.origin);
 }
 function schedule(delay=1800){clearTimeout(timer);if(blocked||conflictDetected||saving)return;timer=setTimeout(()=>void save(true),delay)}
 async function save(automatic=false){
  clearTimeout(timer);
  if(saving)return savePromise;
  if(!copy||blocked||conflictDetected)return false;
  if(!dirty&&!pendingSave)return true;
  saving=true;$("save").disabled=true;
  state(automatic?"Cloud autosave in progress…":"Saving full V3 layers to cloud…");
  savePromise=(async()=>{
   let reopen="";
   try{
    if(!pendingSave){
     const requested=structuredClone(copy.document);
     pendingSave={requested,previous:copy.version,at:serial,issueId:copy.issue.id,current:pageId,hash:await snapshotHash(requested),attempted:false};
    }
    const p=pendingSave,previous=p.previous,expected=previous+1,url=API+encodeURIComponent(p.issueId);
    let read=null;
    if(p.attempted){
     read=await revisionState(p.issueId,expected);
     if(read.version!==p.previous&&!(read.version===expected&&read.sha256===p.hash)){
      showConflict(read.version,"An uncertain save could not be matched to this tab's exact pending snapshot.");return false
     }
    }
    if(!read||read.version===p.previous){
     p.attempted=true;
     const result=await api(url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expected_version:previous,document:p.requested,summary:automatic?"Autosave · original V3 editor":"Manual save · original V3 editor",page_id:p.current})});
     if(result.version!==expected)throw Error("Unexpected revision number");
     read=await revisionState(p.issueId,expected);
    }
    if(read.version!==expected||read.sha256!==p.hash){showConflict(read.version,"Cloud revision checksum did not match this tab's pending snapshot.");return false}
    copy.version=read.version;copy.issue=read.issue;pendingSave=null;connectionWarning="";retryDelay=2000;lastVerifiedAt=new Date().toLocaleTimeString("en-GB");
    if(p.at===serial){
     copy.document=p.requested;dirty=false;try{localStorage.removeItem(storageKey())}catch{};refreshMini(pageId)
     if(conversionPageId===pageId){reopen=pageId;conversionPageId=""}
     state("CLOUD AUTOSAVED & VERIFIED · v"+read.version+" · "+lastVerifiedAt,"good");return true;
    }
    dirty=true;keepLocal();state("Cloud v"+read.version+" verified; more recent changes are queued.");return false;
   }catch(e){
    dirty=true;const backed=keepLocal();connectionWarning=e.message;
    if(transient(e)||e.status===409){
     retryDelay=Math.min(60000,retryDelay*2);
     state("Cloud confirmation unavailable: "+e.message+". "+(backed?"Local recovery retained. ":"Download recovery now. ")+"Retrying safely in "+Math.round(retryDelay/1000)+" seconds.","bad");
    }else{blocked=true;state("CLOUD SAVE NOT VERIFIED: "+e.message+". Download recovery before any reload.","bad")}
    return false;
   }finally{
    saving=false;$("save").disabled=!dirty||conflictDetected;updateLegacyControl();renderCloudStatus();
    if(reopen){$("frame").style.pointerEvents="";openPage(reopen);state("Original JPEG verified and editable artwork saved to cloud.","good")}
    if(dirty&&!blocked&&!conflictDetected)schedule(connectionWarning?retryDelay:1800)
   }
  })();
  return savePromise;
 }

 let proofLexicon=null,proofRules=[],proofReview=null,proofObserver=null,proofFrame=0,proofDismissed=new Set();
 function editorialText(t,rules=[],lexicon=null){
 const out=[],typos={"teh":"the","recieve":"receive","recieved":"received","recieving":"receiving","seperate":"separate","seperately":"separately","definately":"definitely","occured":"occurred","untill":"until","alot":"a lot","accomodation":"accommodation","acheive":"achieve","beleive":"believe","begining":"beginning","commited":"committed","embarass":"embarrass","enviroment":"environment","goverment":"government","happend":"happened","immediatly":"immediately","independant":"independent","knowlege":"knowledge","maintainance":"maintenance","neccessary":"necessary","noticable":"noticeable","occassion":"occasion","oportunity":"opportunity","oppurtunity":"opportunity","posession":"possession","prefered":"preferred","publically":"publicly","recomend":"recommend","refered":"referred","remeber":"remember","succesful":"successful","tommorow":"tomorrow","truely":"truly","wierd":"weird","writting":"writing","midfeilder":"midfielder","assit":"assist","goalkeepr":"goalkeeper","subsitute":"substitute","substitue":"substitute","attendence":"attendance","penatly":"penalty","solictors":"solicitors","commercail":"commercial"},names={"Louis Slough":"Louie Slough","Lewis Slough":"Louie Slough","Arron Wellington":"Aaron Wellington","Lewis Jagger Cane":"Louis Jagger Cane","Louie Jagger Cane":"Louis Jagger Cane","Josh Bisset":"Josh Bissett","Josh Bissette":"Josh Bissett","Corey Korner":"Corey Koerner","Corey Keorner":"Corey Koerner","Caleb Price Hall":"Caleb Pryce-Hall","Caleb Pryce Hall":"Caleb Pryce-Hall"};
 for(const r of rules){if(r.kind==="name"&&r.term!=="__proto__")names[r.term]=r.replacement}
 const flag=(m,n,kind)=>{if(!rules.some(r=>r.kind==="accept"&&r.term===m[0]&&r.replacement===kind))out.push({word:m[0],note:n,kind,offset:m.index})};
 for(const m of t.matchAll(/\\b([a-z]{2,})(?:\\s+\\1)+\\b/gi))flag(m,"Repeated word","repeat");
 for(const m of t.matchAll(/\\b[a-z]+\\b/gi)){const v=Object.prototype.hasOwnProperty.call(typos,m[0].toLowerCase())?typos[m[0].toLowerCase()]:null;if(v)flag(m,"Possible spelling: "+v,"spelling")}
 for(const [bad,good] of Object.entries(names)){const re=new RegExp("\\\\b"+bad.replace(/[.*+?^$(){}|[\\]\\\\]/g,"\\\\SCANNER")+"\\\\b","gi");for(const m of t.matchAll(re))flag(m,"Check approved name: "+good,"name")}
 for(const m of t.matchAll(/ {2,}/g))flag(m,"Extra spaces in text","spacing");
 for(const m of t.matchAll(/[ \\t]+[,;:!?]/g))flag(m,"Space before punctuation","spacing");
 
 const approved=new Set("tivvy tiverton supermarine swindon louie slough louis jagger cane koita koerner bisse tt bissett pryce hall kennell wellington keates asa grubb inkberrow hartpury mel ksham melksham larkhall paulton westbury exmouth dorchester weymouth willand bideford barnstaple f almouth falmouth shaftesbury slimbridge worcester portland tivvyarchive pitch ing pitching blackwell slee viv curtis darren holmes footballwebpages matchday matchdays kickoffs kickoff goalkeeping goalscorer goalscorers centreback centrebacks squad matchreport sponsorship".split(" ").filter(w=>w.length>2));
 if(lexicon?.size)for(const m of t.matchAll(/\\b[a-z]{4,}(?:['’][a-z]+)?\\b/gi)){const word=m[0],lower=word.toLowerCase().replace(/’/g,"'"),base=lower.replace(/'s$/,"");if(approved.has(base)||lexicon.has(lower)||lexicon.has(base)||out.some(f=>f.offset<=m.index&&f.offset+f.word.length>=m.index+word.length))continue;flag(m,"Not in British English dictionary · check spelling or approve terminology","dictionary")}
 return out;
}
 function editorialFindings(p){const out=[];for(const l of p?.layers||[]){if(l.type!=="text"||l.hidden||typeof l.text!=="string")continue;for(const f of editorialText(l.text,proofRules,proofLexicon))out.push({...f,layer:l.name||l.id,layerId:l.id,pageId:p.id})}return out}
 function newProofFindings(before,after){
 const key=f=>JSON.stringify([f.layerId,f.kind,f.word.toLowerCase(),f.note]);
 const counts=new Map();for(const f of before){const k=key(f);counts.set(k,(counts.get(k)||0)+1)}
 return after.filter(f=>{const k=key(f),n=counts.get(k)||0;if(n){counts.set(k,n-1);return false}return ["repeat","spelling","name"].includes(f.kind)});
 }
 function showNewProof(before,after){
 const added=newProofFindings(before,after);if(!added.length)return;
 const box=$("liveProofAlert"),rows=$("liveProofRows");rows.replaceChildren();
 for(const f of added){const b=document.createElement("button");b.type="button";b.style.cssText="display:block;width:100%;text-align:left;margin-top:8px;white-space:normal";b.textContent=f.note+" — "+f.word;b.onclick=()=>{box.hidden=true;void jumpEditorial(f)};rows.append(b)}
 box.hidden=false;
 }
 $("liveProofClose").onclick=()=>$("liveProofAlert").hidden=true;
 $("proofAlertX").onclick=()=>$("proofAlertLater").click();
 function activeFinding(f){return proofReview?.issueId!==copy?.issue.id||proofReview?.version!==copy?.version||!proofReview?.findings.some(x=>x.overridden&&x.pageId===f.pageId&&x.layerId===f.layerId&&x.word===f.word&&x.offset===f.offset&&x.kind===f.kind&&x.note===f.note)||dirty||saving}
 function paintEditorialHighlights(){
 if(!loaded)return;try{const win=$("frame").contentWindow,doc=win.document;if(!win.CSS?.highlights||!win.Highlight)return;
 if(!doc.getElementById("tivvy-editorial-highlight-style")){const style=doc.createElement("style");style.id="tivvy-editorial-highlight-style";style.textContent="::highlight(tivvy-proof){text-decoration:underline wavy #e00020;text-decoration-thickness:1.5px}";doc.head.append(style)}
 const ranges=[];if($("proofLines").checked)for(const layer of doc.querySelectorAll(".artlayer:not([hidden]) .textbox")){
 const parent=layer.closest(".artlayer");if(!parent)continue;const walker=doc.createTreeWalker(layer,win.NodeFilter.SHOW_TEXT),nodes=[];let node,t="";
 while((node=walker.nextNode())){nodes.push({node,start:t.length,end:t.length+node.data.length});t+=node.data}
 for(const f of editorialText(t,proofRules,proofLexicon)){if(f.kind==="spacing"||!activeFinding({...f,pageId,layerId:parent.dataset.id}))continue;const a=nodes.find(x=>x.start<=f.offset&&x.end>f.offset),b=nodes.find(x=>x.start<f.offset+f.word.length&&x.end>=f.offset+f.word.length);if(!a||!b)continue;const range=doc.createRange();range.setStart(a.node,f.offset-a.start);range.setEnd(b.node,f.offset+f.word.length-b.start);ranges.push(range)}
 }win.CSS.highlights.set("tivvy-proof",new win.Highlight(...ranges))}catch(e){console.warn("Editorial highlights unavailable",e)}
 }
 function observeEditorial(){try{proofObserver?.disconnect();const paper=$("frame").contentDocument.getElementById("paper");if(!paper)return;proofObserver=new MutationObserver(()=>{cancelAnimationFrame(proofFrame);proofFrame=requestAnimationFrame(paintEditorialHighlights)});proofObserver.observe(paper,{childList:true,subtree:true,characterData:true});paintEditorialHighlights()}catch{}}
 async function jumpEditorial(f){if($("proofDialog").open)$("proofDialog").close();if(f.pageId!==pageId)await navigatePage(f.pageId,true);if(f.pageId!==pageId)return;const deadline=Date.now()+12000;while(!loaded&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));if(!loaded||f.pageId!==pageId)return;try{const el=[...$("frame").contentDocument.querySelectorAll(".artlayer")].find(x=>x.dataset.id===f.layerId);if(el){el.scrollIntoView({block:"center",inline:"center"});const win=$("frame").contentWindow,doc=win.document,box=el.querySelector(".textbox");if(box){const walker=doc.createTreeWalker(box,win.NodeFilter.SHOW_TEXT),nodes=[];let t="",node;while((node=walker.nextNode())){nodes.push({node,start:t.length,end:t.length+node.data.length});t+=node.data}let start=f.offset;if(t.slice(start,start+f.word.length)!==f.word)start=t.indexOf(f.word);if(start>=0){const end=start+f.word.length,a=nodes.find(n=>n.start<=start&&n.end>start),b=nodes.find(n=>n.start<end&&n.end>=end);if(a&&b){const range=doc.createRange();range.setStart(a.node,start-a.start);range.setEnd(b.node,end-b.start);if(win.CSS?.highlights&&win.Highlight){if(!doc.getElementById("tivvy-proof-jump-style")){const style=doc.createElement("style");style.id="tivvy-proof-jump-style";style.textContent="::highlight(tivvy-proof-jump){background:#ffb6b6;color:#111}";doc.head.append(style)}win.CSS.highlights.set("tivvy-proof-jump",new win.Highlight(range));setTimeout(()=>win.CSS.highlights.delete("tivvy-proof-jump"),4000)}else{const sel=win.getSelection();sel.removeAllRanges();sel.addRange(range)}}}}el.animate([{outline:"3px solid #e00020"},{outline:"3px solid transparent"}],{duration:2000})}}catch{}}
 function findingRow(f,whole){const item=document.createElement("p");item.className="warning";const word=document.createElement("u");word.textContent=f.word.trim()||"(spaces)";item.append(document.createTextNode((whole?"Page "+f.pageNumber+" · "+f.pageName+" · ":"")+f.layer+" · "),word,document.createTextNode(" — "+f.note+(f.overridden?" · OVERRIDDEN":"")+" "));const go=document.createElement("button");go.textContent="JUMP TO TEXT";go.onclick=()=>void jumpEditorial(f);item.append(go);
 if(whole&&!f.overridden)for(const action of ["override",...(f.kind==="name"||f.kind==="spelling"||f.kind==="dictionary"?["remember"]:[])]){const b=document.createElement("button");b.textContent=action==="override"?"OVERRIDE ONCE":"REMEMBER APPROVED WORDING";b.onclick=async()=>{const reason=prompt(action==="remember"?"Approve this exact wording for future editions? Give reason:":"Reason for overriding this occurrence:");if(!reason?.trim())return;try{b.disabled=true;await api(API+encodeURIComponent(copy.issue.id)+"/editorial",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({version:copy.version,fingerprint:f.fingerprint,action,reason})});await reviewEditorial()}catch(e){$("proofSummary").textContent=e.message;b.disabled=false}};item.append(b)}return item}
 async function loadProofLexicon(){try{const active=copy;const data=await api("/api/editorial/lexicon");if(copy!==active)return;proofLexicon=new Set(data.words);proofRules=data.rules;renderEditorialWarnings()}catch(e){$("proofOpen").title="UK dictionary unavailable: "+e.message}}
 function renderEditorialWarnings(){const el=$("editorialWarnings");el.replaceChildren();const findings=editorialFindings(page()).filter(activeFinding);$("proofOpen").disabled=!copy;const all=(copy?.document.pages||[]).filter(p=>p.include!==false).flatMap(editorialFindings).filter(activeFinding);$("proofOpen").textContent="EDITORIAL CHECK ("+all.length+")"+(proofLexicon?"":" · BASIC");const blocking=all.filter(f=>f.kind!=="spacing").length;$("proofOpen").style.borderColor=blocking?"#ee7979":all.length?"#e9bb66":"#777";for(const p of copy?.document.pages||[]){const fs=editorialFindings(p).filter(activeFinding),button=navButtons.get(p.id);if(button)button.dataset.proof=fs.some(f=>f.kind!=="spacing")?"red":fs.length?"amber":""}const key=JSON.stringify([copy?.issue.id,pageId,findings.map(f=>[f.layerId,f.offset,f.word,f.kind,f.note])]);const alert=$("proofAlert");alert.hidden=!findings.length||proofDismissed.has(key);alert.dataset.level=findings.some(f=>f.kind!=="spacing")?"red":"amber";$("proofAlertTitle").textContent="PAGE HEALTH CHECK · "+findings.length+" finding(s)";$("proofAlertText").textContent=findings.slice(0,2).map(f=>f.word.trim()+" — "+f.note).join(" | ");$("proofAlertLater").onclick=()=>{proofDismissed.add(key);alert.hidden=true};const summary=document.createElement("p");summary.textContent=findings.length?findings.length+" possible issues · review only":"No basic editorial warnings in editable text";el.append(summary);for(const f of findings)el.append(findingRow(f,false));paintEditorialHighlights()}
 async function reviewEditorial(){const el=$("proofResults");el.replaceChildren();$("proofSummary").textContent="Checking verified cloud revision…";if(!copy||dirty||saving||blocked||conflictDetected){$("proofSummary").textContent="Save and verify your changes before reviewing or overriding findings.";return}try{const id=copy.issue.id,version=copy.version;const data=await api(API+encodeURIComponent(id)+"/editorial?version="+version);if(copy.issue.id!==id||copy.version!==version||dirty||saving)throw Error("Revision changed; reopen review");proofReview={...data,issueId:id};proofRules=data.rules;$("proofSummary").textContent=data.blocking+" blocking findings · "+data.findings.length+" total · floated pages and image-only text excluded.";for(const f of data.findings)el.append(findingRow(f,true));renderEditorialWarnings()}catch(e){$("proofSummary").textContent=e.message}}
 $("proofOpen").onclick=()=>{$("proofDialog").showModal();void reviewEditorial()};$("proofAlertReview").onclick=()=>$("proofOpen").click();$("proofClose").onclick=()=>$("proofDialog").close();$("proofAddName").onclick=async()=>{if(!copy||dirty||saving||blocked||conflictDetected)return;const term=prompt("Incorrect full name, e.g. Louis Slough");if(!term)return;const replacement=prompt("Correct full name, e.g. Louie Slough");if(!replacement)return;const reason=prompt("Source or reason for this approved name");if(!reason)return;try{await api(API+encodeURIComponent(copy.issue.id)+"/editorial",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({version:copy.version,action:"add-name",term,replacement,reason})});await reviewEditorial()}catch(e){$("proofSummary").textContent=e.message}};$("proofLines").onchange=paintEditorialHighlights;
 function renderMini(el,p){
  el.replaceChildren();const layers=(p.layers||[]).filter(l=>!l.hidden);
  const reference=referenceUrl(sourcePdfPage(p));
  if((!layers.length||defaultMapOnly(layers))&&reference){const im=document.createElement("img");im.src=reference;im.alt="Original PDF reference";im.style.cssText="width:100%;height:100%;object-fit:contain";el.append(im);el.title="Original PDF reference (not yet rebuilt)";return}
  const canvas=document.createElement("div");canvas.className="miniCanvas";el.append(canvas);el.title="Current layer preview; complex tables and rich text are approximate";
  for(const l of [...layers].sort((a,b)=>(Number(a.z)||0)-(Number(b.z)||0))){
   const item=document.createElement("div");Object.assign(item.style,{left:(Number(l.x)||0)+"px",top:(Number(l.y)||0)+"px",width:Math.max(0,Number(l.w)||0)+"px",height:Math.max(0,Number(l.h)||0)+"px",zIndex:String(Number(l.z)||0),opacity:String(1-(Number(l.transparency)||0)/100),transform:"rotate("+(Number(l.rotate)||0)+"deg) scale("+((Number(l.scale)||100)/100)+")"});
   if(l.type==="image"){const src=sourceUrl(l.src);if(typeof src==="string"&&src.startsWith("/api/")){const im=document.createElement("img");im.src=src;im.alt="";im.style.objectFit=["fill","contain","cover"].includes(l.fit)?l.fit:"contain";if(l.fit==="cover"&&Number(l.cropZoom)>100){const crop=v=>v==null||!Number.isFinite(Number(v))?50:Math.max(0,Math.min(100,Number(v))),pos=crop(l.cropX)+"% "+crop(l.cropY)+"%";im.style.objectPosition=pos;im.style.transformOrigin=pos;im.style.transform="scale("+(Math.min(200,Number(l.cropZoom))/100)+")"}item.append(im)}}
   else if(l.type==="shape"){item.style.background=l.fill||"#ffda00"}
   else if(l.type==="text"){item.textContent=String(l.text||"");Object.assign(item.style,{fontFamily:"Antonio,Impact,Arial Narrow,sans-serif",fontSize:((Number(l.font)||18)*1.12)+"px",fontWeight:String(l.weight||400),color:l.color||"#111",textAlign:l.align||"left",lineHeight:String((Number(l.lineHeightPct)||117)/100),letterSpacing:(Number(l.letterSpacing)||0)+"px"})}
   else{item.textContent=l.name||"Data layer";item.style.cssText+=";background:#f0e5a0;border:2px solid #777;color:#111;font:700 22px Arial;text-align:center"}
   canvas.append(item);
  }
 }
 function refreshMini(id){const button=navButtons.get(id),p=copy?.document.pages.find(x=>x.id===id);if(!button||!p)return;const el=button.querySelector(".miniPage");if(el?.dataset.loaded==="yes")renderMini(el,p)}
 async function navigatePage(id,focus=false){
  if(navBusy||artworkBusy||$("artworkDialog").open||!copy||id===pageId)return;
  navBusy=true;try{$("pages").value=id;await $("pages").onchange();if(pageId===id){const btn=navButtons.get(id);btn?.scrollIntoView({block:"nearest"});if(focus)btn?.focus({preventScroll:true})}}finally{navBusy=false}
 }
 function renderNavigation(){
  const el=$("pageList");$("navigation").hidden=!copy;if(!copy)return;
  const ids=copy.document.pages.map(p=>p.id).join("|");
  if(el.dataset.issue!==copy.issue.id||el.dataset.ids!==ids){
   previewObserver?.disconnect();el.replaceChildren();navButtons.clear();el.dataset.issue=copy.issue.id;el.dataset.ids=ids;
   previewObserver=typeof IntersectionObserver==="function"?new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const thumb=entry.target,p=copy?.document.pages.find(x=>x.id===thumb.dataset.page);if(p){thumb.dataset.loaded="yes";renderMini(thumb,p)}previewObserver.unobserve(thumb)}},{root:$("navigation"),rootMargin:"30px"}):null;
   let n=0;for(const p of copy.document.pages){const button=document.createElement("button");button.type="button";button.className="pageItem";button.dataset.page=p.id;const thumb=document.createElement("span");thumb.className="miniPage";thumb.dataset.page=p.id;const label=document.createElement("span");label.className="pageLabel";label.textContent=(p.include!==false?String(++n)+". ":"FLOATED · ")+p.name;button.append(thumb,label);button.onclick=()=>void navigatePage(p.id,true);el.append(button);navButtons.set(p.id,button);if(previewObserver)previewObserver.observe(thumb)}
   $("jumpPage").max=String(n);
  }
  let number=0;for(const p of copy.document.pages){const button=navButtons.get(p.id);if(!button)continue;const included=p.include!==false;button.classList.toggle("active",p.id===pageId);button.classList.toggle("floated",!included);button.setAttribute("aria-current",p.id===pageId?"page":"false");button.querySelector(".pageLabel").textContent=(included?String(++number)+". ":"FLOATED · ")+p.name}
  $("jumpPage").max=String(number);updatePageManagement();
  const selected=navButtons.get(pageId);selected?.scrollIntoView({block:"nearest"});renderEditorialWarnings();updateLegacyControl();
 }
 function updatePageManagement(){
  const p=page(),can=!!p&&!blocked&&!conflictDetected&&!saving&&!artworkBusy;
  $("renamePage").disabled=!can;$("floatPage").disabled=!can;
  const ready=can&&loaded&&!dirty&&!pendingSave&&!navBusy&&!connectionWarning;
  for(const id of ["newPage","duplicatePage","pageUp","pageDown","deletePage","recoverPage"])$(id).disabled=!ready;
  if(ready){const i=copy.document.pages.indexOf(p);$("pageUp").disabled=i===0;$("pageDown").disabled=i===copy.document.pages.length-1;$("recoverPage").disabled=!(copy.document.deletedPages||[]).length;$("newPage").disabled=$("duplicatePage").disabled=copy.document.pages.length>=300;$("deletePage").disabled=p.include!==false&&copy.document.pages.filter(x=>x.include!==false).length<=1;}
  $("floatPage").textContent=p?.include===false?"INCLUDE IN PDF":"FLOAT PAGE";
  if(copy){const included=copy.document.pages.filter(x=>x.include!==false).length;$("pageCount").textContent=included+" PDF pages · "+(copy.document.pages.length-included)+" floated"}else $("pageCount").textContent="";
 }
 async function changePageProperties(action){
  const p=page();if(!p||blocked||conflictDetected||saving||artworkBusy||navBusy)return;
  if(action==="rename"){
   const input=prompt("Rename page (navigation label only):",p.name);if(input===null)return;
   const name=input.trim().slice(0,160);if(!name||name===p.name)return;p.name=name;
  }else if(action==="float"){
   const including=p.include===false;
   if(!including&&copy.document.pages.filter(x=>x.include!==false).length<=1){state("Keep at least one page included in the programme.","bad");return}
   if(!confirm(including?"Include "+p.name+" in the PDF again at its existing position?":"Float "+p.name+"? It stays in the designer, but is excluded from the PDF page sequence."))return;
   p.include=including;
  }else return;
  serial++;dirty=true;keepLocal();setPages();renderNavigation();state("Page properties changed · saving to cloud…");await save(false);
 }
 $("renamePage").onclick=()=>void changePageProperties("rename");$("floatPage").onclick=()=>void changePageProperties("float");
 async function managePage(action){
  if(!copy||!page()||!loaded||dirty||pendingSave||saving||blocked||conflictDetected||artworkBusy||navBusy||connectionWarning)return;
  const doc=copy.document,p=page(),i=doc.pages.indexOf(p);let target=p.id;
  if(action==="new"||action==="duplicate"){
   if(doc.pages.length>=300)return;
   const name=prompt(action==="new"?"Name the new page":"Name the duplicate",action==="new"?"New page":p.name+" – copy");if(!name?.trim())return;
   const id="v37-"+crypto.randomUUID();
   const next=action==="duplicate"?structuredClone(p):{mode:"editable",preferReference:false,source:null,masterSource:null,layers:[{id:"heading",name:"Heading",type:"text",text:"NEW PAGE",x:24,y:25,w:547,h:65,z:1,locked:false,hidden:false,transparency:0,scale:100,rotate:0,font:32,weight:"700",color:"#111111",align:"left",base:false}]};
   next.id=id;next.name=name.trim().slice(0,160);next.include=true;
   if(action==="duplicate"){next.source=sourcePdfPage(p)||null;for(const l of next.layers||[])if(l.type==="image"&&typeof l.src==="object"&&l.src)originalAssetRefs.set(id+"|"+String(l.id),structuredClone(l.src))}
   doc.pages.splice(i+1,0,next);target=id;
  }else if(action==="up"||action==="down"){
   const j=i+(action==="up"?-1:1);if(j<0||j>=doc.pages.length)return;[doc.pages[i],doc.pages[j]]=[doc.pages[j],doc.pages[i]];
  }else if(action==="delete"){
   if(p.include!==false&&doc.pages.filter(x=>x.include!==false).length<=1)return;
   if(!confirm("Delete "+p.name+" from the page list? It will remain in Recover Page, with all artwork and layers."))return;
   doc.deletedPages=doc.deletedPages||[];doc.deletedPages.push({page:structuredClone(p),index:i,deletedAt:new Date().toISOString()});doc.pages.splice(i,1);target=doc.pages[Math.min(i,doc.pages.length-1)].id;
  }else if(action==="recover"){
   const archived=doc.deletedPages||[];if(!archived.length||doc.pages.length>=300)return;
   const input=prompt("Recover a deleted page by number:\\n"+archived.map((x,j)=>(j+1)+". "+x.page.name).join("\\n"),String(archived.length));if(input===null)return;const j=Number(input)-1;if(!Number.isInteger(j)||j<0||j>=archived.length)return;
   const entry=archived[j];if(doc.pages.some(x=>x.id===entry.page.id))return;
   doc.pages.splice(Math.min(entry.index,doc.pages.length),0,entry.page);archived.splice(j,1);target=entry.page.id;for(const l of entry.page.layers||[])if(l.type==="image"&&typeof l.src==="object"&&l.src)originalAssetRefs.set(target+"|"+String(l.id),structuredClone(l.src));
  }else return;
  serial++;dirty=true;loaded=false;$("frame").style.pointerEvents="none";keepLocal();setPages();openPage(target);state("Page management change · saving to cloud…");await save(false);
 }
 for(const [id,action] of [["newPage","new"],["duplicatePage","duplicate"],["pageUp","up"],["pageDown","down"],["deletePage","delete"],["recoverPage","recover"]])$(id).onclick=()=>void managePage(action);
 const productionRegistry=[
 ["Cover","Verified home fixture and Library crest","cover"],["Today in 60 seconds","Fixture and verified statistics","feed"],["Match officials","Secretary / official appointment","external"],["League so far","League results matrix","feed"],["Results matrix","Verified league results","feed"],["League tables","Southern League standings","feed"],["Around the league","Verified results and reporting","feed"],["Non-League Paper","Weekly authorised editorial email","external"],["Tivvy at a glance","League and club statistics","feed"],["Last time out","Darren report / official match record","external"],["Player statistics","Verified appearances and goals","feed"],["Home squad","Approved club roster","external"],["Player sponsors","Commercial records and artwork","manual"],["On this day","Tiverton archive","external"],["Back in time","Club archive / editorial","external"],["Club news","Approved news, expiry and deduplication","external"],["Opposition introduction","Opponent source / fixture","external"],["Opposition history","Approved historical source","external"],["Opposition player profiles","Opposition media / squad bios","external"],["Opposition branding","Approved club crest and colours","manual"],["Match preview","Darren preview / fixture","external"],["Next away trip","Confirmed venue and travel guide","external"],["Next match","Confirmed fixture","feed"],["Matchday team sheet","Approved squad and officials","external"],["Adverts / sponsors","Protected commercial artwork","manual"],["Chairman / editorial","Human approval and final proof","manual"]];
function planVerifiedTables(pages,data){
 const plans=[];
 if(data.scores["SWI:TIV"]!=="1-0"&&data.date>="2026-11-23")throw Error("Verified feed missing or contradicting archived Swindon Supermarine 1–0 Tiverton Town (23 November). Refresh stopped.");
 for(const p of pages){
  if(p.include===false)continue;
  for(const l of p.layers||[]){
   if(!["matrix","standings"].includes(l.type)||l.legendOnly)continue;
   const item={pageId:p.id,layerId:l.id,page:p.name,layer:l.name,type:l.type,changes:[],status:"ready"};
   if(l.hidden||l.automationProtected||p.locked||p.signedOff){item.status="protected";plans.push(item);continue}
   if(l.type==="matrix"){
    const old=l.matrixScores||{},manual=l.matrixManual||{};
    for(const k of new Set([...Object.keys(old),...Object.keys(data.scores),...Object.keys(manual)])){
     const before=old[k]||"",after=data.scores[k]||"";
     if(before!==after)item.changes.push({key:k,before,after,conflict:!!manual[k]||!!before});
    }
    if(item.changes.some(c=>c.conflict))item.status="manual conflict";
   }else{
    const old=Array.isArray(l.standingsRows)?l.standingsRows:[];
    for(const row of data.rows){
     const before=old.find(x=>x.code===row.code);
     for(const k of ["rank","club","p","w","d","l","gf","ga","gd","pts"]){
      if(before?.[k]!==row[k])item.changes.push({key:row.code+" "+k,before:before?.[k]??"",after:row[k],conflict:false});
     }
    }
    for(const row of old)if(!data.rows.some(x=>x.code===row.code))item.changes.push({key:row.code,before:"existing row",after:"absent",conflict:true});
    if(item.changes.length)item.status="manual review required";
   }
   if(!item.changes.length)item.status="unchanged";
   plans.push(item);
  }
 }
 return plans;
}
 
 function planDependentData(pages,data,plans){
 const ordinal=n=>n+([11,12,13].includes(n%100)?"th":({1:"st",2:"nd",3:"rd"}[n%10]||"th"));
 const date=new Date(data.date+"T12:00:00Z").toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).toUpperCase();
 const tiv=data.rows.find(r=>r.club.toLowerCase()==="tiverton town"),marine=data.rows.find(r=>r.club.toLowerCase()==="swindon supermarine");
 const summary=r=>ordinal(r.rank)+" in the league with "+r.pts+" points from "+r.p+" matches (W"+r.w+" D"+r.d+" L"+r.l+").";
 for(const p of pages){
  if(p.include===false||p.locked||p.signedOff)continue;
  const named=(name,transform)=>{
   const hits=p.layers.filter(l=>l.name===name&&l.type==="text"&&!l.hidden&&!l.automationProtected);
   if(hits.length!==1)return;
   const l=hits[0],changes=[];
   for(const key of ["text","richHtml"]){if(typeof l[key]!=="string")continue;const after=transform(l[key]);if(after!==l[key])changes.push({key,before:l[key],after,conflict:false})}
   if(changes.length)plans.push({pageId:p.id,layerId:l.id,page:p.name,layer:l.name,type:"text",changes,status:"ready"});
  };
  const table=plans.find(x=>x.pageId===p.id&&["matrix","standings"].includes(x.type)&&["ready","unchanged","manual review required"].includes(x.status)&&!x.changes.some(c=>c.conflict));
  if(table){const label=table.type==="matrix"?"RESULTS DATE · Editable":"TABLE DATE · Editable";named(label,t=>t.replace(/\\b\\d{1,2}\\s+[A-Za-z]+\\s+20\\d{2}\\b/g,date))}
  if(p.name==="Today in 60 Seconds"){
   if(tiv)named("OUR FORM SUMMARY",t=>t.replace(/\\d+(?:st|nd|rd|th) in the league with \\d+ points from \\d+ matches \\(W\\d+ D\\d+ L\\d+\\)\\./g,summary(tiv)));
   if(marine){named("THE VISITORS SUMMARY",t=>t.replace(/\\d+(?:st|nd|rd|th) in the league with \\d+ points from \\d+ matches \\(W\\d+ D\\d+ L\\d+\\)\\./g,summary(marine)));named("STORY BODY",t=>t.replace(/\\b\\d+(?:st|nd|rd|th)-placed Swindon Supermarine\\b/g,ordinal(marine.rank)+"-placed Swindon Supermarine"))}
  }
  if(p.name==="Tivvy at a Glance"&&tiv){
   const fields={"POSITION VALUE":ordinal(tiv.rank),"POINTS VALUE":tiv.pts,"PLAYED VALUE":tiv.p,"WON VALUE":tiv.w,"DRAWN VALUE":tiv.d,"LOST VALUE":tiv.l,"GOALS FOR VALUE":tiv.gf,"GOALS AGAINST VALUE":tiv.ga,"GD VALUE":(tiv.gd>0?"+":"")+tiv.gd};
   for(const [name,value] of Object.entries(fields))named(name,t=>t.replace(/(?<=>|^)[+-]?\\d+(?:st|nd|rd|th)?(?=<|$)/g,String(value)));
  }
 }
 return plans;
}
 function buildVerifiedTableUpdate(doc,data,plans){
 const next=structuredClone(doc), changed=[];
 if(plans.some(p=>p.status==="manual conflict"||p.changes.some(c=>c.conflict)))throw Error("Historical result or standings conflict; no programme changes applied.");
 if(data.date>="2026-11-23"&&data.scores["SWI:TIV"]!=="1-0")throw Error("Archived Swindon result missing or changed; no programme changes applied.");
 if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(data.date)||! /^[a-f0-9]{64}$/.test(data.revision)||data.rows.length!==22)throw Error("Incomplete verified feed");
 for(const item of plans){
  if(!["ready","manual review required"].includes(item.status)||!item.changes.length||item.changes.some(c=>c.conflict))continue;
  const p=next.pages.find(x=>x.id===item.pageId),l=p?.layers.find(x=>x.id===item.layerId);
  if(!p||p.include===false||p.locked||p.signedOff||!l||l.type!==item.type||l.automationProtected||l.hidden||l.legendOnly)throw Error("Target no longer eligible");
  if(item.type==="text"){for(const c of item.changes){if(!["text","richHtml"].includes(c.key)||l[c.key]!==c.before)throw Error("Text changed since preview");l[c.key]=c.after}changed.push(p.id);continue}
  const oldDate=l.type==="matrix"?l.matrixDate:l.standingsDate;
  if(oldDate&&oldDate>data.date)throw Error("Feed older than current table");
  if(l.type==="matrix"){for(const [key,score] of Object.entries(l.matrixScores||{}))if(score&&data.scores[key]!==score)throw Error("Existing result would be removed or overwritten: "+key);l.matrixScores=structuredClone(data.scores);l.matrixDate=data.date}
  else{l.standingsRows=structuredClone(data.rows);l.standingsDate=data.date}
  l.dataRevision=data.revision;changed.push(p.id);
 }
 return {next,changed:[...new Set(changed)]};
}
 function showVerifiedTables(result){
 const el=$("productionDataPreview");el.replaceChildren();
 if(!result)return;
 const h=document.createElement("h3");h.textContent="Verified programme data preview";el.append(h);
 const summary=document.createElement("p");summary.textContent=result.error||("Results through "+result.date+" · "+result.count+" matches · SHA-256 "+result.revision+" · No changes applied.");el.append(summary);
 for(const item of result.plans||[]){
  const detail=document.createElement("details"),title=document.createElement("summary");
  title.textContent=item.page+" / "+item.layer+" — "+item.status+" · "+item.changes.length+" field changes";detail.append(title);
  for(const c of item.changes){const row=document.createElement("p");row.textContent=(c.conflict?"MANUAL CONFLICT · ":"")+c.key+": "+String(c.before)+" → "+String(c.after);detail.append(row)}
  el.append(detail);
 }
 if(result.plans&&!result.plans.length){const p=document.createElement("p");p.textContent="No eligible native results or standings layers found.";el.append(p)}
}
 let productionCheck=null,productionBusy=false;
 function productionReady(){return !!copy&&!dirty&&!saving&&!pendingSave&&!blocked&&!conflictDetected&&!connectionWarning}
 function productionGate(){coverGate();const valid=!coverBusy&&productionReady()&&productionCheck&&productionCheck.issue===copy.issue.id&&productionCheck.version===copy.version&&productionCheck.serial===serial&&!productionBusy;const canApply=valid&&productionCheck.tablePreview&&!productionCheck.tablePreview.error&&!productionCheck.tablePreview.plans.some(p=>p.status==="manual conflict"||p.changes.some(c=>c.conflict))&&productionCheck.tablePreview.plans.some(p=>["ready","manual review required"].includes(p.status)&&p.changes.length&&!p.changes.some(c=>c.conflict));$("productionDataConsent").disabled=!canApply;if(!canApply)$("productionDataConsent").checked=false;$("productionApply").disabled=!(canApply&&$("productionDataConsent").checked);const proof=valid&&productionCheck.proofOK;const sources=valid&&productionCheck.sourceOK;$("productionApproval").disabled=!(proof&&sources);if(!(proof&&sources))$("productionApproval").checked=false;$("productionExport").disabled=!(proof&&sources&&$("productionApproval").checked);$("productionRun").disabled=productionBusy||coverBusy||!productionReady();$("productionRevision").textContent=copy?copy.issue.title+" · revision "+copy.version:"No issue";if(productionCheck&&!valid&&!productionBusy)$("productionStatus").textContent="Revision or save state changed. Run checks again."}

 let missionReceipt=null;
 function missionStart(total,label){$("missionBar").max=total;$("missionBar").value=0;$("missionLog").replaceChildren();$("missionCount").textContent="0 / "+total+" steps completed";missionStatus(label)}
 function missionStatus(label,color="#ffd200"){$("missionVerdict").textContent=label;$("missionVerdict").style.color=color}
 function missionStep(message){const bar=$("missionBar");bar.value++;$("missionCount").textContent=bar.value+" / "+bar.max+" steps completed";const p=document.createElement("div");p.textContent=message;$("missionLog").append(p);$("missionLog").scrollTop=$("missionLog").scrollHeight}
 function productionRows(result){
 const grid=$("productionGrid");grid.replaceChildren();const counts={green:0,amber:0,red:0,grey:0};
 const plans=result?.tablePreview?.plans||[],receipt=missionReceipt&&copy&&missionReceipt.issue===copy.issue.id&&missionReceipt.version===copy.version&&missionReceipt.serial===serial&&productionReady()?missionReceipt.plans:[];
 const matches=(title,p)=>title==="Results matrix"?p.page==="League So Far – Results Matrix":title==="League tables"?p.type==="standings"||p.page==="League Table":title==="Today in 60 seconds"?p.page==="Today in 60 Seconds":title==="Tivvy at a glance"?p.page.toLowerCase()==="tivvy at a glance":false;
 const describe=p=>p.layer+": "+(p.changes.length?(p.type==="text"?(p.changes.find(c=>c.key==="text")||p.changes[0]).after.replace(/<[^>]+>/g," "):p.changes.map(c=>c.key+" "+(c.before||"none")+" → "+c.after).join("; ")):"No changes needed");
 for(const [title,source,type] of productionRegistry){
 const items=plans.filter(p=>matches(title,p)),done=receipt.filter(p=>matches(title,p)),supported=["Results matrix","League tables","Today in 60 seconds","Tivvy at a glance"].includes(title);
 let state="amber",label="Not checked",detail="Run production checks.";
 if(type==="cover"){label="Separate cover step";detail="Preview and apply above. The cover photo and crop remain manual."}
 else if(type==="manual"){state="grey";label="Protected";detail="No automatic edits; human review required."}
 else if(result?.tablePreview?.error&&supported){state="red";label="Source verification failed";detail=result.tablePreview.error}
 else if(items.some(p=>p.status==="manual conflict"||p.changes.some(c=>c.conflict))){state="red";label="Conflicting data";detail=items.map(describe).join(" ")}
 else if(items.some(p=>p.status==="protected")){label="Protected data";detail="Review required; no automatic changes."}
 else if(items.some(p=>p.changes.length)){label="Update ready";detail=items.filter(p=>p.changes.length).map(describe).join(" ")}
 else if(done.length){state="green";label="Data updated · cloud verified";detail=done.map(describe).join(" ")+" Other editorial content not independently checked."}
 else if(items.length){state="green";label="Checked · no change needed";detail=items.map(describe).join(" ")}
 else if(result){label=supported?"No matching fields verified":"Source adapter not connected";detail="Existing content retained; independent review needed."}
 counts[state]++;const color={green:"#64d98a",amber:"#ffd166",red:"#ff7777",grey:"#b8bbc0"}[state],symbol={green:"✓",amber:"!",red:"✕",grey:"○"}[state];
 const card=document.createElement("section");card.style.cssText="border:1px solid "+color+";border-radius:5px;padding:10px;background:#292b30;overflow-wrap:anywhere";const h=document.createElement("strong");h.textContent=symbol+" "+title;h.style.cssText="font-size:18px;color:"+color;const src=document.createElement("p");src.textContent=source;src.style.cssText="font-size:12px;color:#bbb";const status=document.createElement("p");status.textContent=label;status.style.color=color;const d=document.createElement("p");d.textContent=detail;d.style.fontSize="13px";card.append(h,src,status,d);grid.append(card)
 }
 $("missionReadiness").textContent=counts.green+" verified sections · "+counts.amber+" on hold · "+counts.red+" problems · "+counts.grey+" protected. Section counts, not page counts.";
 }
  $("productionOpen").onclick=()=>{resetCover(true);productionCheck=null;$("productionApproval").checked=false;$("productionStatus").textContent="Select the relevant match date and run checks.";missionStart(4,"STANDBY");productionRows(null);showVerifiedTables(null);$("productionDialog").showModal();productionGate();void suggestCoverDate()};
 $("productionClose").onclick=()=>$("productionDialog").close();
 $("productionDate").onchange=()=>{resetCover();productionCheck=null;$("productionApproval").checked=false;productionRows(null);showVerifiedTables(null);$("productionStatus").textContent="Date changed. Run checks again.";productionGate()};
 $("productionApproval").onchange=productionGate;
 $("productionDataConsent").onchange=productionGate;
 $("productionApply").onclick=async()=>{
  productionGate();if($("productionApply").disabled)return;
  const plan=productionCheck,original=JSON.stringify(copy.document);productionBusy=true;productionGate();missionReceipt=null;missionStart(5,"LAUNCH · REFRESH IN PROGRESS");
  try{
   if(!await checkRemote())throw Error("Cloud revision unavailable");missionStep("Cloud revision checked");
   const fresh=await $("frame").contentWindow.TivvyMatrix.verifiedFeed();
   if(!productionReady()||copy.issue.id!==plan.issue||copy.version!==plan.version||serial!==plan.serial||JSON.stringify(copy.document)!==original||$("productionDate").value!==plan.date||fresh.revision!==plan.data.revision)throw Error("Source or document changed; rerun preview");
   missionStep("League feed reverified: "+fresh.count+" results through "+fresh.date);const result=buildVerifiedTableUpdate(copy.document,fresh,plan.tablePreview.plans);
   if(!result.changed.length)throw Error("No eligible changes");
   exportRecovery();missionStep("Recovery JSON generated");copy.document=result.next;serial++;dirty=true;keepLocal();productionCheck=null;missionStep("Approved changes applied to "+result.changed.length+" pages");
   setPages();openPage(pageId);const ok=await save(false);missionStep(ok?"Cloud save verified: v"+copy.version:"Cloud save not verified");if(ok){missionReceipt={issue:copy.issue.id,version:copy.version,serial,plans:plan.tablePreview.plans.filter(p=>["ready","manual review required"].includes(p.status)&&p.changes.length&&!p.changes.some(c=>c.conflict))};productionRows({tablePreview:{plans:planDependentData(copy.document.pages,fresh,planVerifiedTables(copy.document.pages,fresh))}});missionStatus("REFRESH VERIFIED · PUBLICATION HOLD","#ffd166")}else{productionRows(null);missionStatus("NO-GO · SAVE NOT VERIFIED","#ff7777")}
   $("productionStatus").textContent=ok?"Verified programme data saved to cloud v"+copy.version+"; rerun checks. Other sections need manual review.":"Cloud save not verified; recovery retained.";
  }catch(e){missionStatus("NO-GO · REFRESH STOPPED","#ff7777");$("productionStatus").textContent=e.message}
  finally{productionBusy=false;productionGate()}
 };

 $("productionProof").onclick=()=>{$("productionDialog").close();$("proofOpen").click()};
 $("productionExport").onclick=()=>{productionGate();if(!$("productionExport").disabled){$("productionDialog").close();$("downloadProgramme").click()}};
 $("productionRun").onclick=async()=>{
  if(!productionReady()||productionBusy||coverBusy)return;const date=$("productionDate").value;if(!date){$("productionStatus").textContent="Choose a match date.";return}
  const issue=copy.issue.id,version=copy.version,at=serial;productionBusy=true;productionCheck=null;$("productionApproval").checked=false;productionGate();missionStart(4,"CHECKING SOURCES");$("productionStatus").textContent="Checking verified revision, live source and editorial findings...";
  try{
   if(!await checkRemote())throw Error("Cloud revision could not be verified");missionStep("Cloud revision checked: v"+version);
   const engine=$("frame").contentWindow?.TivvyMatrix;const track=(p,fn,fail)=>p.then(v=>{missionStep(fn(v));return v},e=>{missionStep(fail);throw e});const [feed,proof,tables]=await Promise.allSettled([track(api("/api/sources/live?date="+encodeURIComponent(date)),()=>"Matchday source responded; fixture still unverified","Matchday source unavailable"),track(api(API+encodeURIComponent(issue)+"/editorial?version="+version),v=>"Editorial check: "+v.blocking+" blocking findings","Editorial check unavailable"),track(Promise.resolve().then(()=>{if(!loaded||typeof engine?.verifiedFeed!=="function")throw Error("Native verified results engine not ready");return engine.verifiedFeed()}),v=>"Southern League verified: "+v.count+" results through "+v.date,"League source failed")]);
   if(!productionReady()||copy.issue.id!==issue||copy.version!==version||serial!==at||$("productionDate").value!==date)throw Error("Revision or date changed during checks");
   const league=feed.status==="fulfilled"?feed.value.data?.matchday:null;
   const sourceOK=!!(league&&league.checkedAt&&((Array.isArray(league.matches)&&league.matches.length)||league.featured)&&!["error","unavailable","failed"].includes(String(league.status).toLowerCase()));
   const proofOK=proof.status==="fulfilled"&&Number(proof.value.blocking)===0;
   const tablePreview=tables.status==="fulfilled"?{date:tables.value.date,count:tables.value.count,revision:tables.value.revision,plans:planDependentData(copy.document.pages,tables.value,planVerifiedTables(copy.document.pages,tables.value))}:{error:"Verified results unavailable: "+String(tables.reason?.message||tables.reason)};showVerifiedTables(tablePreview);productionCheck={issue,version,serial:at,sourceOK:sourceOK&&!tablePreview.error,proofOK,tablePreview,data:tables.status==="fulfilled"?tables.value:null,date};productionRows(productionCheck);missionStatus(tablePreview.error?"NO-GO · LEAGUE SOURCE FAILED":tablePreview.plans.some(p=>p.changes.length&&["ready","manual review required"].includes(p.status)&&!p.changes.some(c=>c.conflict))?"GO FOR APPROVED REFRESH · PUBLICATION HOLD":"CHECKS COMPLETE · PUBLICATION HOLD",tablePreview.error?"#ff7777":"#ffd166");
   $("productionStatus").textContent="Source: "+(sourceOK?"league response with match data; verify facts manually":"unverified or no match data")+" · Editorial: "+(proof.status==="fulfilled"?proof.value.blocking+" blocking findings":"check unavailable")+" · No programme pages altered.";
  }catch(e){missionStatus("NO-GO · CHECKS STOPPED","#ff7777");showVerifiedTables(null);productionRows({sourceOK:false});$("productionStatus").textContent=e.message+" · no changes made."}
  finally{productionBusy=false;productionGate()}
 };
 const COVER_TEMPLATE={page:"issue-20261114-p01",opponent:"paste-1794912511559-ml76c-0",issue:"custom-1794912287252",player:"custom-1794909005287",fixture:"custom-1794912718026",crest:"custom-1794908008608",photo:"custom-1794908551334"};
 function coverClub(s){return String(s||"").trim().toLowerCase().replace(/[.]/g,"").replace(/[^a-z0-9]+/g," ").trim().replace(/ (?:afc|fc)$/,"")}
 function coverFixture(res,date){
  const l=res?.data?.matchday;
  if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(date)||res?.queriedDate!==date||l?.date!==date||l?.status!=="ok"||l?.source!=="Southern League public match API"||!Number.isFinite(Date.parse(l.checkedAt)))throw Error("No verified Southern League fixture for this date.");
  const rows=[l.featured,...(Array.isArray(l.matches)?l.matches:[])].filter(x=>x&&(coverClub(x.home)==="tiverton town"||coverClub(x.away)==="tiverton town"));
  const matches=new Map();
  for(const f of rows){
   if(typeof f.id!=="string"||!f.id||!["NotKickedOff","FullTime"].includes(f.status)||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(f.kickoff)||coverClub(f.home)!=="tiverton town"||!/^[A-Za-z0-9][A-Za-z0-9 .’'&-]{1,79}$/.test(f.away||"")||coverClub(f.away)==="tiverton town"||f.competition!=="onesouth")throw Error("Cover is only wired for a verified Division One South home fixture.");
   const m={id:f.id,date,home:f.home,away:f.away,kickoff:f.kickoff,competition:f.competition};
   if(matches.has(f.id)&&JSON.stringify(matches.get(f.id))!==JSON.stringify(m))throw Error("League fixture details disagree.");
   matches.set(f.id,m);
  }
  if(matches.size!==1)throw Error("Expected exactly one verified Tiverton fixture.");
  return [...matches.values()][0];
 }
 function coverBadge(assets,opponent){
  const wanted=coverClub(opponent);
  const matches=(assets||[]).filter(a=>a.status==="active"&&[a.title,a.original_filename].some(s=>typeof s==="string"&&/\\s(?:crest|badge|logo)(?:\\.[a-z0-9]+)?$/i.test(s)&&coverClub(s.replace(/\\s(?:crest|badge|logo)(?:\\.[a-z0-9]+)?$/i,""))===wanted));
  if(matches.length!==1)throw Error("Add one clearly named "+opponent+" crest to the Artwork Library before applying.");
  const a=matches[0];
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(a.id)||!/^[a-f0-9]{64}$/.test(a.sha256)||!["image/png","image/jpeg","image/webp","image/avif"].includes(a.mime_type)||!Number.isSafeInteger(a.byte_size)||a.byte_size<1||a.byte_size>5000000)throw Error("The crest is not a verified Library image.");
  return {v3LibraryAsset:a.id,mime_type:a.mime_type,sha256:a.sha256,size:a.byte_size};
 }
 function planCoverStep(doc,fixture,inputs,ref){
  const c=doc.pages.find(p=>p.include!==false),t=COVER_TEMPLATE;
  if(!c||c.id!==t.page||c.locked||c.signedOff||c.automationProtected)throw Error("The first included page is not an editable copy of the current cover template.");
  if(!/^[1-9][0-9]{0,2}$/.test(inputs.issue))throw Error("Enter the issue number. It is not inferred or incremented automatically.");
  if(inputs.player&&!/^[\\p{L}][\\p{L}\\p{M} .’'-]{1,49}$/u.test(inputs.player))throw Error("Enter the cover player’s name, or leave it blank to keep the current name.");
  const by=(id,type)=>{
   const hits=c.layers.filter(l=>l.id===id);
   if(hits.length!==1||hits[0].type!==type||hits[0].hidden||hits[0].locked||hits[0].automationProtected)throw Error("A cover field is missing, hidden, locked or protected. Nothing applied.");
   return hits[0];
  };
  const changes=[];
  const set=(l,key,after,label)=>{
   if(JSON.stringify(l[key])!==JSON.stringify(after))changes.push({id:l.id,key,before:structuredClone(l[key]),after,label});
  };
  const replace=(l,re,after,label)=>{
   const text=l.text,matched=typeof text==="string"&&text.match(re);
   if(!matched||!matched[0])throw Error("Can’t safely match "+label+" in the template.");
   const old=matched[0];
   if(typeof l.richHtml==="string"&&l.richHtml&&(l.richHtml.split(old).length!==2))throw Error("The formatting of "+label+" needs manual review.");
   set(l,"text",text.replace(old,()=>after),label);
   if(typeof l.richHtml==="string"&&l.richHtml)set(l,"richHtml",l.richHtml.replace(old,()=>after.replaceAll("&","&amp;")),label);
  };
  const date=new Date(fixture.date+"T12:00:00Z");
  if(!Number.isFinite(+date)||date.toISOString().slice(0,10)!==fixture.date)throw Error("Invalid fixture date.");
  const num=date.getUTCDate(),suffix=[11,12,13].includes(num%100)?"th":({1:"st",2:"nd",3:"rd"}[num%10]||"th"),fmt=k=>new Intl.DateTimeFormat("en-GB",{[k]:"long",timeZone:"UTC"}).format(date);
  const [h,m]=fixture.kickoff.split(":").map(Number);
  const displayDate=fmt("weekday")+" "+num+suffix+" "+fmt("month"),displayTime=(h%12||12)+":"+String(m).padStart(2,"0")+(h<12?"AM":"PM")+" KO";
  replace(by(t.opponent,"text"),/^TIVERTON TOWN V .+$/i,("Tiverton Town v "+fixture.away).toUpperCase(),"Fixture");
  const issueLayer=by(t.issue,"text");
  if(/Issue No\\. \\d{1,3}\\b/i.test(issueLayer.text))replace(issueLayer,/Issue No\\. \\d{1,3}\\b/i,"Issue No. "+inputs.issue,"Issue number");
  else replace(issueLayer,/\\bNo\\. \\d{1,3}\\b/i,"No. "+inputs.issue,"Issue number");
  const fixtureLayer=by(t.fixture,"text");
  const longDate=/^[A-Za-z]+day \\d{1,2}(?:st|nd|rd|th)? [A-Za-z]+ \\| \\d{1,2}(?::\\d{2})?(?:AM|PM) KO\\b/i;
  const shortDate=/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \\d{1,2}(?:st|nd|rd|th)? (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \\| \\d{1,2}(?::\\d{2})?(?:AM|PM) KO\\b/i;
  if(longDate.test(fixtureLayer.text))replace(fixtureLayer,longDate,displayDate+" | "+displayTime,"Date and kick-off");
  else {
   const shortDisplay=new Intl.DateTimeFormat("en-GB",{weekday:"short",timeZone:"UTC"}).format(date)+" "+num+" "+new Intl.DateTimeFormat("en-GB",{month:"short",timeZone:"UTC"}).format(date);
   const shortTime=(h%12||12)+(m?":"+String(m).padStart(2,"0"):"")+(h<12?"AM":"PM")+" KO";
   replace(fixtureLayer,shortDate,shortDisplay+" | "+shortTime,"Date and kick-off");
  }
  const p=inputs.player?by(t.player,"text"):null;
  if(p){
   const art=c.layers.filter(l=>l.id===t.photo&&l.type==="image"&&!l.hidden);
   if(art.length!==1||!art[0].src)throw Error("Place your chosen cover photo before changing the player name.");
   replace(p,/^.+$/,inputs.player.toUpperCase(),"Cover player");
  }
  const logo=by(t.crest,"image");
  if(!["contain","cover","fill",undefined].includes(logo.fit))throw Error("The crest frame uses an unsupported treatment.");
  set(logo,"name",fixture.away+" Logo","Crest label");
  set(logo,"src",ref,"Opponent crest");
  const pageName=p?"Cover – "+inputs.player:c.name;
  return {pageId:c.id,beforeName:c.name,pageName,changes,fixture};
 }
 function applyCoverStep(doc,plan){
  const next=structuredClone(doc),p=next.pages.find(x=>x.id===plan.pageId);
  if(!p||p.include===false||p.locked||p.signedOff||p.automationProtected||p.name!==plan.beforeName)throw Error("Cover changed since preview.");
  for(const c of plan.changes){
   const l=p.layers.find(x=>x.id===c.id);
   if(!l||l.hidden||l.locked||l.automationProtected||JSON.stringify(l[c.key])!==JSON.stringify(c.before))throw Error("Cover field changed since preview.");
   l[c.key]=structuredClone(c.after);
  }
  p.name=plan.pageName;
  return next;
 }
 let coverPreview=null,coverBusy=false;
 let fixtureSuggestionToken=0,fixtureSuggestionIssue=null;
 async function suggestCoverDate(){
  const token=++fixtureSuggestionToken,issue=copy?.issue.id,field=$("productionDate"),node=$("fixtureSuggestion");
  if(fixtureSuggestionIssue!==issue){if(fixtureSuggestionIssue!==null)field.value="";fixtureSuggestionIssue=issue}const initial=field.value;
  node.textContent="Looking up the next home fixture…";
  try{
   const {fixture}=await api("/api/sources/next-programme-fixture");
   if(token!==fixtureSuggestionToken||!$("productionDialog").open||copy?.issue.id!==issue)return;
   if(!fixture){node.textContent="No unique upcoming league home fixture found. Choose the date manually.";return}
   node.textContent="Next home fixture: Tiverton Town v "+fixture.opponent+" · "+fixture.date+" · "+fixture.kickoff+". Verified when you preview.";
   if(!initial&&!field.value){field.value=fixture.date;resetCover(true);productionGate()}
  }catch{if(token===fixtureSuggestionToken&&$("productionDialog").open)node.textContent="Fixture list unavailable. You can still choose the date manually."}
 }
 function coverInput(){return {date:$("productionDate").value,issue:$("coverIssue").value.trim(),player:$("coverPlayer").value.trim().replace(/\\s+/g," ")}}
 function resetCover(modal=false){coverPreview=null;$("coverApply").disabled=true;$("coverDiff").replaceChildren();$("coverStatus").textContent=modal?"Pick a match date, enter the issue number and preview the cover.":"Values changed. Preview the cover again."}
 function coverGate(){
  $("coverPreview").disabled=coverBusy||productionBusy||!productionReady();
  $("coverApply").disabled=coverBusy||productionBusy||!productionReady()||!coverPreview||coverPreview.issue!==copy.issue.id||coverPreview.v!==copy.version||coverPreview.epoch!==serial||(!coverPreview.plan.changes.length&&coverPreview.plan.beforeName===coverPreview.plan.pageName);
 }
 async function readCoverInputs(input){
  const fixture=coverFixture(await api("/api/sources/programme-fixture?date="+encodeURIComponent(input.date)),input.date);
  const assets=await api("/api/library/assets?q="+encodeURIComponent(fixture.away.replace(/\\s+(?:AFC|FC)$/i,"").trim()));
  return {fixture,ref:coverBadge(assets.items,fixture.away)};
 }
 function coverPreviewDisplay(plan){
  const ul=$("coverDiff");ul.replaceChildren();
  for(const c of plan.changes.filter(x=>x.key!=="richHtml"&&x.key!=="name")){
   const li=document.createElement("li");li.textContent=c.label+": "+(c.key==="src"?"use "+plan.fixture.away+" crest":c.before+" → "+c.after);ul.append(li);
  }
  if(plan.beforeName!==plan.pageName){const li=document.createElement("li");li.textContent="Page title: "+plan.beforeName+" → "+plan.pageName;ul.append(li)}
 }
 $("coverIssue").oninput=$("coverPlayer").oninput=()=>{resetCover();coverGate()};
 $("coverPreview").onclick=async()=>{
  resetCover();if(coverBusy||productionBusy||!productionReady())return;
  const input=coverInput(),issue=copy.issue.id,v=copy.version,epoch=serial;
  coverBusy=true;productionGate();coverGate();$("coverStatus").textContent="Checking fixture and crest…";
  try{
   if(!input.date)throw Error("Choose the match date in Production Centre.");
   if(!await checkRemote())throw Error("Could not verify the saved cloud revision.");
   const {fixture,ref}=await readCoverInputs(input);
   if(!productionReady()||copy.issue.id!==issue||copy.version!==v||serial!==epoch||JSON.stringify(input)!==JSON.stringify(coverInput()))throw Error("The issue or cover inputs changed; preview again.");
   const plan=planCoverStep(copy.document,fixture,input,ref);
   coverPreview={issue,v,epoch,input,ref,plan};coverPreviewDisplay(plan);
   $("coverStatus").textContent=(plan.changes.length||plan.beforeName!==plan.pageName)?"Preview only. The cover photo, crop and other pages will not change.":"Cover already matches. No update needed.";
  }catch(e){$("coverStatus").textContent=e.message+" No changes made."}
  finally{coverBusy=false;productionGate();coverGate()}
 };
 $("coverApply").onclick=async()=>{
  coverGate();if($("coverApply").disabled)return;
  const staged=coverPreview;coverBusy=true;productionGate();coverGate();$("coverStatus").textContent="Rechecking the fixture, crest and saved revision…";
  const unchanged=()=>productionReady()&&copy.issue.id===staged.issue&&copy.version===staged.v&&serial===staged.epoch&&JSON.stringify(coverInput())===JSON.stringify(staged.input);
  try{
   if(!await checkRemote()||!unchanged())throw Error("The issue changed; preview again.");
   const {fixture,ref}=await readCoverInputs(staged.input);
   if(JSON.stringify(fixture)!==JSON.stringify(staged.plan.fixture)||JSON.stringify(ref)!==JSON.stringify(staged.ref))throw Error("The fixture or crest changed; preview again.");
   const image=await fetch("/api/library/assets/"+ref.v3LibraryAsset+"/original",{credentials:"same-origin",cache:"no-store"});
   if(!image.ok)throw Error("Crest is no longer available.");
   const bytes=await image.arrayBuffer();
   if(bytes.byteLength!==ref.size||await hashBytes(bytes)!==ref.sha256)throw Error("Crest did not match its verified original.");
   if(!await checkRemote()||!unchanged())throw Error("The issue changed; preview again.");
   const check=planCoverStep(copy.document,fixture,staged.input,ref);
   if(JSON.stringify(check)!==JSON.stringify(staged.plan))throw Error("The cover changed; preview again.");
   const next=applyCoverStep(copy.document,check);
   exportRecovery();copy.document=next;serial++;dirty=true;keepLocal();productionCheck=null;coverPreview=null;
   setPages();openPage(check.pageId);const ok=await save(false);
   $("coverStatus").textContent=ok?"Cover updated and cloud verified · v"+copy.version+". Photo and other pages unchanged.":"Cloud save not verified. Recovery preserved; do not reload.";
  }catch(e){coverPreview=null;$("coverStatus").textContent=e.message}
  finally{coverBusy=false;productionGate();coverGate()}
 };
 let assistantProposal=null;
 function updateAssistantContext(){const el=$("assistantContext");if(el)el.textContent=copy&&page()?page().name+" · cloud v"+copy.version:"No programme selected"}
 function planPageOrder(command,pages){
  const normalized=command.trim().replace(/^(?:can you(?: please)?|could you(?: please)?|please)\\s+/i,"").replace(/[?.!]+$/,"").trim();
  const swap=normalized.match(/^swap pages?\\s+(\\d+)\\s+(?:with|and)\\s+(?:page\\s+)?(\\d+)$/i);
  const move=normalized.match(/^move page\\s+(\\d+)\\s+to\\s+(?:page\\s+)?(\\d+)$/i);
  const numberedFloat=normalized.match(/^float page\\s+(\\d+)$/i);
  if(!swap&&!move&&!numberedFloat)return null;
  const slots=pages.map((p,i)=>p.include!==false?i:-1).filter(i=>i>=0),a=Number((swap||move||numberedFloat)[1]),b=Number((swap||move||[])[2]);
  const valid=n=>Number.isSafeInteger(n)&&n>=1&&n<=slots.length;
  if(!valid(a)||(!numberedFloat&&!valid(b)))throw Error("Enter included page numbers from 1 to "+slots.length+".");
  const first=pages[slots[a-1]];
  if(numberedFloat){if(slots.length<=1)throw Error("At least one page must remain included.");return {kind:"floatNumber",id:first.id,summary:"Float page "+a+" · "+first.name+"; retain all layers."}}
  if(a===b)throw Error("Choose two different page numbers.");
  const ordered=slots.map(i=>pages[i].id),second=pages[slots[b-1]];
  if(swap){[ordered[a-1],ordered[b-1]]=[ordered[b-1],ordered[a-1]]}
  else{const [id]=ordered.splice(a-1,1);ordered.splice(b-1,0,id)}
  return {kind:"order",ordered,summary:swap?"Swap page "+a+" · "+first.name+" with page "+b+" · "+second.name+". All other page positions retained.":"Move page "+a+" · "+first.name+" to position "+b+"; intervening included pages shift accordingly."};
 }
 function assistantSay(t){const el=$("assistantLog"),line=document.createElement("p");line.style.margin="8px 0";line.textContent=t;el.append(line);el.scrollTop=el.scrollHeight}
 function assistantReset(){assistantProposal=null;$("assistantApply").disabled=true;$("assistantCancel").disabled=true}
 function assistantReady(){return copy&&page()&&loaded&&!dirty&&!pendingSave&&!saving&&!blocked&&!conflictDetected&&!artworkBusy&&!navBusy&&!connectionWarning}
 $("assistantOpen").onclick=()=>{$("assistantPanel").hidden=!$("assistantPanel").hidden;updateAssistantContext()};
 $("assistantClose").onclick=()=>{$("assistantPanel").hidden=true};
 let queuePending=null,queueBusy=false;
 async function refreshPageRequests(){
  if(!copy||!page())return;
  const issue=copy.issue.id,el=$("assistantQueueLog");
  try{
   const result=await api(API+encodeURIComponent(issue)+"/page-requests");
   if(copy.issue.id!==issue)return;
   el.replaceChildren();
   const requests=result.requests||[];
   if(!requests.length){el.textContent="No queued requests for this programme.";return}
   for(const r of requests){
    const line=document.createElement("p");
    line.textContent=r.page_name+" · v"+r.version+" · "+r.text+" · "+(r.status==="applied"?"Applied v"+r.receipt.version:r.status==="review"?"Review: revision changed":r.supported?"Ready for review":"Awaiting manual review");
    el.append(line);
    if(r.supported&&r.status==="queued"){
     const button=document.createElement("button");button.type="button";button.textContent="APPLY COVER FOOTER · "+r.page_name;
     button.onclick=()=>void applyQueuedRequest(r);el.append(button);
    }
   }
  }catch(e){el.textContent="Could not read queued requests: "+e.message}
 }
 async function applyQueuedRequest(r){
  if(queueBusy||!assistantReady()||!copy||copy.issue.id!==r.issue_id||copy.version!==r.version)return assistantSay("Wait for a verified matching revision, then review this request.");
  if(!confirm("Centre only the three bottom text alignments on "+r.page_name+" at revision "+r.version+"? The current page selection will not change."))return;
  const active=copy,expected=copy.version,at=serial,route=API+encodeURIComponent(active.issue.id)+"/page-requests/"+encodeURIComponent(r.id)+"/apply";
  queueBusy=true;$("assistantQueue").disabled=true;$("frame").style.pointerEvents="none";
  try{
   let receipt;try{receipt=await api(route,{method:"POST"})}catch(e){if(!transient(e))throw e;receipt=await api(route,{method:"POST"})}
   if(receipt.issue_id!==active.issue.id||receipt.page_id!==r.page_id||receipt.id!==r.id||receipt.status!=="applied")throw Error("Applied receipt could not be verified.");
   const current=await api(API+encodeURIComponent(active.issue.id));
   if(copy!==active||serial!==at||dirty||saving||pendingSave||copy.version!==expected||current.version!==receipt.version){if(copy===active)showConflict(current.version,"Request receipt returned, but current edits need review.");return}
   const savedTarget=current.document.pages.find(p=>p.id===r.page_id);if(!savedTarget||!Array.isArray(receipt.layer_ids)||receipt.layer_ids.length!==3||!receipt.layer_ids.every(id=>savedTarget.layers.some(l=>l.id===id&&l.align==="center")))throw Error("Saved footer alignment did not match the receipt.");
   const selected=pageId;copy=current;lastVerifiedAt=new Date().toLocaleTimeString("en-GB");setPages();refreshMini(r.page_id);
   if(selected===r.page_id)openPage(selected);
   else {renderNavigation();state("Ask Tivvy · "+r.page_name+" applied and cloud verified v"+receipt.version,"good")}
   await refreshPageRequests();assistantSay("Applied · "+r.page_name+" · v"+receipt.version+" · "+receipt.changes+" alignment changes. All other pages retained.");
  }catch(e){assistantSay("Request stopped: "+e.message);await refreshPageRequests()}
  finally{queueBusy=false;$("assistantQueue").disabled=false;$("frame").style.pointerEvents=""}
 }
 $("assistantQueueRefresh").onclick=()=>void refreshPageRequests();
 $("assistantQueue").onclick=async()=>{
  if(queueBusy)return;
  const text=$("assistantInput").value.trim(),el=$("assistantQueueLog");
  if(!assistantReady()){el.textContent="Wait for a verified cloud save before queueing.";return}
  if(text.length<2){el.textContent="Enter your request in the box above.";return}
  const ctx={issue:copy.issue.id,version:copy.version,page:pageId,serial};
  const key=JSON.stringify([ctx.issue,ctx.version,ctx.page,text]);
  if(queuePending?.key!==key)queuePending={key,id:crypto.randomUUID()};
  const id=queuePending.id;
  queueBusy=true;$("assistantQueue").disabled=true;
  try{
   if(!await checkRemote()||copy.issue.id!==ctx.issue||copy.version!==ctx.version||pageId!==ctx.page||serial!==ctx.serial||!assistantReady())throw Error("Page or revision changed");
   await api(API+encodeURIComponent(ctx.issue)+"/page-requests",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({request_id:id,version:ctx.version,page_id:ctx.page,text})});
   queuePending=null;
   if(copy.issue.id===ctx.issue&&pageId===ctx.page){$("assistantInput").value="";await refreshPageRequests();assistantSay("Private page request saved. Review its target before applying; no artwork changed.")}
  }catch(e){el.textContent="Request not confirmed: "+e.message}
  finally{queueBusy=false;$("assistantQueue").disabled=false}
 };
 $("assistantCancel").onclick=()=>{assistantReset();assistantSay("Proposal discarded. No changes made.")};
 $("assistantPrepare").onclick=()=>{
  assistantReset();if(!assistantReady()){assistantSay("Wait for a verified cloud save before preparing a change.");return}
  const command=$("assistantInput").value.trim();if(!command)return;assistantSay("You: "+command);
  try{const order=planPageOrder(command,copy.document.pages);if(order){assistantProposal={issue:copy.issue.id,version:copy.version,serial,selected:pageId,order,summary:order.summary};assistantSay("Proposed: "+order.summary);$("assistantApply").disabled=false;$("assistantCancel").disabled=false;return}}catch(e){assistantSay(e.message+" No changes made.");return}
  const before=structuredClone(page()),after=structuredClone(before);let summary="";
  if(/^rename page:/i.test(command)){const name=command.slice(command.indexOf(":")+1).trim();if(!name||name.length>160){assistantSay("Enter a title of 1–160 characters.");return}after.name=name;summary="Rename: "+before.name+" → "+name}
  else if(/^float page$/i.test(command)){if(copy.document.pages.filter(x=>x.include!==false).length<=1&&before.include!==false){assistantSay("At least one page must remain included.");return}after.include=false;summary="Float "+before.name+"; retain all layers."}
  else if(/^include page$/i.test(command)){after.include=true;summary="Include "+before.name+" in the PDF."}
  else if(/^replace text:/i.test(command)){
   const args=command.slice(command.indexOf(":")+1).split("→").map(x=>x.trim());if(args.length!==2||!args[0]||!args[1]){assistantSay("Use replace text: old wording → new wording");return}
   const matches=after.layers.filter(l=>l.type==="text"&&!l.locked&&!l.hidden&&typeof l.text==="string"&&l.text.includes(args[0]));
   if(matches.length!==1){assistantSay("Exactly one unlocked visible text box must match; found "+matches.length+".");return}
   const l=matches[0];if(l.richHtml){assistantSay("This text box has rich formatting. Use direct editing until format-preserving replacements are supported.");return}
   l.text=l.text.replaceAll(args[0],args[1]);summary="Replace wording in "+l.name+": "+args[0]+" → "+args[1]
  }else{assistantSay("That command needs a conversational AI connection, which is not configured. No changes made.");return}
  if(JSON.stringify(before)===JSON.stringify(after)){assistantSay("No changes needed.");return}
  assistantProposal={issue:copy.issue.id,version:copy.version,before,after,summary};assistantSay("Proposed: "+summary);$("assistantApply").disabled=false;$("assistantCancel").disabled=false;
 };
 $("assistantApply").onclick=async()=>{
  const plan=assistantProposal;if(!plan)return;
  if(plan.order){
   if(!assistantReady()||copy.issue.id!==plan.issue||copy.version!==plan.version||serial!==plan.serial||pageId!==plan.selected){assistantReset();assistantSay("Page or revision changed. Prepare the proposal again; nothing applied.");return}
   assistantReset();const pages=copy.document.pages;
   if(plan.order.kind==="floatNumber"){const p=pages.find(x=>x.id===plan.order.id);if(!p||p.include===false||pages.filter(x=>x.include!==false).length<=1){assistantSay("Page changed. No changes made.");return}p.include=false}
   else{const included=pages.filter(x=>x.include!==false),byId=new Map(included.map(p=>[p.id,p]));if(plan.order.ordered.length!==included.length||new Set(plan.order.ordered).size!==included.length||plan.order.ordered.some(id=>!byId.has(id))){assistantSay("Page order changed. No changes made.");return}let n=0;copy.document.pages=pages.map(p=>p.include===false?p:byId.get(plan.order.ordered[n++]))}
   serial++;dirty=true;keepLocal();setPages();openPage(pageId);const ok=await save(false);assistantSay(ok?"Applied and cloud verified: "+plan.summary:"Save not verified. Check cloud status; recovery retained.");return
  }
  if(!assistantReady()||copy.issue.id!==plan.issue||copy.version!==plan.version||JSON.stringify(page())!==JSON.stringify(plan.before)){assistantReset();assistantSay("Page or revision changed. Prepare the proposal again; nothing applied.");return}
  assistantReset();const i=copy.document.pages.findIndex(x=>x.id===plan.before.id);copy.document.pages[i]=plan.after;serial++;dirty=true;keepLocal();setPages();openPage(plan.after.id);
  const ok=await save(false);assistantSay(ok?"Applied and cloud verified: "+plan.summary:"Save not verified. Check the cloud status; recovery retained.");
 };
 function jumpPage(){const n=Number($("jumpPage").value),included=copy?.document.pages.filter(x=>x.include!==false)||[];if(!Number.isInteger(n)||n<1||n>included.length){state("Enter a programme page from 1 to "+included.length,"bad");return}void navigatePage(included[n-1].id,true)}
 $("jumpGo").onclick=jumpPage;$("jumpPage").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();jumpPage()}});
 $("pageList").addEventListener("keydown",e=>{if(!["ArrowUp","ArrowDown"].includes(e.key))return;const current=e.target.closest(".pageItem");if(!current)return;e.preventDefault();const ids=Array.from(navButtons.keys()),i=ids.indexOf(current.dataset.page),next=ids[i+(e.key==="ArrowUp"?-1:1)];if(next)void navigatePage(next,true)});
 function setPages(){
  const sel=$("pages");sel.replaceChildren();
  let exportNo=0;copy.document.pages.forEach(p=>sel.add(new Option((p.include!==false?String(++exportNo)+". ":"FLOATED · ")+p.name,p.id)));
  if(copy.document.pages.some(p=>p.id===pageId))sel.value=pageId;
  sel.disabled=false;
 }
 function openPage(id){
  if(!copy||!copy.document.pages.some(p=>p.id===id))return;
  $("liveProofAlert").hidden=true;pageId=id;frameReady=false;loaded=false;$("frame").style.pointerEvents="";$("pages").value=id;renderNavigation();
  const pdfPage=sourcePdfPage(page());
  $("viewReference").disabled=!(pdfPage>=1&&pdfPage<=54&&referencePages.has(pdfPage));$("initial").hidden=true;$("frame").hidden=false;
  $("frame").src="/full-editor-frame?page="+encodeURIComponent(id)+"&cloudTrial=1&cloudIssue="+encodeURIComponent(copy.issue.id);
  state("Loading original V3 editor for "+page().name+
   (pdfPage>=1&&referencePages.has(pdfPage)?" · PDF reference page "+pdfPage+" available":
    " · No matching original PDF reference on this page"),"");
 }
 async function loadWork(id){
  if(!WORK.test(id))throw Error("Only separate work_ trials can use this editor");
  const obj=await api(API+encodeURIComponent(id));
  if(obj.document.migrationState!=="CLOUD_EDIT_TRIAL")throw Error("The selected issue is not an independent cloud trial");
  $("pageList").dataset.issue="";copy=obj;proofReview=null;proofRules=[];dirty=false;void loadProofLexicon();blocked=false;serial=0;pendingSave=null;retryDelay=2000;connectionWarning="";lastVerifiedAt=new Date().toLocaleTimeString("en-GB");conversionPageId="";$("frame").style.pointerEvents="";clearConflict();originalAssetRefs.clear();
  referencePages.clear();
  for(const ref of copy.document.referencePages||[])if(ref.original?.v3CloudAsset)referencePages.set(Number(ref.page),ref);
  try{
   const refs=await api(API+encodeURIComponent(id)+"/reference-pages");
   for(const item of refs.pages||[])referencePages.set(Number(item.pdf_page),item);
  }catch(e){state("Reference pages not yet available in cloud: "+e.message,"bad")}
  $("referenceMigrationLink").href="/reference-migration?issue="+encodeURIComponent(id);
  for(const p of copy.document.pages)for(const l of p.layers||[]){
   if(l&&l.id&&l.src&&typeof l.src==="object"&&(l.src.v3CloudAsset||l.src.v3LibraryAsset))
    originalAssetRefs.set(p.id+"|"+String(l.id),structuredClone(l.src));
  }
  // Read legacy per-issue recovery when upgrading an already open trial,
  // but write ONLY the isolated per-tab key from this version onward.
  const saved=localStorage.getItem(storageKey())||localStorage.getItem(legacyStorageKey());
  if(saved){let fallback;try{fallback=JSON.parse(saved)}catch{}
   if(fallback&&fallback.version===obj.version&&JSON.stringify(fallback.document)!==JSON.stringify(obj.document)){
    if(confirm("An unsaved local trial recovery exists. Restore its edits to this cloud working copy?")){
     copy.document=fallback.document;dirty=true;serial++;keepLocal();schedule();
    }
   }else if(fallback&&fallback.version!==obj.version){state("An old local recovery differs from the newer cloud version. It was not silently applied.","bad")}
  }
  setPages();openPage(copy.document.pages[0].id);$("refresh").disabled=false;$("check").disabled=false;
 }
 async function refreshList(){
  const me=await api("/api/me");role=me.role;
  if(!["admin","editor"].includes(role))throw Error("Editing rights required");
  const listing=await api("/api/issues");const select=$("working");select.replaceChildren(new Option("Choose separate cloud working copy",""));
  for(const item of listing.issues)if(WORK.test(item.id)){
   select.add(new Option(item.title+" · v"+item.current_version,item.id));
  }
  state("Protected connection verified · "+role+". Choose a separate working copy.");
 }
 window.addEventListener("message",e=>{
  if(e.origin!==location.origin||e.source!==$("frame").contentWindow||!copy)return;
  const data=e.data||{};
  if(data.cloudIssue&&data.cloudIssue!==copy.issue.id)return;
  if(data.pageId!==pageId)return;
  if(data.type==="tivvy-cloud-artwork-picker"){openArtwork(data);return}
  if(data.type==="tivvy-cloud-artwork-reference"){
   const ref=data.asset;
   if(ref&&/^[0-9a-f-]{36}$/.test(ref.v3LibraryAsset)&&typeof data.layerId==="string")originalAssetRefs.set(pageId+"|"+data.layerId,structuredClone(ref));
   return
  }
  if(data.type==="tivvy-v3-ready"){frameReady=true;inject();return}
  if(data.type==="tivvy-cloud-loaded"){loaded=true;observeEditorial();updateLegacyControl();state("Original full V3 editor loaded: "+page().name+". Edits will auto-save to cloud.");return}
  if(data.type==="tivvy-cloud-load-error"){loaded=false;$("frame").style.pointerEvents="none";state("Full V3 page load failed: "+data.error+". Editing disabled for this page; saved layers retained.","bad");return}
  if(data.type==="tivvy-cloud-layer-snapshot"){
   if(!loaded)return;
   try{
    const result=fromEditor(JSON.parse(data.snapshot));
    if(JSON.stringify(page().layers||[])===JSON.stringify(result))return;
    const priorProof=editorialFindings(page());page().layers=result;serial++;dirty=true;updateLegacyControl();showNewProof(priorProof,editorialFindings(page()));renderEditorialWarnings();const backed=keepLocal();
    state(backed?"Local recovery stored · cloud autosave pending…":"Local backup unavailable; cloud autosave pending…",backed?"":"bad");
    schedule();
   }catch(err){blocked=true;dirty=true;keepLocal();state("CLOUD SAVE BLOCKED: "+err.message,"bad")}
  }
 });
 function artworkInventory(){
  const assets=new Map();let n=0;
  for(const p of copy.document.pages){if(p.include===false)continue;n++;
   for(const l of p.layers||[]){if(l.type!=="image"||!l.src)continue;
    const ref=l.src,kind=ref.v3LibraryAsset?"Library":ref.v3CloudAsset?"Archived cloud artwork":typeof ref==="string"&&ref.startsWith("__v3_builtin_")?"Built-in branding":"Other reference";
    const id=ref.v3LibraryAsset||ref.v3CloudAsset||(typeof ref==="string"&&ref.length<200?ref:p.id+"|"+l.id),key=kind+"|"+id;
    if(!assets.has(key))assets.set(key,{kind,id,suggestedTitle:l.name||p.name,suggestedTags:[],uses:[]});const row=assets.get(key);
    if(!row.suggestedTags.includes(p.name))row.suggestedTags.push(p.name);row.uses.push({page:n,pageName:p.name,layerName:l.name||"",layerId:l.id});
   }
  }
  return Array.from(assets.values());
 }
 $("reviewArtwork").onclick=()=>{if(!copy)return;const rows=artworkInventory();const el=$("artInventoryList");el.replaceChildren();$("artInventorySummary").textContent=rows.length+" unique image references in included pages · "+rows.filter(x=>x.kind==="Library").length+" already in reusable library";for(const row of rows){const p=document.createElement("p");p.textContent=row.suggestedTitle+" · "+row.kind+" · pages "+Array.from(new Set(row.uses.map(x=>x.page))).join(", ");el.append(p)}$("artInventory").showModal()};
 $("inventoryClose").onclick=()=>$("artInventory").close();
 $("inventoryDownload").onclick=()=>{if(!copy)return;const blob=new Blob([JSON.stringify({issue:copy.issue.id,version:copy.version,assets:artworkInventory()},null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="tivvy-artwork-metadata-review-v"+copy.version+".json";link.click();setTimeout(()=>URL.revokeObjectURL(url),15000)};
 function artSay(message){$("artworkStatus").textContent=message}
 function clearArtworkPreview(){
  chosenArtwork=null;$("artPreview").hidden=true;$("artPreview").removeAttribute("src");$("artPreviewLabel").textContent="Choose an image to preview it.";
  $("artVivSource").hidden=true;$("artVivSource").removeAttribute("href");$("artVivRights").checked=false;$("artInsert").disabled=artworkMode==="viv";
 }
 function artMode(mode){
  if(artworkBusy)return;
  artworkSearchSerial++;artworkMode=mode;verifiedUpload=null;clearArtworkPreview();$("artworkResults").replaceChildren();
  $("artUpload").hidden=mode!=="new";$("artSearch").hidden=mode==="new";$("artVivOptions").hidden=mode!=="viv";
  $("artQuery").placeholder=mode==="viv"?"Search players, fixtures, albums or dates…":"Search titles, tags, credits…";
  for(const [id,kind] of [["artNew","new"],["artExisting","existing"],["artViv","viv"]]){
   $(id).classList.toggle("gold",mode===kind);$(id).setAttribute("aria-pressed",String(mode===kind));
  }
  artSay("");if(mode!=="new")void searchArtwork()
 }
 let artVivOffset=0;
 async function searchArtwork(offset=0){
  if(artworkBusy)return;
  const mode=artworkMode,token=++artworkSearchSerial,viv=mode==="viv",q=$("artQuery").value.trim();
  $("artVivPaging").hidden=true;
  clearArtworkPreview();
  const el=$("artworkResults");el.replaceChildren();artSay(viv?"Searching Viv’s Flickr archive…":"Searching protected library…");
  try{
   const result=await api((viv?"/api/sources/viv?q=":"/api/library/assets?q=")+encodeURIComponent(q)+(viv?"&album="+encodeURIComponent($("artVivAlbum").value)+"&offset="+encodeURIComponent(offset):""));
   if(token!==artworkSearchSerial||!$("artworkDialog").open||artworkMode!==mode)return;
   if(viv){
    const sel=$("artVivAlbum"),previous=sel.value;sel.replaceChildren(new Option("All Flickr albums",""));
    for(const a of result.albums||[])sel.add(new Option(a.title,a.id));
    if(Array.from(sel.options).some(o=>o.value===previous))sel.value=previous;
   }
   for(const item of (viv?result.results:result.items)||[]){
    if(viv?!/^\\d{6,24}$/.test(item.photo_id):!String(item.mime_type).startsWith("image/")||!/^[0-9a-f-]{36}$/.test(item.id))continue;
    const label=item.title||(viv?item.album_title:item.original_filename)||"Match photograph";
    const detail=viv?[item.album_title,item.date_taken?.slice(0,10),"Viv Curtis"].filter(Boolean).join(" · "):(item.category||"Uncategorised")+(item.credit?" · "+item.credit:"");
    const button=document.createElement("button");button.type="button";button.className=viv?"artVivResult":"";
    if(viv&&item.thumbnail_url){
     const img=document.createElement("img");img.src=item.thumbnail_url;img.alt="";img.loading="lazy";button.append(img);
    }
    const copy=document.createElement("span");copy.textContent=label+" · "+detail;button.append(copy);
    button.onclick=()=>{
     chosenArtwork=item;const preview=$("artPreview"),src=viv?item.thumbnail_url:"/api/library/assets/"+item.id+"/original";
     preview.hidden=!src;if(src)preview.src=src;else preview.removeAttribute("src");
     $("artPreviewLabel").textContent=label+" · "+detail+(viv?" · Flickr preview":"");
     for(const b of el.querySelectorAll("button"))b.classList.toggle("chosen",b===button);
     if(!artworkContext.replaceId)$("artLayerName").value=label;
     $("artVivRights").checked=false;
     if(viv){
      const out=$("artVivSource");out.href="https://www.flickr.com/photos/90186291@N04/"+item.photo_id+"/";out.hidden=false;
      $("artInsert").disabled=true;
      artSay(item.original_available?"Confirm permission to use the full-resolution original.":"No full-resolution original is indexed; open this photo on Flickr.");
     }else artSay("Selected "+label);
    };el.append(button)
   }
   const total=viv?Number(result.total_matches):el.childElementCount;
   if(viv){
    artVivOffset=Number(result.offset)||0;const end=Math.min(total,artVivOffset+el.childElementCount);
    $("artVivPaging").hidden=total<=100;
    $("artVivRange").textContent=total?(artVivOffset+1)+"–"+end+" / "+total:"0";
    $("artVivPrev").disabled=artVivOffset===0;$("artVivNext").disabled=end>=total;
   }
   artSay(!el.childElementCount?(viv?"No matching Flickr photos."+(result.from_snapshot&&result.source_updated_at?" Cached catalogue dated "+String(result.source_updated_at).slice(0,10)+". Recent photos may be missing.":" Try an opponent, player, album or YYYY-MM-DD date."):"No matching images."):(el.childElementCount+" matching images shown"+(total>el.childElementCount?" of "+total:"")+(viv?" · Viv Curtis"+(result.from_snapshot&&result.source_updated_at?" · Catalogue snapshot "+String(result.source_updated_at).slice(0,10):""):"")));
  }catch(e){if(token===artworkSearchSerial&&$("artworkDialog").open)artSay((viv?"Flickr search unavailable: ":"Library search unavailable: ")+e.message)}
 }
 function openArtwork(data){
  if(!loaded||blocked||conflictDetected||saving||artworkBusy){state("Artwork picker unavailable until current save is verified.","bad");return}
  const replacement=data.replaceId?page().layers?.find(l=>l.id===data.replaceId):null;
  if(data.replaceId&&(!replacement||replacement.type!=="image"||replacement.locked)){state("Select one unlocked image layer to replace.","bad");return}
  artworkContext={issue:copy.issue.id,page:pageId,replaceId:replacement?.id||"",serial};
  $("artworkTarget").textContent=(replacement?"Replace "+replacement.name+" on ":"Insert new artwork on ")+page().name;
  for(const id of ["artTitle","artCredit","artFixture","artDescription","artTags","artQuery","artFile"])$(id).value="";
  $("artVivAlbum").value="";$("artPlacementLabel").hidden=!!replacement;$("artPlacement").value="auto";$("artLayerName").value=replacement?.name||"";$("artworkResults").replaceChildren();artMode("new");$("artworkDialog").showModal();
 }
 $("artNew").onclick=()=>artMode("new");$("artExisting").onclick=()=>artMode("existing");$("artViv").onclick=()=>artMode("viv");
 $("artVivPrev").onclick=()=>void searchArtwork(Math.max(0,artVivOffset-100));$("artVivNext").onclick=()=>void searchArtwork(artVivOffset+100);
 $("artVivAlbum").onchange=()=>void searchArtwork();$("artVivRights").onchange=()=>{$("artInsert").disabled=!$("artVivRights").checked||!chosenArtwork?.original_available};$("artFind").onclick=()=>void searchArtwork();
 $("artQuery").addEventListener("input",()=>{if(artworkMode==="viv")$("artVivAlbum").value=""});
 $("artQuery").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();void searchArtwork()}});
 $("artFile").onchange=()=>{verifiedUpload=null;const f=$("artFile").files[0];if(f){const title=f.name.replace(/\\.[^.]+$/,"");if(!$("artTitle").value)$("artTitle").value=title;if(!$("artLayerName").value)$("artLayerName").value=title;artSay("Original file selected · "+f.size.toLocaleString()+" bytes")}};
 $("artCancel").onclick=()=>{if(!artworkBusy)$("artworkDialog").close()};
 $("artworkDialog").addEventListener("cancel",e=>{if(artworkBusy)e.preventDefault()});
 async function hashBytes(raw){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),x=>x.toString(16).padStart(2,"0")).join("")}
 $("artInsert").onclick=async()=>{
  if(artworkBusy||!artworkContext)return;const ctx=artworkContext;artworkBusy=true;
  for(const id of ["artInsert","artCancel","artNew","artExisting","artViv","artFind","artFile","artVivAlbum","artVivRights"])$(id).disabled=true;
  try{
   if(copy.issue.id!==ctx.issue||pageId!==ctx.page||blocked||conflictDetected)throw Error("The page or cloud revision has changed");
   if(dirty&&!await save(false))throw Error("Current edits must be verified before inserting artwork");
   let ref,imageWidth=0,imageHeight=0;
   if(artworkMode==="new"){
    const f=$("artFile").files[0],title=$("artTitle").value.trim();if(!f||!title)throw Error("Choose an original image and enter its title");
    if(!["image/png","image/jpeg","image/webp","image/gif","image/avif"].includes(f.type)||f.size<1||f.size>95000000)throw Error("Unsupported image or file over 95 MB");
    const bitmap=await createImageBitmap(f);imageWidth=bitmap.width;imageHeight=bitmap.height;bitmap.close();
    const hash=await hashBytes(await f.arrayBuffer());
    if(!verifiedUpload||verifiedUpload.sha256!==hash){
     artSay("Uploading original bytes…");const u=await api("/api/library/assets",{method:"POST",headers:{"content-type":f.type,"x-file-name":f.name,"x-original-sha256":hash},body:f});
     if(u.byte_size!==f.size||!/^[0-9a-f-]{36}$/.test(u.id))throw Error("Original upload not confirmed");
     const response=await fetch("/api/library/assets/"+u.id+"/original",{credentials:"same-origin",cache:"no-store"});
     if(!response.ok)throw Error("Original read-back HTTP "+response.status);
     const bytes=await response.arrayBuffer();if(bytes.byteLength!==f.size||await hashBytes(bytes)!==hash)throw Error("Original artwork checksum mismatch");
     verifiedUpload={v3LibraryAsset:u.id,mime_type:f.type,sha256:hash,size:f.size};
    }
    const fixture=$("artFixture").value.trim(),tags=$("artTags").value.split(",").map(x=>x.trim()).filter(Boolean);
    if(fixture)tags.push(fixture.slice(0,50));
    artSay("Saving artwork metadata…");await api("/api/library/assets/"+verifiedUpload.v3LibraryAsset,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({action:"metadata",title,category:$("artCategory").value,credit:$("artCredit").value.trim(),description:($("artDescription").value.trim()+(fixture?"\\nFixture: "+fixture:"")).trim(),tags})});
    ref=verifiedUpload;
   }else if(artworkMode==="viv"){
    const item=chosenArtwork;if(!item?.original_available||!$("artVivRights").checked)throw Error("Select an original and confirm you have permission");
    const id=item.photo_id,tag="flickr:"+id;
    artSay("Checking whether this original is already in the library…");
    const found=await api("/api/library/assets?q="+encodeURIComponent(tag));
    const saved=(found.items||[]).find(x=>x.credit==="Viv Curtis"&&x.tags?.includes(tag)&&x.sha256&&/^[0-9a-f-]{36}$/.test(x.id));
    artSay(saved?"Verifying the saved original…":"Retrieving the full-resolution Flickr original…");
    const source=await fetch(saved?"/api/library/assets/"+saved.id+"/original":"/api/sources/viv/original/"+id,{credentials:"same-origin",cache:"no-store"});
    if(!source.ok){let error;try{error=(await source.json()).error}catch{}throw Error(error||"Original image unavailable (HTTP "+source.status+")")};
    const file=await source.blob(),raw=await file.arrayBuffer(),hash=await hashBytes(raw);
    const ext={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","image/gif":"gif","image/avif":"avif"}[file.type];
    if(!ext||!raw.byteLength||raw.byteLength>95000000||(saved&&(saved.byte_size!==raw.byteLength||saved.sha256!==hash)))throw Error("Original failed verification");
    const bitmap=await createImageBitmap(file);imageWidth=bitmap.width;imageHeight=bitmap.height;bitmap.close();
    let assetId=saved?.id;
    if(!assetId){
     if(!verifiedUpload||verifiedUpload.sha256!==hash){
      artSay("Saving unchanged original bytes to the artwork library…");
      const u=await api("/api/library/assets",{method:"POST",headers:{"content-type":file.type,"x-file-name":"viv-flickr-"+id+"."+ext,"x-original-sha256":hash},body:file});
      if(!/^[0-9a-f-]{36}$/.test(u.id)||u.byte_size!==raw.byteLength)throw Error("Original upload not confirmed");
      const back=await fetch("/api/library/assets/"+u.id+"/original",{credentials:"same-origin",cache:"no-store"});
      if(!back.ok)throw Error("Original read-back failed");const bytes=await back.arrayBuffer();
      if(bytes.byteLength!==raw.byteLength||await hashBytes(bytes)!==hash)throw Error("Original checksum mismatch");
      verifiedUpload={v3LibraryAsset:u.id,sha256:hash};
     }
     assetId=verifiedUpload.v3LibraryAsset;
     await api("/api/library/assets/"+assetId,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({action:"metadata",title:item.title||item.album_title||"Viv Curtis photograph",category:"Match photograph",credit:"Viv Curtis",description:[item.album_title,item.date_taken,"Source: https://www.flickr.com/photos/90186291@N04/"+id+"/"].filter(Boolean).join("\\n"),tags:[tag,item.album_title,item.date_taken?.slice(0,10)].filter(Boolean)})});
    }
    ref={v3LibraryAsset:assetId,mime_type:file.type,sha256:hash,size:raw.byteLength};
   }else{
    const item=chosenArtwork;if(!item)throw Error("Select an image from the library");
    artSay("Verifying original library image…");const response=await fetch("/api/library/assets/"+item.id+"/original",{credentials:"same-origin",cache:"no-store"});if(!response.ok)throw Error("Original image unavailable");
    const raw=await response.arrayBuffer(),hash=await hashBytes(raw);if(raw.byteLength!==item.byte_size||(item.sha256&&hash!==item.sha256))throw Error("Stored original failed verification");
    const bitmap=await createImageBitmap(new Blob([raw],{type:item.mime_type}));imageWidth=bitmap.width;imageHeight=bitmap.height;bitmap.close();
    ref={v3LibraryAsset:item.id,mime_type:item.mime_type,sha256:hash,size:raw.byteLength};
   }
   if(copy.issue.id!==ctx.issue||pageId!==ctx.page||serial!==ctx.serial||blocked||conflictDetected||saving||dirty)throw Error("Page changed during artwork registration; original remains in library. Reopen picker.");
   if(!await checkRemote())throw Error("Latest cloud revision could not be confirmed");
   if(copy.issue.id!==ctx.issue||pageId!==ctx.page||serial!==ctx.serial||dirty||blocked||saving)throw Error("Page changed before insertion");
   const name=$("artLayerName").value.trim()||$("artTitle").value.trim()||chosenArtwork?.title||"Artwork";
   $("frame").contentWindow.postMessage({type:"tivvy-cloud-artwork-insert",cloudIssue:ctx.issue,pageId:ctx.page,replaceId:ctx.replaceId,asset:ref,layerName:name,imageWidth,imageHeight,placement:$("artPlacement").value},location.origin);
   $("artworkDialog").close();state("Original artwork verified · inserting native layer…");
  }catch(e){artSay("Artwork not inserted: "+e.message+". Any registered original remains in the library.")}
  finally{artworkBusy=false;for(const id of ["artInsert","artCancel","artNew","artExisting","artViv","artFind","artFile","artVivAlbum","artVivRights"])$(id).disabled=false;if(artworkMode==="viv")$("artInsert").disabled=!$("artVivRights").checked||!chosenArtwork?.original_available}
 };
 $("open").onclick=async()=>{try{if(dirty&&!await save(false))return;await loadWork($("working").value)}catch(e){state("Cannot open working copy: "+e.message,"bad")}};
 $("pages").onchange=async()=>{
  const target=$("pages").value;
  if(dirty&&!await save(false)){$("pages").value=pageId;return}
  openPage(target);
 };
 $("refresh").onclick=async()=>{
  if(!copy)return;
  if(dirty&&!await save(false))return;
  try{await loadWork(copy.issue.id)}catch(e){state("Cloud reload failed: "+e.message,"bad")}
 };
 $("viewReference").onclick=()=>{
  if(!copy||!page())return;
  const pdfPage=sourcePdfPage(page());
  if(!referencePages.has(pdfPage)){state("Original PDF reference not migrated for page "+pdfPage,"bad");return}
  window.open(referenceUrl(pdfPage),"_blank","noopener,noreferrer");
 };
 $("downloadProgramme").onclick=()=>{if(!copy||dirty||saving||blocked||conflictDetected||pendingSave||connectionWarning)return;window.open("/programme-export?issue="+encodeURIComponent(copy.issue.id)+"&version="+copy.version+"&page="+encodeURIComponent(pageId),"_blank","noopener,noreferrer")};
 $("check").onclick=async()=>{if(await checkRemote())state("No newer cloud revision found · current copy v"+copy.version,"good")};
 $("save").onclick=async()=>{
  if(conflictDetected){state("Conflict active. Export your unsaved copy and reload only after reviewing it.","bad");return}
  if(blocked&&!pendingSave){state("Save blocked by an unresolved editing error. Download recovery before reloading.","bad");return}
  blocked=false;await save(false);
 };
 $("exportRecovery").onclick=exportRecovery;$("backupNow").onclick=exportRecovery;
 $("discardAndReload").onclick=async()=>{
  if(!copy)return;
  if(!confirm("This discards unsaved edits in THIS CLOUD TRIAL TAB and its recovery cache. Have you downloaded a recovery JSON if you need the changes?"))return;
  const id=copy.issue.id,key=storageKey();
  try{
   // The user explicitly chose to discard this trial tab's unsaved changes.
   // The historical archive and original GitHub Pages programme are untouched.
   clearTimeout(timer);blocked=true;
   const latest=await api(API+encodeURIComponent(id));
   if(latest.document.migrationState!=="CLOUD_EDIT_TRIAL")throw Error("Not a trial working copy");
   localStorage.removeItem(key);
   localStorage.removeItem(legacyStorageKey());
   await loadWork(id);
   state("Reloaded cloud revision "+latest.version+". Previous unsaved trial changes were discarded on request.","good");
  }catch(e){showConflict(remoteVersion,"Could not reload safely: "+e.message+". Download your recovery before retrying.")}
 };
 setInterval(()=>{if(document.visibilityState==="visible")void checkRemote()},30000);
 document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")void checkRemote()});
 window.addEventListener("beforeunload",e=>{if(dirty){keepLocal();e.preventDefault();e.returnValue=""}});
 (async()=>{try{await refreshList();const value=new URLSearchParams(location.search).get("issue");
  if(value&&WORK.test(value)){$("working").value=value;await loadWork(value)}
 }catch(e){state("Cloud access failed: "+e.message,"bad")}})();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data: https://live.staticflickr.com https://raw.githubusercontent.com/nickabull/Tiverton-Town-Get-Player-Info/main/assets/locked-crests/; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}


function referenceMigrationPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Tivvy · Original PDF Reference Artwork Cloud Migration</title>
 <style>*{box-sizing:border-box}body{font:14px system-ui,Arial;background:#17181b;color:#eee;margin:0}
 main{max-width:1080px;margin:auto;padding:22px}h1,h2{color:#ffda00}h1{font-size:29px}
 a{color:#ffda00}section{border:1px solid #57595d;border-radius:8px;padding:18px;margin:16px 0}
 button,select,input{font:inherit;background:#2b2d32;color:white;border:1px solid #70727b;padding:10px;border-radius:4px}
 button{cursor:pointer}button:disabled{opacity:.45;cursor:not-allowed}.gold{background:#ffda00;color:#171717;font-weight:bold}
 select{max-width:100%;min-width:250px}input[type=file]{width:100%}label{display:block;margin:8px 0}
 .good{color:#96eead}.bad{color:#ff9f9f}.muted{color:#ccc}pre{background:#24262a;padding:12px;max-height:330px;overflow:auto;white-space:pre-wrap;word-break:break-word}
 #preview{width:100%;max-width:530px;border:1px solid #555;display:none}
 </style><main>
 <h1>TIVVY · ORIGINAL PDF REFERENCE ARTWORK</h1>
 <p class="muted">Migrate the exact 54 JPEG pages extracted from the original programme PDF. This only adds references to a <strong>separate cloud working copy</strong>. It does not edit page layers, overwrite the historical archive or change original photos. Every JPEG is uploaded and read back byte-for-byte with a SHA-256 check.</p>
 <p id="identity">Checking secure login…</p>
 <section><h2>1. Select your separate cloud working copy</h2>
 <select id="issue"><option value="">Choose an editable cloud trial</option></select>
 <button id="refresh">REFRESH CLOUD REFERENCES</button>
 <p id="current" class="muted">Select a working copy.</p></section>
 <section><h2>2. Choose the original 54-page reference ZIP</h2>
 <p>Use the same ZIP you originally imported into Programme Designer. Its contents must be named <code>pages/page-01.jpg</code> through <code>pages/page-54.jpg</code>. If you no longer have the ZIP, the original browser Designer can export a new copy of its stored reference pages.</p>
 <input id="source" type="file" accept=".zip,application/zip">
 <p><button id="analyse">ANALYSE ORIGINALS · NO UPLOAD</button></p>
 <pre id="report">No ZIP selected.</pre></section>
 <section><h2>3. Safely migrate and verify</h2>
 <p>Previously imported pages with identical checksums are skipped. Completed pages survive interrupted transfers; you can select the ZIP again to resume. No JPEG recompression or quality loss.</p>
 <button id="migrate" class="gold" disabled>UPLOAD AND VERIFY ORIGINAL 54 PAGES</button>
 <p id="progress" role="status"></p><pre id="log"></pre></section>
 <section><h2>4. Browse originals recovered from the cloud</h2>
 <label for="page">Original PDF page</label><select id="page"></select>
 <button id="view">VIEW STORED ORIGINAL PAGE</button><button id="recoveryZip" class="gold">VERIFY & DOWNLOAD COMPLETE 54-PAGE RECOVERY ZIP</button><p id="viewStatus"></p>
 <img id="preview" alt="Verified original PDF reference page">
 <p class="muted">The full V3 Cloud Designer uses these images for its tracing/reference overlay. The original Designer's local IndexedDB copies remain unchanged.</p></section>
 <p><a href="/full-designer">FULL V3 CLOUD DESIGNER</a> · <a href="/activity-log">ACTIVITY LOG</a></p></main>
 <script src="https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js"></script>
 <script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id);let issue="",zip=null,manifest=[],busy=false,previous=new Map();
 const path=id=>"/api/issues/"+encodeURIComponent(id);
 async function api(url,options){const response=await fetch(url,{credentials:"same-origin",cache:"no-store",...options});
  const result=await response.json();if(!response.ok||!result.ok)throw Error(result.error||"HTTP "+response.status);return result}
 function say(id,text,bad=false){$(id).textContent=text;$(id).className=bad?"bad":"muted"}
 const sha=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),n=>n.toString(16).padStart(2,"0")).join("");
 function name(n){return "page-"+String(n).padStart(2,"0")+".jpg"}
 async function refresh(){
  if(!issue){say("current","Choose a separate cloud working copy.");return}
  const data=await api(path(issue)+"/reference-pages");
  previous=new Map(data.pages.map(x=>[x.pdf_page,x]));
  say("current",data.pages.length+" of 54 original PDF pages are already stored and mapped for this cloud working copy.");
  $("page").replaceChildren();
  for(let n=1;n<=54;n++)$("page").add(new Option("PDF page "+n+(previous.has(n)?" · cloud":" · missing"),n));
 }
 async function analyse(){
  if(busy)return;
  const file=$("source").files[0];
  manifest=[];zip=null;$("migrate").disabled=true;
  if(!file){say("report","Select original reference ZIP first.",true);return}
  if(file.size>75000000){say("report","Original ZIP exceeds expected 75 MB safety limit. Source untouched.",true);return}
  if(!window.JSZip){say("report","ZIP reader unavailable; original file unchanged.",true);return}
  say("report","Checking all 54 source JPEG entries without changing anything…");
  try{
   zip=await JSZip.loadAsync(file);
   let total=0;
   for(let n=1;n<=54;n++){
    const entry=zip.file("pages/"+name(n));
    if(!entry)throw Error("Missing original "+name(n)+"; nothing uploaded.");
    const bytes=await entry.async("uint8array");
    if(bytes.byteLength<4||bytes.byteLength>25000000||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255)throw Error("Invalid original JPEG at PDF page "+n);
    total+=bytes.byteLength;
    manifest.push({pdf_page:n,bytes:bytes.byteLength,sha256:await sha(bytes),name:name(n)});
    if(n%9===0)say("report","Checked "+n+" / 54 unchanged JPEG originals…");
   }
   say("report","READY: 54 of 54 JPEG originals verified in ZIP · "+(total/1000000).toFixed(1)+" MB uncompressed image bytes · 0 missing. NO UPLOAD YET. Previous cloud matches will be skipped.");
   $("migrate").disabled=!issue;
  }catch(e){manifest=[];zip=null;say("report","ZIP VALIDATION FAILED: "+e.message,true)}
 }
 async function migrate(){
  if(busy||!issue||manifest.length!==54||!zip)return;
  if(!confirm("Upload original PDF reference JPEGs into this separate cloud working copy? Existing original browser artwork and approved programme layouts will not be changed."))return;
  busy=true;$("migrate").disabled=true;$("issue").disabled=true;$("source").disabled=true;$("analyse").disabled=true;$("refresh").disabled=true;
  let completed=0,skipped=0;
  try{
   await refresh();
   for(const item of manifest){
    const earlier=previous.get(item.pdf_page);
    if(earlier?.sha256===item.sha256){skipped++;completed++;say("progress","Verified existing "+completed+"/54 · "+skipped+" skipped");continue}
    const bytes=await zip.file("pages/"+item.name).async("uint8array");
    if(await sha(bytes)!==item.sha256)throw Error(item.name+" checksum changed since analysis");
    say("progress","Uploading original JPEG "+item.pdf_page+"/54…");
    const upload=await api(path(issue)+"/assets",{method:"POST",headers:{"content-type":"image/jpeg","x-file-name":item.name},body:new Blob([bytes],{type:"image/jpeg"})});
    if(upload.byte_size!==bytes.byteLength)throw Error(item.name+" byte count changed during upload");
    const response=await fetch(path(issue)+"/assets/"+encodeURIComponent(upload.asset_id),{credentials:"same-origin",cache:"no-store"});
    if(!response.ok)throw Error(item.name+" original read-back HTTP "+response.status);
    const returned=new Uint8Array(await response.arrayBuffer());
    if(returned.byteLength!==bytes.byteLength||await sha(returned)!==item.sha256)throw Error(item.name+" cloud read-back checksum mismatch");
    const mapped=await api(path(issue)+"/reference-pages/"+item.pdf_page,{method:"PUT",headers:{"content-type":"application/json"},
      body:JSON.stringify({asset_id:upload.asset_id,sha256:item.sha256})});
    if(mapped.sha256!==item.sha256)throw Error(item.name+" reference mapping not confirmed");
    completed++;
    $("log").textContent+="PDF page "+item.pdf_page+" · original JPEG SHA-256 verified · "+item.bytes+" bytes\\n";
    say("progress","VERIFIED "+completed+"/54 · "+skipped+" existing pages skipped");
   }
   await refresh();
   if(previous.size!==54)throw Error("Incomplete cloud reference list: "+previous.size+"/54");
   for(const item of manifest)if(previous.get(item.pdf_page)?.sha256!==item.sha256)throw Error("Final reference mapping mismatch at page "+item.pdf_page);
   say("progress","ALL 54 ORIGINAL PDF REFERENCE PAGES VERIFIED IN CLOUD · byte-identical · "+skipped+" existing matches reused.");
  }catch(e){say("progress","PARTIAL UPLOAD / RECOVERY SAFE: "+e.message+". Completed originals remain stored. Reanalyse ZIP and rerun to resume.",true)}
  finally{busy=false;$("migrate").disabled=manifest.length!==54;$("issue").disabled=false;$("source").disabled=false;$("analyse").disabled=false;$("refresh").disabled=false}
 }
 async function listIssues(){
  const data=await api("/api/issues");
  const sel=$("issue");sel.replaceChildren(new Option("Choose cloud working copy",""));
  for(const x of data.issues)if(/^work_[a-f0-9]{32}$/.test(x.id)){
    const issueDoc=await api(path(x.id));
    if(issueDoc.document?.migrationState==="CLOUD_EDIT_TRIAL")sel.add(new Option(x.title,x.id));
  }
  const requested=new URLSearchParams(location.search).get("issue");
  if(requested&&Array.from(sel.options).some(o=>o.value===requested)){sel.value=requested;issue=requested;await refresh()}
 }
 $("issue").onchange=async()=>{issue=$("issue").value;manifest=[];zip=null;$("migrate").disabled=true;await refresh()};
 $("source").onchange=()=>{if(busy)return;zip=null;manifest=[];$("migrate").disabled=true;say("report","New ZIP selected. Click ANALYSE ORIGINALS before any upload.")};
 $("refresh").onclick=refresh;
 $("analyse").onclick=analyse;$("migrate").onclick=migrate;
 $("view").onclick=()=>{
  if(!issue)return;
  const n=Number($("page").value);
  if(!previous.has(n)){say("viewStatus","Original PDF page "+n+" has not been migrated.",true);$("preview").style.display="none";return}
  $("preview").src=path(issue)+"/reference-pages/"+n;$("preview").style.display="block";
  say("viewStatus","Showing private original JPEG from R2 · PDF page "+n);
 };

 $("recoveryZip").onclick=async()=>{
  if(busy||!issue)return;
  busy=true;$("recoveryZip").disabled=true;
  try{
   await refresh();
   if(previous.size!==54)throw Error("Only "+previous.size+"/54 originals in cloud. Resume upload before recovery.");
   if(!window.JSZip)throw Error("ZIP packager unavailable");
   const packageZip=new JSZip(),folder=packageZip.folder("pages");
   for(let n=1;n<=54;n++){
    const item=previous.get(n);
    if(!item||!/^[0-9a-f]{64}$/.test(item.sha256))throw Error("Missing verified reference page "+n);
    say("viewStatus","Downloading and checksum-checking cloud source page "+n+"/54…");
    const response=await fetch(path(issue)+"/reference-pages/"+n,{credentials:"same-origin",cache:"no-store"});
    if(!response.ok)throw Error("Cannot recover page "+n+": HTTP "+response.status);
    const original=new Uint8Array(await response.arrayBuffer());
    if(original.length!==item.byte_size||await sha(original)!==item.sha256)throw Error("Recovered page "+n+" failed byte-size or SHA-256 test");
    folder.file(name(n),original,{binary:true,compression:"STORE"});
   }
   say("viewStatus","All 54 cloud originals verified. Packaging recovered reference ZIP…");
   const blob=await packageZip.generateAsync({type:"blob",compression:"STORE"});
   const link=document.createElement("a"),url=URL.createObjectURL(blob);
   link.href=url;link.download="tivvy-cloud-reference-54-pages-verified.zip";link.click();
   setTimeout(()=>URL.revokeObjectURL(url),30000);
   say("viewStatus","RECOVERY VERIFIED · 54 original JPEGs matched their stored SHA-256 checksums · ZIP downloaded.");
  }catch(e){say("viewStatus","REFERENCE RECOVERY NOT VERIFIED: "+e.message,true)}
  finally{busy=false;$("recoveryZip").disabled=false}
 };
 $("preview").onerror=()=>say("viewStatus","Cannot read protected original reference image.",true);
 (async()=>{try{const me=await api("/api/me");if(!["admin","editor"].includes(me.role))throw Error("Editor rights required");
  say("identity","Protected connection verified · "+me.role);await listIssues()
 }catch(e){say("identity","CLOUD ACCESS FAILED: "+e.message,true)}})();
 })();
 <\/script></html>`;
 return new Response(html,{headers:{
  "content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer",
  "content-security-policy":"default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
 }});
}

function editorialImportPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Can’tva · Editorial import</title><style>body{background:#17181a;color:#eee;font:16px system-ui;max-width:850px;margin:40px auto;padding:20px}h1,a{color:#ffda00}section{border:1px solid #666;padding:20px;border-radius:6px}button{background:#ffda00;color:#111;padding:12px;font-weight:bold;border:0;margin:8px}button:disabled{opacity:.4}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>CAN’TVA · EDITORIAL IMPORT</h1><p>Save and download recovery in Designer, then leave it idle. Select the edited recovery JSON. Only text changes, included page reordering and removal of floated pages are accepted. Removed pages are retained in deleted-page recovery. A stale revision is rejected.</p><section><input type="file" id="file" accept=".json,application/json"><label style="display:block;margin-top:12px"><input type="checkbox" id="justifyEditorial" checked> Justify imported editorial body text (preserve explicit paragraph alignment)</label><button id="preview">VERIFY &amp; PREVIEW</button><button id="apply" disabled>APPLY VERIFIED CHANGES</button><pre id="status" role="status">No file selected.</pre></section><p><a href="/full-designer">Return to Designer</a></p><script>
(()=>{"use strict";
const $=id=>document.getElementById(id),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),need=(ok,msg)=>{if(!ok)throw Error(msg)},say=x=>$("status").textContent=x;
let plan=null,busy=false;
async function api(url,opts){const r=await fetch(url,{credentials:"same-origin",cache:"no-store",...opts});const j=await r.json();need(r.ok&&j.ok,j.error||"HTTP "+r.status);return j}
async function hash(doc){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(doc)))),x=>x.toString(16).padStart(2,"0")).join("")}
function planEditorial(current,pack,justify=true){
 need(pack.type==="TIVVY_V3_CONFLICT_RECOVERY"&&pack.cloud_issue===current.issue.id&&pack.expected_version===current.version,"Wrong issue or stale revision. Export a fresh recovery.");
 need(current.document.migrationState==="CLOUD_EDIT_TRIAL","Not an editable working copy");
 const doc=structuredClone(current.document),before=doc.pages,after=pack.document?.pages;
 need(Array.isArray(after)&&after.length>0&&after.length<=before.length,"Invalid page list");
 const byId=new Map(before.map(p=>[p.id,p]));need(byId.size===before.length&&new Set(after.map(p=>p.id)).size===after.length,"Duplicate page IDs");
 const lines=[],out=[],remaining=new Set(after.map(p=>p.id));
 for(const p of after){const old=byId.get(p.id);need(old,"New pages not authorised");const {layers:ol,...om}=old,{layers:nl,...nm}=p;need(eq(om,nm)&&Array.isArray(nl)&&ol.length===nl.length,"Page properties changed: "+old.name);
  const next=structuredClone(old);
  for(let i=0;i<ol.length;i++){const a=ol[i],b=nl[i];if(eq(a,b))continue;need(a.type==="text"&&b.type==="text"&&a.id===b.id&&!a.hidden,"Non-editorial layer change: "+old.name);
   const {text:at,richHtml:ah,...ar}=a,{text:bt,richHtml:bh,...br}=b;need(eq(ar,br)&&typeof bt==="string"&&bt.length<=30000&&(bh==null||typeof bh==="string"&&bh.length<=120000),"Unexpected layer property change: "+a.name);
   if(typeof bh==="string"){const parsed=new DOMParser().parseFromString(bh,"text/html");for(const el of parsed.body.querySelectorAll("*")){need(["P","DIV","BR","B","STRONG","U","S","STRIKE","EM","I","SPAN","FONT"].includes(el.tagName),"Unsupported rich text tag");for(const attr of el.attributes)need(attr.name==="style"||(el.tagName==="FONT"&&attr.name==="size"),"Unsupported rich text attribute")}}
   next.layers[i].text=bt;if(Object.hasOwn(b,"richHtml"))next.layers[i].richHtml=bh;else delete next.layers[i].richHtml;if(justify&&/article|report|preview|history|profile|body/i.test(a.name||"")&&!/heading|title|byline|caption|credit|table|score|statistic/i.test(a.name||"")&&bt.length>=180&&(!a.align||a.align==="left"||a.align==="justify")){const parsed=new DOMParser().parseFromString(typeof bh==="string"?bh:"","text/html");if(!parsed.body.querySelector("[style*='text-align']")&&!parsed.body.querySelector("[style*='textAlign']")){if(!bh){for(const paragraph of bt.split("\\n\\n")){const p=parsed.createElement("p");p.textContent=paragraph;parsed.body.append(p)}}next.layers[i].align="justify";next.layers[i].richHtml=parsed.body.innerHTML;lines.push("JUSTIFY · "+a.name)}}lines.push("TEXT · "+old.name+" / "+a.name+" ("+(at||"").length+" → "+bt.length+" characters)");}
  out.push(next);
 }
 const removed=before.filter(p=>!remaining.has(p.id));need(removed.every(p=>p.include===false),"Cannot remove included pages");
 const included=before.filter(p=>p.include!==false),newIncluded=out.filter(p=>p.include!==false);need(included.length===newIncluded.length&&included.length>0,"Included page count changed");
 for(let i=0;i<included.length;i++)if(included[i].id!==newIncluded[i].id)lines.push("POSITION "+(i+1)+" · "+included[i].name+" → "+newIncluded[i].name);
 const retainedOld=before.filter(p=>remaining.has(p.id)&&p.include===false).map(p=>p.id),retainedNew=out.filter(p=>p.include===false).map(p=>p.id);need(eq(retainedOld,retainedNew),"Floated page order changed");
 if(removed.length){doc.deletedPages=doc.deletedPages||[];for(const p of removed){doc.deletedPages.push({page:structuredClone(p),index:before.indexOf(p),deletedAt:new Date().toISOString()});lines.push("RECOVERABLE REMOVAL · "+p.name)}}
 doc.pages=out;need(lines.length>0,"No changes");need(new TextEncoder().encode(JSON.stringify(doc)).length<2950000,"Document exceeds safe size");return {document:doc,lines};
}
$("file").onchange=()=>{plan=null;$("apply").disabled=true;say("Select Verify & Preview.")};
$("preview").onclick=async()=>{if(busy)return;busy=true;plan=null;$("apply").disabled=true;$("file").disabled=true;try{const f=$("file").files[0];need(f&&f.size<16000000,"Select an edited recovery JSON");const pack=JSON.parse(await f.text());need(/^work_[a-f0-9]{32}$/.test(pack.cloud_issue),"Invalid working copy");const url="/api/issues/"+pack.cloud_issue,current=await api(url),result=planEditorial(current,pack,$("justifyEditorial").checked);plan={url,version:current.version,baseHash:await hash(current.document),...result};say("VERIFIED PREVIEW · v"+plan.version+"\\n"+result.lines.join("\\n")+"\\nNo changes made. Apply only after review.");$("apply").disabled=false}catch(e){say("STOPPED · "+e.message)}finally{busy=false;$("file").disabled=false}};
$("apply").onclick=async()=>{if(busy||!plan)return;busy=true;$("apply").disabled=true;$("preview").disabled=true;$("file").disabled=true;let attempted=false;try{const p=plan,current=await api(p.url);need(current.version===p.version&&await hash(current.document)===p.baseHash,"Cloud changed; prepare a fresh recovery.");const expected=p.version+1,digest=await hash(p.document);attempted=true;try{await api(p.url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expected_version:p.version,document:p.document,summary:"Verified editorial import"})})}catch(e){say("Checking stored revision after uncertain response…")}const read=await api(p.url+"/revision-state?verify_version="+expected);need(read.version===expected&&read.sha256===digest,"Save not verified. Do not retry blindly.");say("CLOUD VERIFIED v"+expected+" · Return to Designer and reopen the working copy. Proof edited pages.");}catch(e){say((attempted?"SAVE NOT VERIFIED · ":"STOPPED · ")+e.message)}finally{plan=null;busy=false;if(!attempted){$("file").disabled=false;$("preview").disabled=false}}};
})();
</script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}

function nativePagePatchPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tivvy · Native page rebuild</title>
 <style>body{background:#17181a;color:#eee;font:16px system-ui,Arial;max-width:840px;margin:40px auto;padding:16px}h1,a{color:#ffda00}section{border:1px solid #555;padding:20px;border-radius:6px;margin:18px 0}button{background:#ffda00;color:#17181a;font-weight:bold;padding:12px;border:0;border-radius:4px;cursor:pointer}button:disabled{opacity:.4}pre{white-space:pre-wrap;overflow-wrap:anywhere;color:#f5d270}input{max-width:100%}</style>
 <h1>TIVVY · NATIVE PAGE REBUILD</h1><p>Install a prepared native page package: adverts and team sheet (25, 41, 55) Your Tivvy (31–35), Last Time Out (22, 24, 26, 27, 28), Southern League (18–19), or Meet the Opposition (42–48 and 50); original numbering. Player statistics packages for current pages 32–36 are also supported.</p>
 <section><p><strong>Before importing:</strong> verify the original Designer is saved, download a recovery JSON, then leave it idle. This tool only replaces the unchanged target page records and inserts an authorised continuation when specified and retains all other current programme content. The original PDF references and artwork stay intact.</p>
 <input id="file" type="file" accept=".json,application/json"><p><button id="apply" disabled>VERIFY AND INSTALL PAGES</button></p><pre id="status" role="status" aria-live="polite">Choose the prepared page package.</pre></section>
 <p><a id="back" href="/full-designer">Return to Designer after verified installation</a></p>
 <script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id),issue="work_d7c03c4817ae42a5b8c09409e831e634",url="/api/issues/"+issue;
 const profiles=[{targets:new Map([[32,"issue-20261114-p30"]]),assets:0,sourceVersion:1085,playerStats:true,summary:"Add player league stats to page 32"},{targets:new Map([[33,"issue-20261114-p31"],[34,"issue-20261114-p32"],[35,"issue-20261114-p33"],[36,"issue-20261114-p34"]]),assets:0,sourceVersion:1085,playerStats:true,summary:"Add player league stats to pages 33–36"},{targets:new Map([[43,"issue-20261114-p43"],[44,"issue-20261114-p44"],[45,"issue-20261114-p45"],[46,"issue-20261114-p46"],[47,"issue-20261114-p47"]]),assets:0,sourceVersion:359,condense:true,summary:"Condense Supermarine profiles into four pages; float fifth"},{targets:new Map([[21,"issue-20261114-p21"],[23,"issue-20261114-p23"],[25,"issue-20261114-p25"],[26,"issue-20261114-p26"],[27,"issue-20261114-p27"]]),assets:0,sourceVersion:316,report:true,summary:"Darren Holmes Supermarine match report on five existing pages"},{targets:new Map([[49,"issue-20261114-p49"]]),assets:0,sourceVersion:308,preview:true,summary:"Darren Holmes Supermarine preview and continuation"},{targets:new Map([[39,"issue-20261114-p39"],[41,"issue-20261114-p41"],[42,"issue-20261114-p42"]]),assets:0,sourceVersion:244,history:true,summary:"Supermarine introduction and two history pages"},{targets:new Map([[43,"issue-20261114-p43"],[44,"issue-20261114-p44"],[45,"issue-20261114-p45"],[46,"issue-20261114-p46"],[47,"issue-20261114-p47"]]),assets:0,sourceVersion:233,summary:"Supermarine player profiles · five existing native pages"},{targets:new Map([[25,"issue-20261114-p24"],[41,"issue-20261114-p40"],[55,"issue-20261114-p54"]]),assets:7,summary:"Install native advert/photo layouts and team sheet · pages 25, 41, 55"},{targets:new Map([[31,"issue-20261114-p30"],[32,"issue-20261114-p31"],[33,"issue-20261114-p32"],[34,"issue-20261114-p33"],[35,"issue-20261114-p34"]]),assets:20,summary:"Install native Your Tivvy player and sponsor pages · 31–35"},{targets:new Map([[22,"issue-20261114-p21"],[24,"issue-20261114-p23"],[26,"issue-20261114-p25"],[27,"issue-20261114-p26"],[28,"issue-20261114-p27"]]),assets:4,summary:"Install native Last Time Out report templates · original pages 22, 24, 26, 27, 28"},{targets:new Map([[18,"issue-20261114-p17"],[19,"issue-20261114-p18"]]),assets:3,summary:"Install native Southern League editorial pages · original pages 18 and 19"},{targets:new Map([[42,"issue-20261114-p41"],[43,"issue-20261114-p42"],[44,"issue-20261114-p43"],[45,"issue-20261114-p44"],[46,"issue-20261114-p45"],[47,"issue-20261114-p46"],[48,"issue-20261114-p47"],[50,"issue-20261114-p49"]]),assets:4,summary:"Install native opposition history, profiles and preview · original pages 42–48 and 50"}];
 let pack=null,profile=null,busy=false,verified=false,uploaded=new Map();
 function say(t){$("status").textContent=t}
 function need(ok,msg){if(!ok)throw Error(msg)}
 async function api(path,opts){const r=await fetch(path,{credentials:"same-origin",cache:"no-store",...opts});let j;try{j=await r.json()}catch{throw Error("HTTP "+r.status)}if(!r.ok||!j.ok)throw Error(j.error||"HTTP "+r.status);return j}
 async function sha(bytes){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("")}
 function decode(a){return Uint8Array.from(atob(a.base64),c=>c.charCodeAt(0))}
 async function checkPackage(p){
  need(p.schema==="tivvy.native-page-patch.v1"&&p.issueId===issue&&[43,233,244,308,316,359,1085].includes(p.sourceVersion),"Wrong package or issue");
  need(Array.isArray(p.pages)&&new Set(p.pages.map(x=>x.exportPage)).size===p.pages.length,"Expected distinct target pages");
  const match=profiles.find(x=>p.sourceVersion===(x.sourceVersion||43)&&x.targets.size===p.pages.length&&p.pages.every(y=>x.targets.has(y.exportPage)));need(match,"Package page set not authorised");
  need(p.sourceVersion===(match.sourceVersion||43),"Wrong source revision for this page set");const targets=match.targets;
  need(p.assets&&Object.keys(p.assets).length===match.assets,"Unexpected artwork asset count");
  for(const a of Object.values(p.assets)){
   need(["image/png","image/jpeg","image/webp"].includes(a.mime)&&typeof a.name==="string"&&a.size>0&&a.size<10000000,"Invalid asset metadata");
   const bytes=decode(a);need(bytes.length===a.size&&await sha(bytes)===a.sha256,"Asset checksum mismatch: "+a.name);
  }
  for(const p1 of p.pages){
   const id=targets.get(p1.exportPage);need(id&&p1.before?.id===id&&p1.after?.id===id,"Unexpected page ID");
   if(match.playerStats){const {layers:before,...old}=p1.before,{layers:after,...next}=p1.after;need(JSON.stringify(old)===JSON.stringify(next)&&old.mode==="editable"&&old.include===true&&!old.locked&&!old.signedOff&&old.name.startsWith("Your Tivvy"),"Unexpected player page");need(after.length===before.length+28&&JSON.stringify(after.slice(0,before.length))===JSON.stringify(before),"Existing layers changed");const sponsors=before.filter(l=>l.type==="text"&&l.name.endsWith(" · Sponsor"));need(sponsors.length===4,"Unexpected sponsor count");for(let j=0;j<4;j++){const prefix="autostat-"+p1.exportPage+"-"+(j+1)+"-",name=sponsors[j].name.split(" · ")[0],group=after.slice(before.length+j*7,before.length+(j+1)*7);for(const [i,l] of group.entries()){const key=i===0?"bg":Math.floor((i-1)/2)+"-"+(i%2===1?"value":"label");need(l.id===prefix+key&&l.name.startsWith(name+" · ")&&l.type===(i===0?"shape":"text")&&!l.src&&!l.richHtml&&!l.hidden&&!l.locked&&l.scale===100&&l.rotate===0&&[l.x,l.y,l.w,l.h,l.z,l.font].every(Number.isFinite)&&l.x>=0&&l.y>=139&&l.w>0&&l.h>0&&l.x+l.w<=595&&l.y+l.h<=755,"Invalid statistics layer");need(i===0?l.fill==="#111111"&&l.text==="":i%2===1?/^[0-9]{1,2}$/.test(l.text):l.text===["APPS","STARTS",name==="Louis Smith"?"C/S":"GOALS"][Math.floor((i-1)/2)],"Invalid statistics content")}}}else if(match.condense){need(p1.before.mode==="editable"&&p1.before.name.startsWith("Opposition Player Profiles")&&p1.before.include===true,"Unexpected original profile");const b=p1.before.layers.filter(l=>l.type!=="text"),a=p1.after.layers.filter(l=>l.type!=="text");need(JSON.stringify(a)===JSON.stringify(b),"Profile artwork changed");if(p1.exportPage===47)need(JSON.stringify(p1.after.layers)===JSON.stringify(p1.before.layers),"Floated page must remain intact")}else if(match.report){need(p1.before.mode==="editable"&&p1.before.name.startsWith("Last Time Out"),"Unexpected report original");need(p1.before.layers.length===p1.after.layers.length,"Report layer count changed");for(const l of p1.before.layers){const a=p1.after.layers.find(x=>x.id===l.id);need(a&&a.type===l.type,"Report layer missing");if(l.type==="image"){const expected=structuredClone(l);if(l.id==="lto-22-crest"){need(a.src?.v3CloudAsset==="315105fd-5ea1-41c2-a9e0-7c44947bdf5d"&&a.name==="Opposition crest · Swindon Supermarine","Unexpected report crest");expected.src=a.src;expected.name=a.name}else if(l.id.endsWith("-photo"))expected.hidden=true;need(JSON.stringify(a)===JSON.stringify(expected),"Unexpected report artwork change")}}}else if(match.preview){need(p1.before.mode==="editable"&&p1.before.name==="Opposition Preview","Unexpected preview original");const old=p1.before.layers;need(p1.after.layers.length===old.length,"Preview layer count changed");for(const l of old){const a=p1.after.layers.find(x=>x.id===l.id);need(a&&a.type===l.type,"Preview layer missing");if(l.type==="image"){const expected=structuredClone(l);if(l.id==="opp-50-watermark"){need(a.src?.v3CloudAsset==="315105fd-5ea1-41c2-a9e0-7c44947bdf5d","Wrong preview crest");expected.src=a.src}else if(l.id==="opp-50-ground")expected.hidden=true;need(JSON.stringify(a)===JSON.stringify(expected),"Unexpected preview artwork change")}}}else if(match.history){need(p1.before.mode===(p1.exportPage===39?"hybrid":"editable")&&p1.before.name.startsWith("Meet the Opposition"),"Unexpected original history page");for(const l of p1.before.layers.filter(x=>x.type==="image"&&/paint|yellow smudge/i.test(x.name))){need(JSON.stringify(p1.after.layers.find(x=>x.id===l.id))===JSON.stringify(l),"Branding artwork changed")}for(const l of p1.after.layers.filter(x=>x.type==="image"&&!x.hidden)){const old=p1.before.layers.find(x=>x.id===l.id);need(JSON.stringify(l.src)===JSON.stringify(old?.src)||l.src?.v3CloudAsset==="315105fd-5ea1-41c2-a9e0-7c44947bdf5d","Unexpected artwork reference")}}else if(match.sourceVersion===233){need(p1.before.mode==="editable"&&p1.before.name.startsWith("Opposition Player Profiles"),"Unexpected original profile page");const allowedArt=p1.before.layers.filter(l=>l.type==="image"&&l.name!=="Opposition match photograph");for(const l of allowedArt){const a=p1.after.layers.find(x=>x.id===l.id);need(a&&a.type==="image","Existing artwork layer missing");if(l.name!=="Opposition crest · faded background")need(JSON.stringify(a)===JSON.stringify(l),"Branding artwork changed");else need(a.src?.v3CloudAsset==="315105fd-5ea1-41c2-a9e0-7c44947bdf5d","Unexpected crest")}}else need(p1.before.layers?.length===1&&p1.before.layers[0].id==="map"&&p1.before.layers[0].locked===true,"Unexpected original layer content");
   need(p1.after.name===p1.before.name&&p1.after.include===(match.condense&&p1.exportPage===47?false:p1.before.include)&&p1.after.source===p1.before.source&&p1.after.masterSource===p1.before.masterSource&&p1.after.mode===(match.history&&p1.exportPage===39?"hybrid":"editable"),"Unexpected page properties");
   need(Array.isArray(p1.after.layers)&&p1.after.layers.length<=60&&new Set(p1.after.layers.map(l=>l.id)).size===p1.after.layers.length,"Invalid layers");
   for(const l of p1.after.layers){if(l.src?.packageAsset)need(Object.hasOwn(p.assets,l.src.packageAsset),"Unknown packaged asset")}
  }
  if(match.preview){const c=p.continuation,a=p.pages[0].after;need(c?.id==="v3-supermarine-preview-cont-20261205"&&c.name==="Opposition Preview – continued"&&c.source===null&&c.masterSource===49&&c.include===true&&c.mode==="editable"&&c.preferReference===false,"Invalid continuation");need(c.layers.length===a.layers.length,"Continuation layers differ");const expected=structuredClone(a);Object.assign(expected,{id:c.id,name:c.name,source:null});for(const l of expected.layers){if(["opp-50-preview","opp-50-heading-1"].includes(l.id)){const n=c.layers.find(x=>x.id===l.id);need(n&&typeof n.text==="string"&&n.text.length>0&&typeof n.richHtml==="string","Missing continuation text");l.text=n.text;l.richHtml=n.richHtml}}need(JSON.stringify(c)===JSON.stringify(expected),"Unexpected continuation changes")}else need(!p.continuation,"Continuation not authorised");
  return match;
 }
 function checkTargets(current){
  need(current.issue.id===issue&&current.document.migrationState==="CLOUD_EDIT_TRIAL","Not the intended cloud working copy");
  if(profile.playerStats)need(current.version>=1085,"Cloud revision older than statistics baseline");
  if(profile.preview)need(!current.document.pages.some(x=>x.id===pack.continuation.id),"Continuation already exists; no changes made");
  for(const p of pack.pages){const page=current.document.pages.find(x=>x.id===p.before.id);need(page&&JSON.stringify(page)===JSON.stringify(p.before),"Page "+p.exportPage+" has changed since the supplied recovery. No changes made to programme; review before importing.")}
 }
 $("file").onchange=async()=>{if(busy)return;pack=null;profile=null;uploaded.clear();$("apply").disabled=true;
  try{const f=$("file").files[0];need(f&&f.size<16000000,"Select the supplied JSON package");const p=JSON.parse(await f.text());profile=await checkPackage(p);pack=p;verified=false;say("Package verified: "+p.pages.length+" native pages, "+profile.assets+" checked artwork files. Ready to install.");$("apply").disabled=false}catch(e){say("Package rejected: "+e.message)}
 };
 $("apply").onclick=async()=>{
  if(!pack||busy||verified)return;busy=true;$("apply").disabled=true;$("file").disabled=true;let attempted=false,expected=null,hash=null;
  try{
   say("Checking latest cloud document and original target page records...");
   const current=await api(url);checkTargets(current);
   for(const [key,a] of Object.entries(pack.assets)){
    if(uploaded.has(key))continue;
    say("Registering and checking original artwork: "+a.name);
    const raw=decode(a),blob=new Blob([raw],{type:a.mime});
    const u=await api("/api/library/assets",{method:"POST",headers:{"content-type":a.mime,"x-file-name":a.name,"x-original-sha256":a.sha256},body:blob});
    need(u.byte_size===a.size&&/^[0-9a-f-]{36}$/.test(u.id),"Artwork registration not confirmed");
    const response=await fetch("/api/library/assets/"+u.id+"/original",{credentials:"same-origin",cache:"no-store"});
    need(response.ok,"Artwork read-back HTTP "+response.status);
    const returned=new Uint8Array(await response.arrayBuffer());need(returned.length===a.size&&await sha(returned)===a.sha256,"Artwork read-back mismatch");
    uploaded.set(key,{v3LibraryAsset:u.id,mime_type:a.mime,sha256:a.sha256,size:a.size});
   }
   const latest=await api(url+"/revision-state");need(latest.version===current.version,"Cloud changed during asset verification. No pages overwritten; recheck before retrying.");
   const document=structuredClone(current.document);
   for(const p of pack.pages){const replacement=structuredClone(p.after);for(const l of replacement.layers){if(l.src?.packageAsset)l.src=structuredClone(uploaded.get(l.src.packageAsset))}document.pages[document.pages.findIndex(x=>x.id===p.before.id)]=replacement}
   if(profile.preview){const i=document.pages.findIndex(x=>x.id===pack.pages[0].before.id);need(i>=0,"Preview anchor missing");document.pages.splice(i+1,0,structuredClone(pack.continuation))}
   const serialized=JSON.stringify(document);need(new TextEncoder().encode(serialized).length<2950000,"Document exceeds safe size");
   expected=current.version+1;hash=await sha(new TextEncoder().encode(serialized));
   say("Saving selected pages as one protected revision. Other pages are unchanged.");attempted=true;
   try{const result=await api(url,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({expected_version:current.version,document,summary:profile.summary})});need(result.version===expected,"Unexpected revision")}
   catch(e){say("Save response uncertain. Checking the exact stored snapshot before making any further change...")}
   const read=await api(url+"/revision-state?verify_version="+expected);
   need(read.version===expected&&read.sha256===hash,"Saved revision could not be confirmed. Do not repeat the import blindly.");
   verified=true;say("VERIFIED · CLOUD v"+read.version+" · Pages "+pack.pages.map(p=>p.exportPage).join(", ")+(profile.preview?" plus one continuation":"")+" installed. Return to Designer and reopen the working copy. Proof the pages before publication.");
   $("back").href="/full-designer?issue="+issue;
  }catch(e){say((attempted?"SAVE NOT VERIFIED: ":"IMPORT STOPPED: ")+e.message+(attempted?" Keep both recovery and package; inspect current cloud revision before retrying.":" Previously registered artwork remains in the library; no programme pages were changed."))}
  finally{busy=false;$("file").disabled=attempted||verified;$("apply").disabled=attempted||verified||!pack}
 };
 })();
 <\/script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}

function programmeExportPortal(){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tivvy · Download programme</title>
 <style>*{box-sizing:border-box}body{background:#18191b;color:#eee;font:15px system-ui,Arial;max-width:780px;margin:35px auto;padding:18px}h1,h2,a{color:#ffda00}section{padding:20px;background:#222428;border:1px solid #555;border-radius:6px;margin:18px 0}label{display:block;margin:10px 0}select,input,button{font:inherit;color:#eee;background:#303238;border:1px solid #777;border-radius:4px;padding:10px}input[type=text]{width:100%}button{cursor:pointer}button.gold{background:#ffda00;color:#111;font-weight:700;border-color:#ffda00}button:disabled{opacity:.45;cursor:default}.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.row label{margin:0}#status{white-space:pre-wrap;line-height:1.5;color:#ffd27d}#selection{color:#ddd;line-height:1.5}#preview{max-height:240px;overflow:auto;font-size:12px;line-height:1.5}.offscreen{position:fixed;left:-20000px;top:0;width:1200px;height:1300px;border:0;pointer-events:none}progress{width:100%}[hidden]{display:none!important}</style>
 <h1>TIVVY · DOWNLOAD PROGRAMME</h1><p id="revision">Loading verified cloud revision…</p>
 <section><label>Export purpose <select id="purpose"><option value="proof">Proof — editorial checks advisory</option><option value="final">Final programme — blocking findings must be resolved</option></select></label><label>File type <select id="format"><option value="pdf">PDF — native text / print</option><option value="png">PNG — individual images / ZIP</option></select></label>
 <label id="qualityRow" hidden>PNG resolution <select id="quality"><option value="150">Digital · 150 dpi</option><option value="300" selected>High resolution · 300 dpi</option></select></label>
 <h2>Select pages</h2><div class="row"><label><input name="scope" type="radio" value="all" checked> All included</label><label><input name="scope" type="radio" value="current" id="currentRadio"> Current page</label><label><input name="scope" type="radio" value="custom"> Custom</label></div>
 <label id="rangeRow" hidden>Page numbers or ranges, e.g. 1, 3, 5-8<input id="range" type="text" placeholder="1-5, 10, 12-14" maxlength="500"></label><p id="selection"></p><details><summary>Selected pages</summary><div id="preview"></div></details>
 <p style="font-size:12px;color:#bbb">Floated pages are excluded. All numbers refer to the included PDF sequence. Export uses the saved revision; no artwork, edits or live scores are changed.</p>
 <div class="row"><button id="prepare" class="gold" disabled>PREPARE EXPORT</button><button id="cancel" disabled>CANCEL</button><button id="print" class="gold" hidden>SAVE AS PDF</button><button id="download" class="gold" hidden>DOWNLOAD PNG</button></div><progress id="progress" hidden></progress><p id="status" role="status"></p></section>
 <p id="note">PDF uses your browser’s Save as PDF dialog, A4 portrait, no margins and background graphics. PNG uses the native rendered layout; multiple pages are packaged as a ZIP. Proof the export before publication.</p><p><a href="/full-designer">Return to Designer</a></p>
 <iframe id="renderer" class="offscreen" title="Read-only native page renderer"></iframe><iframe id="printFrame" class="offscreen" title="Prepared PDF pages"></iframe>
 <script>
 (()=>{"use strict";
 const $=id=>document.getElementById(id),params=new URLSearchParams(location.search),issue=params.get("issue")||"",version=Number(params.get("version")),current=params.get("page")||"";
 let doc=null,included=[],busy=false,cancelled=false,prepared=null,activeURL="",fontPromise=null,renderReady=false;
 const imageData=new Map(),MAX_BYTES=500000000;let cachedBytes=0;
 function say(x){$("status").textContent=x}
 function need(ok,msg){if(!ok)throw Error(msg)}
 async function api(path){const r=await fetch(path,{credentials:"same-origin",cache:"no-store"});let j;try{j=await r.json()}catch{throw Error("HTTP "+r.status)}if(!r.ok||!j.ok)throw Error(j.error||"HTTP "+r.status);return j}
 function scope(){return document.querySelector('input[name="scope"]:checked').value}
 function selected(){
  if(scope()==="all")return included.slice();
  if(scope()==="current"){const p=included.find(x=>x.page.id===current);need(p,"The current page is floated or not included");return [p]}
  const raw=$("range").value.trim();need(raw,"Enter a page number or range");
  const set=new Set();for(const part of raw.split(",")){const m=part.trim().match(/^(\\d+)(?:\\s*[-–]\\s*(\\d+))?$/);need(m,"Invalid page selection: "+part);const first=Number(m[1]),last=Number(m[2]||m[1]);need(Number.isSafeInteger(first)&&Number.isSafeInteger(last)&&first>=1&&last>=first&&last<=included.length,"Use page numbers 1–"+included.length);for(let i=first;i<=last;i++)set.add(i)}
  need(set.size,"No pages selected");return included.filter(x=>set.has(x.number))
 }
 function dispose(){prepared=null;$("print").hidden=true;$("download").hidden=true;try{$("printFrame").contentDocument?.getElementById("printPages")?.replaceChildren()}catch{};if(activeURL){URL.revokeObjectURL(activeURL);activeURL=""}}
 function update(){if(busy)return;dispose();$("rangeRow").hidden=scope()!=="custom";$("qualityRow").hidden=$("format").value!=="png";$("preview").replaceChildren();
  try{const list=selected();$("selection").textContent=list.length+" page(s) selected · "+(doc.pages.length-included.length)+" floated records excluded";for(const p of list){const line=document.createElement("div");line.textContent=p.number+". "+p.page.name;$("preview").append(line)}$("prepare").disabled=!doc||!list.length;say("")}catch(e){$("selection").textContent=e.message;$("prepare").disabled=true}
 }
 function sourceURL(ref){if(typeof ref==="string")return ref;if(ref?.v3LibraryAsset)return "/api/library/assets/"+encodeURIComponent(ref.v3LibraryAsset)+"/original";if(ref?.v3CloudAsset)return "/api/issues/"+encodeURIComponent(doc.assetSourceIssueId||doc.derivedFromArchive||issue)+"/assets/"+encodeURIComponent(ref.v3CloudAsset);throw Error("Unknown artwork reference")}
 function exportLayers(p){const visible=(p.layers||[]).filter(l=>!l.hidden);need(visible.length&&visible.some(l=>l.id!=="map"),"No visible content beyond the default background; review this page in Designer");return structuredClone(visible).map(l=>{if(l.type==="image")l.src=sourceURL(l.src);return l})}
 function timed(p,ms,msg){let timer;return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(msg)),ms)})]).finally(()=>clearTimeout(timer))}
 async function loadRenderer(p){if(renderReady)return;const frame=$("renderer");await timed(new Promise((resolve,reject)=>{frame.onload=resolve;frame.onerror=()=>reject(Error("Renderer unavailable"));frame.src="/full-editor-frame?cloudTrial=1&exportOnly=1&cloudIssue="+encodeURIComponent(issue)+"&page="+encodeURIComponent(p.id)}),45000,"Renderer load timed out");need(typeof frame.contentWindow.tivvyRenderExportPage==="function","Native read-only renderer not available; check latest deployment");renderReady=true}
 async function waitImages(root){const images=[...root.querySelectorAll("img")].filter(x=>x.getClientRects().length&&getComputedStyleFor(x).visibility!=="hidden");await timed(Promise.all(images.map(async im=>{try{await im.decode()}catch{throw Error("Artwork failed to load: "+(im.alt||im.getAttribute("src")||"image").slice(0,100))}need(im.naturalWidth>0,"Blank image: "+im.alt)})),60000,"Artwork decoding timed out")}
 function getComputedStyleFor(node){return node.ownerDocument.defaultView.getComputedStyle(node)}
 function blobData(blob){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob)})}
 async function imageURL(src){
  if(src.startsWith("data:"))return src;
  if(imageData.has(src))return imageData.get(src).data;
  const url=new URL(src,location.href);need(url.origin===location.origin||url.href.startsWith("https://raw.githubusercontent.com/nickabull/Tiverton-Town-Get-Player-Info/main/assets/locked-crests/")||url.protocol==="blob:","Unexpected image source");
  const res=await timed(fetch(url.href,{credentials:url.origin===location.origin?"same-origin":"omit"}),45000,"Artwork request timed out");need(res.ok,"Cannot embed artwork: HTTP "+res.status);const blob=await res.blob();need(blob.type.startsWith("image/"),"Artwork response is not an image");const data=await blobData(blob);
  if(blob.size<=16000000){while(cachedBytes+blob.size>64000000&&imageData.size){const key=imageData.keys().next().value;cachedBytes-=imageData.get(key).size;imageData.delete(key)}imageData.set(src,{data,size:blob.size});cachedBytes+=blob.size}
  return data
 }
 async function fontCSS(){
  if(!fontPromise)fontPromise=(async()=>{const url="https://fonts.googleapis.com/css2?family=Antonio:wght@400;500;600;700&display=swap";const res=await timed(fetch(url),20000,"Antonio stylesheet timed out");need(res.ok,"Antonio font stylesheet unavailable");let css=await res.text();const links=[...new Set([...css.matchAll(/url\\((['"]?)(https:\\/\\/fonts\\.gstatic\\.com\\/[^)'"]+)\\1\\)/g)].map(m=>m[2]))];need(links.length,"Antonio font file URLs missing");for(const link of links){const r=await timed(fetch(link),20000,"Antonio font download timed out");need(r.ok,"Antonio font download failed");const blob=await r.blob();const data=await blobData(blob);css=css.split(link).join(data)}return css})();
  return fontPromise
 }
 async function clonePage(p,embedImages){
  await loadRenderer(p.page);const win=$("renderer").contentWindow,root=win.tivvyRenderExportPage(p.page.id,exportLayers(p.page));
  await timed(win.document.fonts.ready,25000,"Native fonts timed out");
  need([...win.document.fonts].some(f=>f.family.replace(/['"]/g,"")==="Antonio"&&f.status==="loaded"),"Antonio font not loaded; refusing fallback typography");
  await waitImages(root);
  const clone=root.cloneNode(true);clone.removeAttribute("id");clone.style.transform="none";clone.style.position="absolute";clone.style.left="0";clone.style.top="0";
  for(const n of clone.querySelectorAll("[hidden],.v3-original-trace,.snap-guide,.v3-resize-overlay,.v2-resize,.mx-handle"))n.remove();
  for(const n of clone.querySelectorAll(".active"))n.classList.remove("active");
  for(const n of clone.querySelectorAll("[contenteditable]"))n.removeAttribute("contenteditable");
  const originalInputs=[...root.querySelectorAll('input[type="color"]')];const cloneInputs=[...clone.querySelectorAll('input[type="color"]')];
  for(let i=0;i<cloneInputs.length;i++){const el=cloneInputs[i],sw=clone.ownerDocument.createElement("span");sw.className=el.className;sw.style.cssText=el.style.cssText;sw.style.backgroundColor=el.value||originalInputs[i]?.value||"#fff";sw.style.display="inline-block";el.replaceWith(sw)}
  const imgs=[...clone.querySelectorAll("img")];for(const im of imgs){if(im.style.display==="none"){im.remove();continue}const raw=im.getAttribute("src")||"";need(raw,"Artwork source missing");const key=new URL(raw,win.location.href).href;if(embedImages){const cached=imageData.get(key);im.src=cached?cached.data:await imageURL(key)}else im.src=key}
  const styles=[...win.document.querySelectorAll("style")].map(x=>x.textContent).join("\\n");
  return {clone,styles}
 }
 const printCSS="@page{size:A4 portrait;margin:0}html,body{margin:0!important;padding:0!important;background:white!important;color:#111!important;print-color-adjust:exact;-webkit-print-color-adjust:exact}#printPages{margin:0;padding:0}.exportSheet{position:relative;width:210mm;height:297mm;overflow:hidden;break-after:page;page-break-after:always;background:white}.exportSheet:last-child{break-after:auto;page-break-after:auto}#printPages .paper{position:absolute!important;left:0!important;top:0!important;width:595px!important;height:842px!important;transform:scale(1.33391,1.33316)!important;transform-origin:top left!important;box-shadow:none!important}#printPages .artlayer{outline:none!important}#printPages .mx-handle{display:none!important}";
 function preparePrintDoc(css){const d=$("printFrame").contentDocument;d.open();d.write("<!doctype html><html><head><meta charset=utf-8><title>Tivvy programme</title></head><body><main id=printPages></main></body></html>");d.close();const style=d.createElement("style");style.textContent=css+"\\n"+printCSS;d.head.append(style);return d}
 async function renderPNG(clone,css,fonts,dpi){
  const width=Math.round(210/25.4*dpi),height=Math.round(297/25.4*dpi);const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("width",String(width));svg.setAttribute("height",String(height));svg.setAttribute("viewBox","0 0 595 842");
  const foreign=document.createElementNS(svg.namespaceURI,"foreignObject");foreign.setAttribute("width","595");foreign.setAttribute("height","842");const wrap=document.createElementNS("http://www.w3.org/1999/xhtml","div");wrap.setAttribute("style","width:595px;height:842px;position:relative;overflow:hidden;background:white;color:#111");const style=document.createElementNS("http://www.w3.org/1999/xhtml","style");style.textContent=fonts+"\\n"+css+"\\n.paper{transform:none!important;left:0!important;top:0!important;box-shadow:none!important;isolation:isolate!important;z-index:0!important}.artlayer{outline:none!important}.mx-handle{display:none!important}";wrap.append(style,document.importNode(clone,true));foreign.append(wrap);svg.append(foreign);
  const svgData=await blobData(new Blob([new XMLSerializer().serializeToString(svg)],{type:"image/svg+xml;charset=utf-8"}));const im=new Image();im.src=svgData;await timed(im.decode(),45000,"PNG renderer timed out");
  const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(im,0,0,canvas.width,canvas.height);
  const blob=await new Promise((resolve,reject)=>{try{canvas.toBlob(b=>b?resolve(b):reject(Error("PNG encoding failed")),"image/png")}catch(e){reject(e)}});canvas.width=canvas.height=1;return blob
 }
 const crcTable=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let i=0;i<8;i++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0});
 function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0}
 async function zipStore(files){let offset=0,centralSize=0;const chunks=[],central=[];
  for(const f of files){const name=new TextEncoder().encode(f.name),raw=new Uint8Array(await f.blob.arrayBuffer()),crc=crc32(raw);const local=new Uint8Array(30+name.length),l=new DataView(local.buffer);l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,0x800,true);l.setUint32(14,crc,true);l.setUint32(18,raw.length,true);l.setUint32(22,raw.length,true);l.setUint16(26,name.length,true);local.set(name,30);chunks.push(local,f.blob);
   const c=new Uint8Array(46+name.length),v=new DataView(c.buffer);v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x800,true);v.setUint32(16,crc,true);v.setUint32(20,raw.length,true);v.setUint32(24,raw.length,true);v.setUint16(28,name.length,true);v.setUint32(42,offset,true);c.set(name,46);central.push(c);centralSize+=c.length;offset+=local.length+raw.length
  }
  const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);return new Blob([...chunks,...central,end],{type:"application/zip"})
 }
 function toggleBusy(value){busy=value;$("prepare").disabled=value;$("cancel").disabled=!value;for(const el of document.querySelectorAll('input,select'))el.disabled=value;if(!value)$("currentRadio").disabled=!included.some(x=>x.page.id===current)}
 $("prepare").onclick=async()=>{if(busy)return;dispose();let list;try{list=selected()}catch(e){say(e.message);return}const format=$("format").value,dpi=Number($("quality").value);cancelled=false;toggleBusy(true);$("progress").hidden=false;$("progress").max=list.length;$("progress").value=0;
  try{if($("purpose").value==="final"){need(scope()==="all"&&format==="pdf","Final programme requires all included pages as PDF");const review=await api("/api/issues/"+encodeURIComponent(issue)+"/editorial?version="+version);need(review.blocking===0,review.blocking+" blocking editorial findings. Return to Designer to correct or override them.")}say("Loading native renderer and typography…");const fonts=format==="png"?await fontCSS():"";let printDoc=null,printStyle=null,files=[],total=0,printFontReady=null;
   for(let i=0;i<list.length;i++){need(!cancelled,"Export cancelled");const p=list[i];say("Rendering "+(i+1)+" / "+list.length+" · page "+p.number+" · "+p.page.name);try{const result=await clonePage(p,format==="png");need(!cancelled,"Export cancelled");
    if(format==="pdf"){if(!printDoc){printDoc=preparePrintDoc(result.styles);printStyle=result.styles;printFontReady=timed(new Promise((resolve,reject)=>{const link=printDoc.createElement("link");link.rel="stylesheet";link.href="https://fonts.googleapis.com/css2?family=Antonio:wght@400;500;600;700&display=swap";link.onload=resolve;link.onerror=()=>reject(Error("Print typography unavailable"));printDoc.head.append(link)}),25000,"Print stylesheet timed out");printFontReady.catch(()=>{})}else if(result.styles!==printStyle){const style=printDoc.createElement("style");style.textContent=result.styles+"\\n"+printCSS;printDoc.head.append(style);printStyle=result.styles}const sheet=printDoc.createElement("section");sheet.className="exportSheet";sheet.append(printDoc.importNode(result.clone,true));printDoc.getElementById("printPages").append(sheet)}
    else{const blob=await renderPNG(result.clone,result.styles,fonts,dpi);total+=blob.size;need(total<=MAX_BYTES,"PNG batch exceeds 500 MB; choose a smaller range");files.push({name:"Tivvy-v"+version+"-page-"+String(p.number).padStart(2,"0")+".png",blob})}
   }catch(e){throw Error("Page "+p.number+" ("+p.page.name+"): "+e.message)}$("progress").value=i+1}
   need(!cancelled,"Export cancelled");
   if(format==="pdf"){await printFontReady;await timed(printDoc.fonts.ready,30000,"Print fonts timed out");if(printDoc.querySelector(".textbox"))need([...printDoc.fonts].some(f=>f.family.replace(/[\'"]/g,"")==="Antonio"&&f.status==="loaded"),"Antonio print font not loaded");await waitImages(printDoc.getElementById("printPages"));need(printDoc.querySelectorAll(".exportSheet").length===list.length,"Print page count mismatch");prepared={format,count:list.length};$("print").hidden=false;say("Ready: "+list.length+" A4 pages from verified v"+version+". Click SAVE AS PDF, choose Save as PDF and enable background graphics.")}
   else{const blob=files.length===1?files[0].blob:await zipStore(files);prepared={format,blob,name:files.length===1?files[0].name:"Tivvy-v"+version+"-PNG-"+files.length+"-pages.zip"};$("download").textContent=files.length===1?"DOWNLOAD PNG":"DOWNLOAD PNG ZIP";$("download").hidden=false;say("Ready: "+files.length+" PNG image(s) from verified v"+version+".")}
  }catch(e){dispose();say("EXPORT STOPPED · "+e.message+". No programme changes made.");$("printFrame").contentDocument?.getElementById("printPages")?.replaceChildren()}
  finally{toggleBusy(false);$("progress").hidden=true;imageData.clear();cachedBytes=0}
 };
 $("cancel").onclick=()=>{cancelled=true;say("Cancelling after current operation…")};
 $("print").onclick=async()=>{if(prepared?.format!=="pdf")return;try{if($("purpose").value==="final"){const review=await api("/api/issues/"+encodeURIComponent(issue)+"/editorial?version="+version);need(review.blocking===0,"Blocking findings remain; reopen Designer")} $("printFrame").contentWindow.print()}catch(e){say("FINAL EXPORT BLOCKED · "+e.message)}};
 $("download").onclick=()=>{if(prepared?.format!=="png")return;if(activeURL)URL.revokeObjectURL(activeURL);activeURL=URL.createObjectURL(prepared.blob);const a=document.createElement("a");a.href=activeURL;a.download=prepared.name;a.click()};
 for(const el of document.querySelectorAll("input,select"))el.addEventListener(el.id==="range"?"input":"change",update);
 (async()=>{try{need(/^work_[a-f0-9]{32}$/.test(issue)&&Number.isSafeInteger(version)&&version>0,"Open export from a verified working copy in Designer");const r=await api("/api/issues/"+encodeURIComponent(issue)+"/revisions/"+version);need(r.revision?.version===version&&r.document?.migrationState==="CLOUD_EDIT_TRIAL"&&Array.isArray(r.document.pages),"Invalid saved revision");doc=r.document;included=doc.pages.filter(p=>p.include!==false).map((page,i)=>({page,number:i+1}));need(included.length,"No included pages");$("revision").textContent="Verified cloud revision v"+version+" · "+included.length+" included pages";$("currentRadio").disabled=!included.some(x=>x.page.id===current);update()}catch(e){say("Cannot open export: "+e.message)}})();
 })();
 </script></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; img-src 'self' data: blob: https://raw.githubusercontent.com/nickabull/Tiverton-Town-Get-Player-Info/main/assets/locked-crests/; connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com https://raw.githubusercontent.com/nickabull/Tiverton-Town-Get-Player-Info/main/assets/locked-crests/; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}

export default {
 async fetch(request,env){
  const url=new URL(request.url),path=url.pathname,method=request.method;
  if(path==="/api/health")return json({ok:true,service:"tivvy-v3-storage",status:"deployment required"});
  if(!env.DB||!env.ASSETS)return failure("Database/object bindings not configured",503);
  const email=await verifiedAccessIdentity(request,env);
  if(!email)return failure("Cloudflare Access login required",401);
  const membership=await member(env,email);
  if(!membership)return failure("Not authorised for Tivvy Programme Studio",403);
  const isRead=["GET","HEAD"].includes(method);
  if(!isRead){
   const origin=request.headers.get("origin");
   if(!origin||origin!==url.origin)return failure("Request origin is not allowed",403);
  }
  const role=membership.role,actor=email;
  try{
   if(path==="/cloud-vault"&&method==="GET")return storagePortal();
    if(path==="/cloud-import"&&method==="GET"&&allowed(role,"edit"))return cloudImportPortal();
    if(path==="/cloud-workspace"&&method==="GET"&&allowed(role,"read"))return cloudWorkspacePortal();
    if(path==="/full-designer"&&method==="GET"&&allowed(role,"edit"))return fullDesignerTrialPortal();
    if(path==="/programme-export"&&method==="GET"&&allowed(role,"edit"))return programmeExportPortal();
    if(path==="/editorial-import"&&method==="GET"&&allowed(role,"edit"))return editorialImportPortal();
    if(path==="/native-page-rebuild"&&method==="GET"&&allowed(role,"edit"))return nativePagePatchPortal();
    if(path==="/reference-migration"&&method==="GET"&&allowed(role,"edit"))return referenceMigrationPortal();
    if(path==="/full-editor-frame"&&method==="GET"&&allowed(role,"edit"))return originalFullEditorFrame(url,env);
    if(path==="/artwork-library"&&method==="GET"&&allowed(role,"read"))return assetLibraryPortal();
    if(path==="/activity-log"&&method==="GET"&&allowed(role,"read"))return activityLogPortal();
    if(path==="/source-hub"&&method==="GET"&&allowed(role,"read"))return sourcesHubPortal();
    if(path==="/api/library/assets"&&method==="GET"&&allowed(role,"read"))return listLibrary(env,url);
   if(path==="/api/library/assets"&&method==="POST"&&allowed(role,"edit"))return uploadLibraryAsset(env,actor,request);
   if(path==="/api/library/activity"&&method==="GET"&&allowed(role,"read"))return libraryAudit(env,url);
   if(path==="/api/activity"&&method==="GET"&&allowed(role,"read"))return globalActivity(env,url);
   if(path==="/api/activity/notes"&&method==="POST"&&allowed(role,"edit"))return appendAuditNote(env,actor,request);
   if(path==="/api/sources/viv"&&method==="GET"&&allowed(role,"read"))return vivFlickrDiscovery(url);
   const vivOriginal=path.match(/^\/api\/sources\/viv\/original\/(\d{6,24})$/);
   if(vivOriginal&&method==="GET"&&allowed(role,"edit"))return vivFlickrOriginal(vivOriginal[1]);
   if(path==="/api/sources/live"&&method==="GET"&&allowed(role,"read"))return existingLiveSources(url);
   if(path==="/api/sources/programme-fixture"&&method==="GET"&&allowed(role,"read"))return officialProgrammeFixture(url);
   if(path==="/api/sources/next-programme-fixture"&&method==="GET"&&allowed(role,"read"))return programmeFixtureSuggestion();
   const lib=path.match(/^\/api\/library\/assets\/([0-9a-f-]{36})(?:\/(original))?$/);
   if(lib){
    if(method==="GET"&&lib[2]==="original"&&allowed(role,"read"))return libraryOriginal(env,lib[1],isEditorImageRequest(request));
    if(method==="PATCH"&&!lib[2]&&allowed(role,"edit"))return updateLibraryAsset(env,actor,lib[1],request);
   }
   if(path==="/api/editorial/lexicon"&&method==="GET"&&allowed(role,"edit"))return json({ok:true,words:britishWords,rules:await editorialRules(env)});
   if(path==="/api/me"&&method==="GET")return json({ok:true,email,role});
   if(path==="/api/page-requests/pending"&&method==="GET"&&allowed(role,"edit"))return pendingPageRequests(env,actor);
   if(path==="/api/issues"&&method==="GET"){
    if(!allowed(role,"read"))return failure("Forbidden",403);
    const issues=await env.DB.prepare("SELECT id,title,status,current_version,updated_at FROM programme_issues ORDER BY updated_at DESC LIMIT 100").all();
    return json({ok:true,issues:issues.results});
   }
   if(path==="/api/issues"&&method==="POST"){
    if(!allowed(role,"edit"))return failure("Forbidden",403);
    return createIssue(env,actor,request);
   }
   const m=path.match(/^\/api\/issues\/([A-Za-z0-9_-]{1,90})(?:\/(.*))?$/);if(!m)return failure("Not found",404);
   const id=m[1],section=m[2]||"";
   if(!allowed(role,"read"))return failure("Forbidden",403);
   if(section==="editorial"&&method==="GET"&&allowed(role,"edit")){const review=await editorialReview(env,id,Number(url.searchParams.get("version")));return review?json(review):failure("Current revision required",409)}
   if(section==="editorial"&&method==="POST"&&allowed(role,"edit"))return await editorialAction(env,actor,id,request);
   if(section==="page-requests"&&method==="GET"&&allowed(role,"edit"))return listPageRequests(env,id,actor);
   if(section==="page-requests"&&method==="POST"&&allowed(role,"edit"))return enqueuePageRequest(env,actor,id,request);
   const applyRequest=section.match(/^page-requests\/([0-9a-f-]{36})\/apply$/);
   if(applyRequest&&method==="POST"&&allowed(role,"edit"))return applyPageRequest(env,actor,id,applyRequest[1]);
   if(section==="reference-pages"&&method==="GET")return listReferencePages(env,id);
   const referencePage=section.match(/^reference-pages\/(\d{1,2})$/);
   if(referencePage){
    const pageNumber=Number(referencePage[1]);
    if(method==="GET")return getReferencePage(env,id,pageNumber);
    if(method==="PUT"&&allowed(role,"edit"))return setReferencePage(env,actor,id,pageNumber,request);
   }
   if(section==="revision-state"&&method==="GET"){
    const issue=await requireIssue(env,id);if(!issue)return failure("Issue not found",404);
    const version=issue.current_version,verify=url.searchParams.get("verify_version");
    if(verify!==null&&Number(verify)===version){
     const stored=await env.DB.prepare("SELECT snapshot_json FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,version).first();
     if(!stored)return failure("Issue revision unavailable",503);
     const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(stored.snapshot_json));
     const sha256=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
     return json({ok:true,issue,version,sha256});
    }
    return json({ok:true,issue,version});
   }
   if(section===""&&method==="GET")return await readIssue(env,id);
   if(section===""&&method==="PUT"){
    if(!allowed(role,"edit"))return failure("Forbidden",403);
    return await saveIssue(env,actor,id,request);
   }
   if(section==="revisions"&&method==="GET"){
    const data=await env.DB.prepare("SELECT version,summary,actor,created_at FROM issue_revisions WHERE issue_id=? ORDER BY version DESC LIMIT 100").bind(id).all();
    return json({ok:true,revisions:data.results});
   }
   const rev=section.match(/^revisions\/(\d+)$/);if(rev&&method==="GET"){
    const item=await env.DB.prepare("SELECT version,snapshot_json,summary,actor,created_at FROM issue_revisions WHERE issue_id=? AND version=?").bind(id,Number(rev[1])).first();
    return item?json({ok:true,revision:{version:item.version,summary:item.summary,actor:item.actor,created_at:item.created_at},document:JSON.parse(item.snapshot_json)}):failure("Revision not found",404);
   }
   if(section==="restore"&&method==="POST"){
    if(!allowed(role,"restore"))return failure("Admin required for restoration",403);
    return restoreIssue(env,actor,id,Number(url.searchParams.get("version")),request);
   }
   if(section==="activity"&&method==="GET"){
    const limit=Math.min(500,Math.max(1,Number(url.searchParams.get("limit"))||100));
    const events=await env.DB.prepare("SELECT * FROM activity_events WHERE issue_id=? ORDER BY created_at DESC LIMIT ?").bind(id,limit).all();
    return json({ok:true,events:events.results});
   }
   if(section==="assets"&&method==="POST"){
    if(!allowed(role,"edit"))return failure("Forbidden",403);
    if(!await requireIssue(env,id))return failure("Issue not found",404);
    return uploadAsset(env,actor,id,request);
   }
   const asset=section.match(/^assets\/([0-9a-f-]{36})$/);
   if(asset&&method==="GET")return getAsset(env,id,asset[1],isEditorImageRequest(request));
   return failure("Not found",404);
  }catch(e){
   if(e instanceof SyntaxError)return failure("Invalid JSON request",400);
   if(String(e.message).includes("size limit"))return failure(e.message,413);
   console.error("Storage API error",e);
   return failure("Storage service error; nothing was confirmed saved",500);
  }
 },
 async scheduled(event,env,ctx){ ctx.waitUntil(purgeExpiredLibrary(env)); }
};
