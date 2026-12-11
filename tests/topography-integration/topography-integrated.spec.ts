import { expect, test, type Page } from '@playwright/test';

type Report = { frames: number; fps: number; meanFrameMs: number; p95FrameMs: number; mode: string; quality: { fps: number; dpr: number; maxCells: number }; bloomLevels: number };
const stage = '.auth-topography .topography-container';
const canvasSelector = `${stage} canvas`;
const expectedMode = process.env.NEXT_PUBLIC_TOPOGRAPHY_WORKER === '1' ? 'worker' : 'main';

async function report(page: Page): Promise<Report | null> {
  return page.locator(canvasSelector).evaluate(c => {
    try { return JSON.parse((c as HTMLCanvasElement).dataset.topographyPerf || 'null'); } catch { return null; }
  });
}
async function nextReport(page: Page, frames = 0): Promise<Report> {
  await expect.poll(async () => (await report(page))?.frames ?? 0, { timeout: 30_000 }).toBeGreaterThan(frames);
  const value = await report(page);
  if (!value) throw new Error('Missing report');
  expect(value.mode).toBe(expectedMode); // fallback is not a pass for Worker
  expect(value.fps).toBeGreaterThan(0);
  expect(value.p95FrameMs).toBeGreaterThan(0);
  expect(Number.isFinite(value.p95FrameMs)).toBe(true);
  expect(value.quality.dpr).toBeGreaterThan(0);
  return value;
}
async function pixelsChanged(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(async ([x, y]) => {
    async function pixels(bytes: number[]) {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height;
      const ctx = c.getContext('2d'); if (!ctx) throw new Error('2D screenshot decoder unavailable');
      ctx.drawImage(bitmap, 0, 0); bitmap.close();
      return { width: c.width, height: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
    }
    const first = await pixels(x), second = await pixels(y);
    if (first.width !== second.width || first.height !== second.height) throw new Error('Screenshot dimensions changed');
    let changed = 0;
    for (let i = 0; i < first.data.length; i += 4) {
      if (Math.abs(first.data[i] - second.data[i]) + Math.abs(first.data[i + 1] - second.data[i + 1]) + Math.abs(first.data[i + 2] - second.data[i + 2]) > 2) changed++;
    }
    return changed;
  }, [Array.from(a), Array.from(b)]);
}
function requireLocal(baseURL: string | undefined) {
  if (baseURL !== 'http://127.0.0.1:3197') throw new Error('Isolated local Next.js server required');
  if (process.env.NEXT_PUBLIC_SUPABASE_URL !== 'https://example.test' || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY !== 'test-publishable-key') throw new Error('Fictitious configuration required');
  if (process.env.NEXT_PUBLIC_TOPOGRAPHY_DIAGNOSTICS !== '1') throw new Error('Diagnostic build required');
}

test('Topography real continua em movimento durante digitação e autenticação rejeitada', async ({ page, baseURL }, testInfo) => {
  requireLocal(baseURL);
  let requested = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const rejectedExternal: string[] = [];
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.continue();
    if (url.origin !== 'https://example.test') { rejectedExternal.push(url.origin); return route.abort(); }
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname !== '/auth/v1/token') return route.fulfill({ status: 200, headers, json: [] });
    requested = true;
    await held;
    return route.fulfill({ status: 401, headers, json: { message: 'Invalid API key', code: 'invalid_api_key' } });
  });
  try {
    await page.goto('/');
    const target = page.locator(stage);
    const canvas = page.locator(canvasSelector);
    await expect(target).toHaveAttribute('data-topography-status', expectedMode, { timeout: 30_000 });
    await expect(canvas).toHaveCSS('opacity', '1', { timeout: 10_000 });
    const idle = await nextReport(page);
    const original = await canvas.elementHandle(); if (!original) throw new Error('Canvas absent');
    // At 390px the graphic may scroll out of view while typing. Keep the canvas
    // in view while checking animation continuity; offscreen pause is tested separately.
    await canvas.scrollIntoViewIfNeeded();
    const imageA = await canvas.screenshot({ animations: 'allow' });
    await page.waitForTimeout(1400);
    const imageB = await canvas.screenshot({ animations: 'allow' });
    const changedPixels = await pixelsChanged(page, imageA, imageB);
    expect(changedPixels).toBeGreaterThan(0);
    // Real keyboard input. At narrow sizes the graphic may move out of view;
    // the requirement is continuity while visible, and recovery on return.
    await page.getByLabel('E-mail').pressSequentially('pessoa@example.test', { delay: 60 });
    await page.getByLabel('Senha', { exact: true }).pressSequentially('senha-ficticia-123', { delay: 60 });
    await canvas.scrollIntoViewIfNeeded();
    const typing = await nextReport(page, idle.frames);
    expect(typing.quality.fps).toBeGreaterThan(0);
    expect(await original.evaluate((element, selector) => element === document.querySelector(selector), canvasSelector)).toBe(true);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect.poll(() => requested).toBe(true);
    await canvas.scrollIntoViewIfNeeded();
    const pendingBefore = await nextReport(page, typing.frames);
    const pending = await nextReport(page, pendingBefore.frames);
    release();
    await expect(page.locator('p[role="alert"]')).toContainText('serviço de autenticação');
    await canvas.scrollIntoViewIfNeeded();
    const after = await nextReport(page, pending.frames);
    expect(await original.evaluate((element, selector) => element === document.querySelector(selector), canvasSelector)).toBe(true);
    expect(rejectedExternal).toEqual([]);
    expect(pageErrors).toEqual([]);
    await testInfo.attach('topography-evidence', { body: JSON.stringify({ mode: expectedMode, viewport: page.viewportSize(), changedPixels, idle, typing, pending, after, sameCanvas: true, pageErrors, rejectedExternal }), contentType: 'application/json' });
    await testInfo.attach('terrain-before', { body: imageA, contentType: 'image/png' });
    await testInfo.attach('terrain-after', { body: imageB, contentType: 'image/png' });
    await original.dispose();
  } finally { release(); }
});

test('preferência de movimento reduzido é respeitada', async ({ page, baseURL }) => {
  requireLocal(baseURL);
  await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator(canvasSelector)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator(stage)).toHaveAttribute('data-topography-status', expectedMode, { timeout: 30_000 });
  await nextReport(page);
});
