// Local graphics bridge. Only explicit, decorative parameters cross the boundary.
// One canvas per session. Replacement is permitted only for initialization/failure/cleanup.
const strings = ['color','hoverEffect','clickEffect'];
const numbers = ['lineCount','lineWidth','elevation','foreground','scale','detail','tilt','speed','morph','glow','depthOfField','fog','brightness','opacity','mouseRadius','mouseStrength','trail','parallax','markers','glitch','dpr','maxFps','maxCells'];
const booleans = ['majorLines','mouseInteraction','intro','lightMode','adaptiveQuality','debugPerformance','adaptiveBloom'];
export function graphicsSettings(s) {
  const out = {};
  for (const k of strings) if (typeof s[k] === 'string' && s[k].length <= 80) out[k] = s[k];
  for (const k of numbers) if (Number.isFinite(s[k])) out[k] = s[k];
  for (const k of booleans) if (typeof s[k] === 'boolean') out[k] = s[k];
  if (Array.isArray(s.direction) && s.direction.length === 2 && s.direction.every(Number.isFinite)) out.direction = [...s.direction];
  return out;
}
export function mountGraphics(container, { settings, startEngine, createWorker, preferWorker = false, onReport = () => {}, onStatus = () => {} }) {
  let alive = true, worker, engine, canvas, session = 0, timer, ready = false, fallbackUsed = false, mainRestarts = 0, startupRaf = 0;
  let visible = true, current = graphicsSettings(settings), size = {width:1,height:1};
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = media.matches, pendingMove, moveRaf = 0;
  function measure() { size = {width:Math.max(1,container.clientWidth),height:Math.max(1,container.clientHeight)}; }
  const isVisible = () => visible && !document.hidden;
  function status(value) { if (alive) { container.dataset.topographyStatus = value; onStatus(value); } }
  function report(value, mode) { if (!alive || !current.debugPerformance) return; const data = {...value,mode}; canvas.dataset.topographyPerf = JSON.stringify(data); onReport(data); }
  function send(type, value) { if (!alive) return; if (worker) worker.postMessage({type,value}); else engine?.[type]?.(value); }
  function release() { clearTimeout(timer); timer = undefined; if (worker) {worker.terminate();worker=undefined;} if(engine){engine.dispose();engine=undefined;} }
  function makeCanvas() { canvas?.remove(); canvas=document.createElement('canvas');canvas.className='topography-canvas';canvas.setAttribute('aria-hidden','true');container.append(canvas); }
  function startMain(reuse = false) {
    if (!alive) return; release(); const id=++session; ready=false; status('initializing'); if(!reuse) makeCanvas();
    try { engine = startEngine(canvas,current,{...size,visible:isVisible(),reduced,devicePixelRatio:window.devicePixelRatio||1,
      onReady:()=>{if(id===session){ready=true;clearTimeout(timer);status('main');}},onReport:v=>{if(id===session)report(v,'main');},
      onLost:()=>{if(id===session){ready=false;status('context-lost');clearTimeout(timer);const check=()=>{if(!alive||id!==session||ready)return;if(!isVisible()){timer=setTimeout(check,10000);return;}if(mainRestarts++<2)startMain();else {release();status('unavailable');}};timer=setTimeout(check,10000);}},onRestore:()=>{if(alive&&id===session&&mainRestarts++<2)startMain(true);},
      onError:()=>{if(alive&&id===session){release();status('unavailable');}}});
    } catch { release();status('unavailable'); }
  }
  function fallback(id) { if (!alive||id!==session||fallbackUsed) return; fallbackUsed=true;startMain(); }
  function startWorker() {
    makeCanvas(); const id=++session; ready=false;
    try {
      worker=createWorker(); worker.onmessage=({data})=>{if(!alive||id!==session)return;
        if(data?.type==='ready'){ready=true;clearTimeout(timer);status('worker');}
        else if(data?.type==='report')report(data.value,'worker');
        else if(data?.type==='lost'){ready=false;status('context-lost');clearTimeout(timer);const check=()=>{if(!alive||id!==session||ready)return;if(isVisible())fallback(id);else timer=setTimeout(check,10000);};timer=setTimeout(check,10000);}
        else if(data?.type==='error')fallback(id);
      }; worker.onerror=()=>fallback(id);worker.onmessageerror=()=>fallback(id);
      const offscreen=canvas.transferControlToOffscreen();
      worker.postMessage({type:'init',canvas:offscreen,settings:current,env:{...size,visible:isVisible(),reduced,devicePixelRatio:window.devicePixelRatio||1}},[offscreen]);
      // A hidden tab can legitimately delay the first frame; only time out while visible.
      const check=()=>{if(!alive||id!==session||ready)return;if(isVisible())fallback(id);else timer=setTimeout(check,10000);};
      timer=setTimeout(check,15000);
    } catch { fallback(id); }
  }
  measure();status('initializing');
  // Let the login and its static map paint before shader compilation. The
  // first successful frame reveals the canvas; failed engines remain hidden.
  startupRaf=requestAnimationFrame(()=>{
    startupRaf=requestAnimationFrame(()=>{
      startupRaf=0;if(!alive)return;measure();
      if(preferWorker&&typeof Worker!=='undefined'&&typeof HTMLCanvasElement.prototype.transferControlToOffscreen==='function')startWorker();else startMain();
    });
  });
  const resize=()=>{const previous=size;measure();if(previous.width!==size.width||previous.height!==size.height)send('resize',size);};
  const vis=()=>send('setVisible',isVisible());
  const ro=new ResizeObserver(resize);ro.observe(container);
  const io=new IntersectionObserver(entries=>{visible=entries.some(e=>e.isIntersecting);vis();});io.observe(container);
  const onMotion=()=>{reduced=media.matches;send('setReduced',reduced);};media.addEventListener('change',onMotion);
  document.addEventListener('visibilitychange',vis);
  const pointer = e => ({clientX:e.clientX,clientY:e.clientY,pointerType:e.pointerType});
  const local = e=>{const r=container.getBoundingClientRect();return {...pointer(e),clientX:e.clientX-r.left,clientY:e.clientY-r.top};};
  const flush=()=>{moveRaf=0;if(pendingMove){send('pointerMove',pendingMove);pendingMove=null;}};
  const move=e=>{if(!current.mouseInteraction)return;pendingMove=local(e);if(!moveRaf)moveRaf=requestAnimationFrame(flush);};
  const down=e=>{if(current.mouseInteraction||current.glitch>0)send('pointerDown',local(e));};
  const up=e=>{if(current.mouseInteraction)send('pointerUp',pointer(e));};
  const leave=()=>{pendingMove=null;if(moveRaf)cancelAnimationFrame(moveRaf);moveRaf=0;send('pointerLeave');};
  window.addEventListener('pointermove',move,{passive:true});window.addEventListener('pointerdown',down,{passive:true});window.addEventListener('pointerup',up,{passive:true});window.addEventListener('pointercancel',up,{passive:true});document.documentElement.addEventListener('pointerleave',leave);
  let observer;
  if(typeof PerformanceObserver!=='undefined'&&PerformanceObserver.supportedEntryTypes?.includes('longtask'))try{observer=new PerformanceObserver(list=>{if(isVisible())for(const e of list.getEntries())send('longTask',e.duration);});observer.observe({entryTypes:['longtask']});}catch{observer?.disconnect();}
  return { update(s){const next=graphicsSettings(s);if(JSON.stringify(next)===JSON.stringify(current))return;current=next;send('updateSettings',current);if(!current.debugPerformance&&canvas)delete canvas.dataset.topographyPerf;},
    dispose(){if(!alive)return;alive=false;++session;if(startupRaf)cancelAnimationFrame(startupRaf);release();ro.disconnect();io.disconnect();observer?.disconnect();media.removeEventListener('change',onMotion);document.removeEventListener('visibilitychange',vis);window.removeEventListener('pointermove',move);window.removeEventListener('pointerdown',down);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);document.documentElement.removeEventListener('pointerleave',leave);if(moveRaf)cancelAnimationFrame(moveRaf);canvas?.remove();delete container.dataset.topographyStatus;}
  };
}
