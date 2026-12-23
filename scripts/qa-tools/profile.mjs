import { chromium } from "playwright";
const b=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true,args:["--ignore-gpu-blocklist","--enable-webgl","--disable-gpu-sandbox"]});
const p=await b.newPage({viewport:{width:1600,height:1000}});
await p.goto("http://127.0.0.1:8787/?post=off&ao=off",{waitUntil:"domcontentloaded",timeout:60000});
await p.waitForSelector(".boot-screen",{state:"detached",timeout:180000}); await p.waitForTimeout(2500);
const r=await p.evaluate(()=>{const s=window.__twinDebug.getScene(); const out=[]; for(const c of s.children){let meshes=0,inst=0,instances=0,cshadow=0,tri=0; c.traverseVisible(o=>{if(!o.isMesh)return; meshes++; if(o.isInstancedMesh){inst++;instances+=o.count;} if(o.castShadow)cshadow++; const g=o.geometry; tri += (g.index?g.index.count:g.attributes.position?.count||0)/3;}); out.push({name:c.name||c.type,visible:c.visible,meshes,inst,instances,cshadow,tri:Math.round(tri)});} return {total:window.__twinDebug.profile(),groups:out};});
console.log(JSON.stringify(r,null,1)); await b.close();
