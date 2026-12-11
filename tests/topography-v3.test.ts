import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQualityController, activeDelta, visualDelta } from '../src/components/react-bits-topography/quality-controller.mjs';
import { rasterSize, fitMeshCell, bloomPlan, terrainSampling, fieldCacheKey } from '../src/components/react-bits-topography/graphics-quality.mjs';

function run(hz: number, duration: number, maxFps = 60, cpu = 0.4) {
  const controller = createQualityController({ maxFps });
  for (let now = 0; now < duration; now += 1000 / hz) {
    if (controller.tick(now)) controller.recordFrame(now, cpu);
  }
  return controller;
}

test('stalled callbacks cannot masquerade as a healthy refresh rate', () => {
  const q = run(4.5, 7000);
  assert.ok(q.quality.maxCells <= 2500);
  assert.ok(q.quality.maxPixels <= 36000);
});
test('healthy 60 Hz restores visual detail but never exceeds its FPS cap', () => {
  const q = run(60, 45000);
  assert.equal(q.quality.fps, 60);
  assert.equal(q.quality.dpr, 1);
});
test('Ultra requires fast observed cadence; 60 Hz cannot seek 120 FPS', () => {
  assert.equal(run(120, 50000, 120).quality.fps, 120);
  assert.equal(run(60, 50000, 120).quality.fps, 60);
});
test('the workload cap holds across portrait, wide and mobile surfaces', () => {
  for (const [w, h] of [[390,326],[1920,960],[8000,400],[10,3000]]) {
    const r = rasterSize(w,h,1,24000);
    assert.ok(r.width * r.height <= 24000);
    assert.ok(r.width >= 1 && r.height >= 1);
  }
});
test('mesh fitting preserves complete padded footprint within budget', () => {
  for (const [x,z] of [[100,200],[1000,1],[1,1000],[2,2]]) {
    for (const budget of [1200,8000,80000]) {
      const c = fitMeshCell(x,z,0.05,budget,2048);
      const cols = Math.ceil(x/c)+6, rows = Math.ceil(z/c)+6;
      assert.ok(cols*rows <= budget && cols <= 2040 && rows <= 2040);
    }
  }
});
test('visibility reset preserves time semantics and original four-level quality', () => {
  assert.equal(activeDelta(null,9000),0);
  assert.equal(activeDelta(1000,1500),0.5);
  assert.deepEqual(bloomPlan({dpr:1},true),{count:4,scale:0.5});
});

test('60 FPS quality tiers are exhausted before lowering cadence', () => {
  const q = run(4.5, 2000);
  assert.equal(q.quality.fps, 60);
  assert.ok(q.quality.maxCells < 8000);
});
test('decorative terrain caches dense contour field and decimates geometry only on baked path', () => {
  const settings = {mouseInteraction:false,markers:-1,maxCells:5000};
  assert.deepEqual(terrainSampling(true,true,settings,false),{cache:true,stride:2});
  assert.deepEqual(terrainSampling(true,false,settings,false),{cache:false,stride:1});
  assert.deepEqual(terrainSampling(true,true,{...settings,mouseInteraction:true},false),{cache:false,stride:1});
  assert.deepEqual(terrainSampling(true,true,settings,true),{cache:false,stride:1});
  assert.equal(terrainSampling(true,true,{...settings,maxCells:80000},false).stride,1);
});
test('field cache invalidates on origin, geometry, scale or detail changes', () => {
  const grid = {k0:2,m0:3,camX:10,camZ:20,columns:55,rows:60,cell:0.12};
  const key = fieldCacheKey(grid,1,0.35,0.0021);
  assert.equal(fieldCacheKey(grid,1,0.35,0.0029),key);
  assert.notEqual(fieldCacheKey({...grid,camX:11},1,0.35,0.0021),key);
  assert.notEqual(fieldCacheKey(grid,1.1,0.35,0.0021),key);
  assert.notEqual(fieldCacheKey(grid,1,0.40,0.0021),key);
  assert.notEqual(fieldCacheKey(grid,1,0.35,0.0041),key);
});
test('raster cap also protects narrow and hardware-limited render targets', () => {
  for (const [w,h] of [[1,100000],[100000,1],[7680,4320]]) {
    const r = rasterSize(w,h,2,24000,2048);
    assert.ok(r.width*r.height<=24000 && r.width<=2048 && r.height<=2048);
  }
});

test('decorative travel cannot jump on a stalled frame', () => {
  assert.equal(visualDelta(null,1000),0);
  assert.ok(Math.abs(visualDelta(1000,1016.67)-0.01667)<0.000001);
  assert.equal(visualDelta(1000,1066),0.066);
  assert.equal(visualDelta(1000,2500),0.12);
});
test('startup chooses a bounded 60 FPS profile before gradually recovering detail', () => {
  const c = createQualityController();
  assert.equal(c.quality.fps,60);
  assert.ok(c.quality.maxPixels<=100000);
  const initial=c.quality;
  for(let now=0;now<4500;now+=1000/60) if(c.tick(now)) c.recordFrame(now,0.4);
  assert.deepEqual(c.quality,initial);
});
