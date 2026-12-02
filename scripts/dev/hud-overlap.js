const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch();
for(const [w,h,touch] of [[1920,880,0],[1366,650,0],[1280,720,0],[1536,730,0],[844,360,1],[740,340,1]]){
const c=await b.newContext({viewport:{width:w,height:h},hasTouch:!!touch});const p=await c.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
await p.goto('file://'+process.cwd()+'/game/index.html'+(touch?'?touch':''));await p.waitForFunction('window.__G&&__G.P');await p.waitForTimeout(2200);
await p.evaluate(()=>{const G=__G;G.P.intro=true;G.P.tips.tut=1;G.TEST.auto=true;G.newRun('captain','ruins',{});const S=G.S;if(S.modal==='levelup')G.pickCard(0);S.gold=999;S.offers=[{t:'xranger',sold:false}];S.modal='fshop';G.buyOffer(0);S.modal=null;});
// reach wave 2 so build bar shows
for(let i=0;i<200;i++){const d=await p.evaluate(()=>{const G=__G,S=G.S;G.TEST.turbo=30;if(S.modal==='levelup')G.pickCard(0);else if(S.modal==='chest')G.pickRelic(0);else if(S.modal==='gatepow')G.pickGatePower(0);else if(S.modal==='event')G.pickEvent(0);else if(S.phase==='shop'){G.startWave(0);}return S.wave>=3&&S.phase==='battle'&&!S.modal});if(d)break;await p.waitForTimeout(80);}
await p.evaluate(()=>{const G=__G;G.TEST.turbo=0;G.TEST.auto=false;G.F.combo=162;G.F.comboT=2.4;G.S.pending=1;G.F.hero.hp=1e9;G.S.core=1e9;});
await p.waitForTimeout(700);
await p.evaluate(()=>{__G.F.combo=162;__G.F.comboT=2.4;});await p.waitForTimeout(120);
const r=await p.evaluate(()=>{const vis=e=>{const s=getComputedStyle(e);if(s.display==='none'||s.visibility==='hidden'||+s.opacity<0.05)return null;const r=e.getBoundingClientRect();return r.width>4&&r.height>4?r:null};
 const els=[...document.querySelectorAll('#stage > *')].filter(e=>e.tagName!=='CANVAS'&&e.id!=='overlay'&&e.id!=='tip').map(e=>[e.id||e.className,vis(e)]).filter(x=>x[1]);const out=[];
 for(let i=0;i<els.length;i++)for(let j=i+1;j<els.length;j++){const a=els[i][1],b=els[j][1],ox=Math.min(a.right,b.right)-Math.max(a.left,b.left),oy=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);if(ox>2&&oy>2)out.push(els[i][0]+' × '+els[j][0]+' '+Math.round(ox)+'x'+Math.round(oy));}
 return {n:els.map(e=>e[0]),out,wave:__G.S.wave}});
console.log(w+'x'+h+(touch?' touch':''),'wave',r.wave,JSON.stringify(r.out),errs.length?errs:'' , r.n.join(','));
await p.screenshot({path:`${process.argv[2]}/ov_${w}${touch?'t':''}.png`});await c.close();}
await b.close();})();
