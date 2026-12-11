// Keep the original four levels at full quality; on slower profiles preserve
// total halo energy and reduce texture samples, only when explicitly enabled.
export function bloomPlan(q, enabled) {
  if (!enabled) return {count:4,scale:0.5};
  if (q.dpr<=0.5) return {count:2,scale:0.375};
  if (q.dpr<=0.65) return {count:3,scale:0.5};
  return {count:4,scale:0.5};
}
// Nonblocking, opt-in diagnostic. Never call finish/readPixels or wait for a query.
export function createGpuTimer(gl, enabled) {
  const ext=enabled ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  let pending=[],active=null,last=null,frame=0;
  function poll(){if(!ext)return null;if(gl.getParameter(ext.GPU_DISJOINT_EXT)){for(const q of pending)gl.deleteQuery(q);pending=[];last=null;return null;}
    while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){const q=pending.shift();last=gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6;gl.deleteQuery(q);}return last;}
  return {begin(){if(!ext||++frame%30||active||pending.length>=3)return;active=gl.createQuery();if(active)gl.beginQuery(ext.TIME_ELAPSED_EXT,active);},
    end(){if(!active)return;gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push(active);active=null;},poll,
    dispose(){if(!ext)return;if(active){if(!gl.isContextLost())gl.endQuery(ext.TIME_ELAPSED_EXT);gl.deleteQuery(active);active=null;}for(const q of pending)gl.deleteQuery(q);pending=[];last=null;}};
}
// Counts CPU submissions, not screen-presented frames. Kept off unless diagnostic enabled.
export function createFrameMonitor(){
  let previous=null, start=null, intervals=[], cpu=[], frames=0, tasks=0;
  const p95=a=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y);return s[Math.ceil(s.length*.95)-1];};
  const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
  function reset(){previous=start=null;intervals=[];cpu=[];tasks=0;}
  return {reset,noteLongTask(ms){if(ms>=50)tasks++;},record(now,ms){if(!Number.isFinite(now)||!Number.isFinite(ms))return null;if(previous!==null&&now<previous)reset();if(start===null)start=now;if(previous!==null&&now>previous)intervals.push(now-previous);previous=now;cpu.push(ms);frames++;if(now-start<2000||intervals.length<2)return null;
    const avg=mean(intervals);const result={fps:1000/avg,meanFrameMs:avg,p95FrameMs:p95(intervals),cpuP95Ms:p95(cpu),frames,longTasks:tasks};start=now;intervals=[];cpu=[];tasks=0;return result;}};
}

// Budget the *actual* raster area, not only the device pixel ratio. Floor
// dimensions so the pixel cap is respected, including panoramic/mobile panels.
export function rasterSize(width, height, dpr, maxPixels = Infinity, maxDimension = 16384) {
  width = Math.max(1, width); height = Math.max(1, height);
  const ratio = Math.min(2, dpr, Math.sqrt(maxPixels / (width * height)), maxDimension / Math.max(width, height));
  const w = Math.max(1, Math.min(maxDimension, Math.floor(width * ratio), maxPixels));
  const h = Math.max(1, Math.min(maxDimension, Math.floor(height * ratio), Math.floor(maxPixels / w)));
  return { ratio, width: w, height: h };
}
// Fit the complete footprint, with conservative padding for camera cell offsets.
// Never save work by clipping the far edge of the landscape.
export function fitMeshCell(spanX, spanZ, preferred, budget, textureLimit = 4096) {
  const limit = Math.max(16, textureLimit - 8);
  let cell = Math.max(0.0001, preferred, Math.sqrt(spanX * spanZ / budget), spanX / (limit - 6), spanZ / (limit - 6));
  for (let i = 0; i < 32; i++) {
    const cols = Math.ceil(spanX / cell) + 6, rows = Math.ceil(spanZ / cell) + 6;
    if (cols * rows <= budget && cols <= limit && rows <= limit) return cell;
    cell *= Math.max(1.12, Math.sqrt(cols * rows / budget), cols / limit, rows / limit);
  }
  return cell;
}

// The terrain is decorative on the Rotas login. Keep the contour field dense
// while drawing fewer triangles; cache only when no interactive deformation is active.
export function terrainSampling(adaptive, baked, settings, activeEffects) {
  const cached = adaptive && baked && !settings.mouseInteraction && settings.markers < 0 && !activeEffects;
  return { cache: cached, stride: cached && settings.maxCells <= 24000 ? 2 : 1 };
}
export function fieldCacheKey(layout, scale, detail, morph) {
  return [layout.k0 + layout.camX, layout.m0 + layout.camZ, layout.columns, layout.rows,
    layout.cell, scale, detail, Math.floor(morph * 500)].join('|');
}
