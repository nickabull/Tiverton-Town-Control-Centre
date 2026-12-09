'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {webcrypto}=require('node:crypto');
const html=fs.readFileSync(process.env.TIVVY_EDITOR_TEST_FILE||path.join(__dirname,'../programme-designer-v3-editor.html'),'utf8');
for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g))if(m[1].trim())new vm.Script(m[1]);
/* Exercise the shipped editor's actual event handlers with controlled layout
 * rectangles, including a page-spanning background and transformed layers. */
const begin=html.indexOf('function deselectLayers()');
const stop=html.indexOf('\nconst snapRange=',begin);
const moves=html.slice(html.indexOf("div.addEventListener('pointerdown',e=>{"),html.indexOf('paper.append(div)}if(!V3_EXPORT_ONLY)'));
const pack=html.slice(html.indexOf('function v3Pack(){'),html.indexOf('function v3Revive('));
class Element{
 constructor(){this.style={};this.dataset={};this.capture=new Set();this.listeners=new Map();this.attrs={};this.classList={toggle(){}}}
 setAttribute(k,v){this.attrs[k]=v}
 append(){}
 addEventListener(name,fn){this.listeners.set(name,fn)}
 setPointerCapture(id){this.capture.add(id)}
 releasePointerCapture(id){this.capture.delete(id)}
 hasPointerCapture(id){return this.capture.has(id)}
 getBoundingClientRect(){return this.rect}
 closest(s){if(s==='.artlayer')return this.dataset.id?this:null;return null}
 querySelector(){return null}
 dispatch(name,event){this.listeners.get(name)?.(event)}
}
const rect=(left,top,right,bottom)=>({left,top,right,bottom});
const ids=new Map();const get=n=>{if(!ids.has(n))ids.set(n,new Element());return ids.get(n)};
get('paper').rect=rect(100,200,695,1042);get('pagebox').rect=get('paper').rect;
const starting=[
 {id:'shirt',x:0,y:0,src:'image-original',rect:rect(100,200,695,1042)},
 {id:'a',x:70.5,y:85,rect:rect(170,285,260,315)},
 {id:'b',x:210,y:95.5,rect:rect(301,280,425,340)},
 {id:'locked',x:81,y:140,locked:true,rect:rect(181,340,240,380)},
 {id:'hidden',x:150,y:146,hidden:true,rect:rect(250,346,340,380)}
];
const c=vm.createContext({
 $:get,paper:get('paper'),document:{createElement:()=>new Element()},structuredClone,
 layers:structuredClone(starting),multiSelected:new Set(),selected:'',editingId:null,activeEditor:null,
 V3_EXPORT_ONLY:false,V3_EMBEDDED_ASSETS:{},crypto:webcrypto,saveBlocked:false,saved:[],paint(){},
 clearSnapGuides(){},updateMultiHighlights(){},refreshPanel(){},zoom:.7,drag:null,cropModeId:'',cropDrag:null,
 cropEligible(){return false},endEdit(){},displayEqualGapGuides(){},renderResizeOverlay(){},
 snapPosition(l,x,y){return {x,y}},cancelLayerDrag(){throw Error('Not expected')},
 save(key){c.saved.push({key,snapshot:run('v3Pack()')})}
});
const run=s=>vm.runInContext(s,c);
c.current=()=>c.layers.find(x=>x.id===c.selected);
for(const model of starting){const target=get(model.id);target.rect=model.rect;target.dataset.id=model.id}
c.paper.querySelectorAll=()=>starting.filter(l=>!c.layers.find(n=>n.id===l.id)?.hidden).map(l=>get(l.id));
run(pack+'\n'+html.slice(begin,stop));
function event(target,x,y,mods={}){return {target,button:0,isPrimary:true,pointerType:'mouse',pointerId:1,clientX:x,clientY:y,preventDefault(){},stopPropagation(){},...mods}}
const box=get('pagebox');
get('marqueeLayers').onclick();
box.dispatch('pointerdown',event(get('shirt'),440,385));
box.dispatch('pointermove',event(box,155,270));
box.dispatch('pointerup',event(box,155,270));
assert.deepEqual(Array.from(run('selectionIds()')),['a','b']);
assert.equal(c.saved.length,0);
assert.equal(get('marqueeLayers').attrs['aria-pressed'],'false');
get('groupLayers').onclick();
const group=c.layers[1].v3LayerGroup;
assert.match(group,/^g_[a-f0-9]{32}$/);
assert.equal(c.layers[2].v3LayerGroup,group);
assert.equal(c.saved.at(-1).key,'group-layers');
assert.deepEqual(c.layers.map(({v3LayerGroup,...rest})=>rest),starting);
c.layers=JSON.parse(c.saved.at(-1).snapshot);
run("selectLayerIds([],null);pickLayer('a',false)");
assert.deepEqual(Array.from(run('selectionIds()')),['a','b']);
c.div=get('a');c.l=c.layers[1];
run(moves);
get('a').dispatch('pointerdown',event(get('a'),201,300));
get('a').dispatch('pointermove',event(get('a'),215,321));
get('a').dispatch('pointerup',event(get('a'),215,321));
assert.equal(c.saved.at(-1).key,'group-drag');
const a=c.layers[1],b=c.layers[2];
assert.equal(a.x-starting[1].x,b.x-starting[2].x);
assert.equal(a.y-starting[1].y,b.y-starting[2].y);
assert.deepEqual(c.layers[0],starting[0]);assert.deepEqual(c.layers[3],starting[3]);
assert.ok(run("setSelectedPosition(layers[1],'x',110)"));
assert.equal(a.x,110);
for(const key of ['locked','hidden']){
 b[key]=true;
 const x=a.x,y=b.y;
 assert.equal(run('movableSelection().length'),0);
 assert.equal(run("setSelectedPosition(layers[1],'x',120)"),false);
 get('a').dispatch('pointerdown',event(get('a'),201,300));
 get('a').dispatch('pointermove',event(get('a'),215,321));
 get('a').dispatch('pointerup',event(get('a'),215,321));
 assert.equal(a.x,x);assert.equal(b.y,y);
 run('refreshGroupControls()');
 assert.match(get('groupingStatus').textContent,/Show and unlock all group members/);
 b[key]=false;
}
get('ungroupLayers').onclick();
assert.equal(a.v3LayerGroup,undefined);assert.equal(b.v3LayerGroup,undefined);
assert.equal(c.saved.at(-1).key,'ungroup-layers');
run("pickLayer('a',false)");
box.dispatch('pointerdown',event(get('b'),319,300,{shiftKey:true}));
box.dispatch('pointerup',event(box,319,300,{shiftKey:true}));
assert.deepEqual(Array.from(run('selectionIds()')),['a','b']);
c.activeEditor={};box.dispatch('pointerdown',event(get('a'),202,301,{shiftKey:true}));
assert.equal(box.hasPointerCapture(1),false,'text editing is not intercepted');
console.log('PASS native layer handlers: box selection, move and precision translation, persistence, locked/hidden group anchoring, ungroup, Shift-click and text-edit guard');
