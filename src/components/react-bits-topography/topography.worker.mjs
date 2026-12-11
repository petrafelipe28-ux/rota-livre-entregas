import { startEngine } from './topography-engine.mjs';
import { graphicsSettings } from './renderer-host.mjs';
let engine,canvas,settings,env,restarts=0;
const send=(type,value)=>self.postMessage({type,value});
function start(){engine?.dispose();engine=undefined;if(typeof self.requestAnimationFrame!=='function')throw Error('Worker rAF unavailable');engine=startEngine(canvas,settings,{...env,onReady:()=>send('ready'),onReport:v=>send('report',v),onLost:()=>send('lost'),onRestore:()=>{try{if(++restarts>2)throw Error('Repeated context loss');start();}catch{send('error');}},onError:()=>send('error')});}
self.onmessage=({data})=>{try{const {type,value}=data;
  if(type==='init'){if(canvas)throw Error('Duplicate init');canvas=data.canvas;settings=graphicsSettings(data.settings);env={...data.env};start();return;}
  if(!engine)return;
  switch(type){case 'updateSettings':settings=graphicsSettings(value);break;case 'resize':Object.assign(env,value);break;case 'setVisible':env.visible=Boolean(value);break;case 'setReduced':env.reduced=Boolean(value);break;case 'pointerMove':case 'pointerDown':case 'pointerUp':case 'pointerLeave':case 'longTask':break;default:return;}
  engine[type](type==='updateSettings'?settings:value);
}catch{send('error');}};
