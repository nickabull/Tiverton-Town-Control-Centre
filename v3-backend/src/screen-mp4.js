/** Small ISO-BMFF writer for a silent, 25 fps AVC slideshow. */
export function buildScreenMp4(samples, avcC, width=1920, height=1080, fps=25){
 if(!samples.length||!avcC?.byteLength||!Number.isInteger(fps)||fps<1||1000%fps!==0||samples.some(s=>!(s.bytes instanceof Uint8Array)||!s.bytes.length)||samples[0].key!==true)throw Error("Invalid screen video");
 const asc=s=>Uint8Array.from([...s].map(c=>c.charCodeAt(0)));
 const u32=(...v)=>Uint8Array.from(v.flatMap(n=>[n>>>24,n>>>16&255,n>>>8&255,n&255]));
 const u16=(...v)=>Uint8Array.from(v.flatMap(n=>[n>>>8&255,n&255]));
 const zero=n=>new Uint8Array(n);
 const cat=(...xs)=>{const b=new Uint8Array(xs.reduce((n,x)=>n+x.byteLength,0));let o=0;for(const x of xs){b.set(x,o);o+=x.byteLength}return b};
 const box=(name,...p)=>cat(u32(8+p.reduce((n,x)=>n+x.byteLength,0)),asc(name),...p);
 const full=(name,flags,...p)=>box(name,u32(flags),...p);
 const timeScale=1000,step=timeScale/fps,dur=step*samples.length;
 const matrix=u32(65536,0,0,0,65536,0,0,0,0x40000000);
 const ftyp=box("ftyp",asc("isom"),u32(512),asc("isomiso2avc1mp41"));
 const mvhd=full("mvhd",0,u32(0,0,timeScale,dur,65536),u16(256,0),zero(8),matrix,zero(24),u32(2));
 const tkhd=full("tkhd",7,u32(0,0,1,0,dur),zero(8),u16(0,0,0,0),matrix,u32(width*65536,height*65536));
 const mdhd=full("mdhd",0,u32(0,0,timeScale,dur),u16(0x55c4,0));
 const hdlr=full("hdlr",0,u32(0),asc("vide"),zero(12),asc("VideoHandler\0"));
 const vmhd=full("vmhd",1,zero(8));
 const dinf=box("dinf",full("dref",0,u32(1),full("url ",1)));
 const avc1=box("avc1",zero(6),u16(1),zero(16),u16(width,height),u32(0x00480000,0x00480000,0),
   u16(1),zero(32),u16(24,65535),box("avcC",new Uint8Array(avcC)));
 const stsd=full("stsd",0,u32(1),avc1);
 const stts=full("stts",0,u32(1,samples.length,step));
 const stsc=full("stsc",0,u32(1,1,samples.length,1));
 const stsz=full("stsz",0,u32(0,samples.length,...samples.map(s=>s.bytes.byteLength)));
 const keyframes=samples.flatMap((s,i)=>s.key?[i+1]:[]);
 const stss=full("stss",0,u32(keyframes.length,...keyframes));
 const moov=at=>box("moov",mvhd,box("trak",tkhd,box("mdia",mdhd,hdlr,box("minf",vmhd,dinf,
   box("stbl",stsd,stts,stsc,stsz,stss,full("stco",0,u32(1,at)))))));
 const m=moov(ftyp.byteLength+moov(0).byteLength+8);
 return new Blob([ftyp,m,u32(8+samples.reduce((n,s)=>n+s.bytes.byteLength,0)),asc("mdat"),...samples.map(s=>s.bytes)],{type:"video/mp4"});
}
export async function encodeScreenSlides(frames, seconds){
 if(!globalThis.VideoEncoder||!globalThis.VideoFrame)throw Error("This browser cannot encode MP4. Use a recent Chrome or Edge, or export the PNG slides instead");
 const options=["avc1.420028","avc1.640028"];
 let config;
 for(const codec of options){
  const c={codec,width:1920,height:1080,bitrate:7000000,framerate:25,avc:{format:"avc"},latencyMode:"realtime"};
  try{const r=await VideoEncoder.isConfigSupported(c);if(r.supported){config=c;break}}catch{}
 }
 if(!config)throw Error("H.264 encoding is unavailable on this browser. Use Chrome or Edge with H.264 support, or export PNG slides");
 const fps=25,frameUs=1000000/fps,framesPerSlide=seconds*fps;
 if(!Number.isInteger(seconds)||seconds<3||seconds>15||!frames.length||frames.length>12)throw Error("Invalid screen slides or timing");
 const samples=[];let avcC=null,error=null;
 const enc=new VideoEncoder({error:e=>{error=e},output:(chunk,meta)=>{
  if(meta.decoderConfig?.description){
   const next=new Uint8Array(meta.decoderConfig.description);
   if(avcC&&(next.length!==avcC.length||next.some((n,i)=>n!==avcC[i]))){error=Error("AVC configuration changed mid-render");return}
   avcC=next;
  }
  const bytes=new Uint8Array(chunk.byteLength);chunk.copyTo(bytes);samples.push({time:chunk.timestamp,bytes,key:chunk.type==="key"});
 }});
 try{
  enc.configure(config);
  for(let i=0;i<frames.length;i++){
   const bitmap=await createImageBitmap(frames[i]);
   try{
    for(let n=0;n<framesPerSlide;n++){
     const f=new VideoFrame(bitmap,{timestamp:(i*framesPerSlide+n)*frameUs,duration:frameUs});
     try{enc.encode(f,{keyFrame:n===0})}finally{f.close()}
     if(enc.encodeQueueSize>8)await new Promise(r=>{enc.addEventListener("dequeue",r,{once:true});setTimeout(r,300)});
     if(error)throw error;
    }
    await enc.flush();
   }finally{bitmap.close()}
   if(error)throw error;
  }
  if(samples.length!==frames.length*framesPerSlide)throw Error("H.264 output did not include every slide");
  if(samples.some((s,i)=>s.time!==i*frameUs))throw Error("H.264 encoder reordered frames; use PNG export");
  return buildScreenMp4(samples,avcC,1920,1080,fps);
 }finally{if(enc.state!=="closed")enc.close()}
}
