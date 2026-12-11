import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQualityController, activeDelta } from '../src/components/react-bits-topography/quality-controller.mjs';
import { rasterSize, fitMeshCell, bloomPlan } from '../src/components/react-bits-topography/graphics-quality.mjs';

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
  assert.ok(q.quality.maxPixels <= 48000);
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
