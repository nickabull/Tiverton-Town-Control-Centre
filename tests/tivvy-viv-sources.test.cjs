const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync((process.argv[2]||'v3-backend/src/index.js'),'utf8');
const code=src.slice(src.indexOf('const VIV_OWNER='),src.indexOf('// Safe, read-only adapter'));
const photo='55692166862',album='72177720337263833',thumb='https://live.staticflickr.com/65535/'+photo+'_cf55104126.jpg',orig='https://live.staticflickr.com/65535/'+photo+'_c33aa7c372_o.jpg';
const fields=['photo_id','album_id','title','date_taken','thumbnail_url','original_url','tags','license'];
const bytes=Buffer.from([255,216,255,1,2,3,255,217]);
let owner='90186291@N04', urlUsed=[], mockMode='ok';
const mocks={
 URL, Response, Blob, AbortSignal, vivCatalogueSnapshot:{owner_id:owner,photo_fields:fields,rows:[[photo,album,'Cached photo','2026-12-05',thumb,orig,'','0']],updated_at:'2026-12-09'},
 json:(x,status=200)=>new Response(JSON.stringify(x),{status}),
 failure:(error,status=400)=>new Response(JSON.stringify({ok:false,error}),{status}),
 artworkReadHeaders:mime=>({'content-type':mime}),
 fetch:async (url,opts)=>{
  urlUsed.push([url,opts.redirect]);
  if((url.endsWith('flickr-gallery.json')&&mockMode==='all-down')||(url.startsWith('https://raw.githubusercontent.com/')&&mockMode==='raw-down'))return new Response('',{status:503});
  if(url.endsWith('flickr-gallery.json'))return new Response(JSON.stringify({owner_id:owner,updated_at:'2026-12-09',albums:[{album_id:album,title:'Swindon Supermarine v Tiverton',description:'Jagger Cane'}],photo_fields:fields,rows:[[photo,album,'Arrival','2026-12-05',thumb,orig,'','0'],['23456789',album,'Bad URL','2026-12-05','https://attacker.invalid/a.jpg','https://attacker.invalid/a_o.jpg','','0']]}));
  assert.equal(url,orig);return new Response(bytes,{headers:{'content-type':'image/jpeg',...mockMode==='oversize'&&{'content-length':'25000001'}}});
 }
};
const registry=vm.runInNewContext(code+';({vivFlickrDiscovery,vivFlickrOriginal,vivStaticURL})',mocks);
(async()=>{
 const res=await registry.vivFlickrDiscovery(new URL('https://local.test/?q=Supermarine%20Jagger%202026-12-05&album='+album));
 const data=await res.json();assert.equal(data.results.length,2);
 assert.equal(data.results[0].credit,'Viv Curtis');assert.equal(data.results[0].album_title,'Swindon Supermarine v Tiverton');
 assert.equal(data.results[0].original_available,true);assert.equal(data.results[1].thumbnail_url,null);assert.equal(data.results[1].original_available,false);
 assert.equal(registry.vivStaticURL(thumb,photo,true),'');assert.equal(registry.vivStaticURL(orig+'?token=test',photo,true),'');assert.equal(registry.vivStaticURL(orig,'99999999',true),'');
 assert.equal((await registry.vivFlickrOriginal('23456789')).status,404);
 const got=await registry.vivFlickrOriginal(photo);assert.equal(got.status,200);assert.deepEqual(Buffer.from(await got.arrayBuffer()),bytes);
 mockMode='oversize';assert.equal((await registry.vivFlickrOriginal(photo)).status,413);
 mockMode='raw-down';assert.equal((await registry.vivFlickrDiscovery(new URL('https://local.test/'))).status,200);assert.ok(urlUsed.some(x=>x[0].startsWith('https://nickabull.github.io/')));
 mockMode='all-down';const fallback=await (await registry.vivFlickrDiscovery(new URL('https://local.test/?q=Cached'))).json();assert.equal(fallback.from_snapshot,true);assert.equal(fallback.results[0].title,'Cached photo');
 assert.ok(urlUsed.every(x=>x[1]==='error'));console.log('Viv fixture: album/title/date search, provenance, strict host/original paths and size, credit and exact returned bytes passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
