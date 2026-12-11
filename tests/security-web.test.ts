import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { PATCH, POST } from '../src/app/api/drivers/route';
import { proxy } from '../src/proxy';

test('API limita solicitações e só usa a chave de serviço após autorização e cota', async (t) => {
  const settings = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://supabase.example.invalid',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-public-key',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'fake-publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: 'fake-server-secret',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let expectedPublicKey = settings.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  let sessionValid = true;
  let allowed = true;
  let quota = true;
  let changed = 'ok';
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    assert.equal(url.hostname, 'supabase.example.invalid');
    requests.push(url.pathname);
    if (url.pathname !== '/auth/v1/admin/users') {
      assert.equal(headers.get('apikey'), expectedPublicKey);
    }
    if (url.pathname === '/auth/v1/user') {
      if (!sessionValid) return Response.json({ message: 'private-debug' }, { status: 401 });
      return Response.json({ id: '9fd2b31f-65b2-4d18-a62d-0c184daa7241' });
    }
    if (url.pathname.endsWith('/is_manager')) return Response.json(allowed);
    if (url.pathname.endsWith('/reserve_driver_admin_action')) return Response.json(quota);
    if (url.pathname.endsWith('/set_driver_active')) {
      return Response.json(changed);
    }
    if (url.pathname === '/auth/v1/admin/users') {
      assert.equal(headers.get('apikey'), settings.SUPABASE_SERVICE_ROLE_KEY);
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.user_metadata, { name: 'Pessoa Teste' });
      return Response.json({ id: '9fd2b31f-65b2-4d18-a62d-0c184daa7242' });
    }
    throw new Error('Chamada inesperada no teste local');
  });

  const input = JSON.stringify({ name: 'Pessoa Teste', email: 'rota@example.invalid', password: 'abc123XYZ789' });
  const request = (
    body: BodyInit,
    method = 'POST',
    authorization = 'Bearer fake.token.signature',
    extra: Record<string, string> = {},
  ) => new Request('https://app.example.invalid/api/drivers', {
    body,
    method,
    headers: { authorization, 'Content-Type': 'application/json', ...extra },
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  });

  assert.equal((await POST(request(input, 'POST', ''))).status, 401);
  assert.equal(requests.length, 0);
  sessionValid = false;
  const expired = await POST(request(input));
  assert.equal(expired.status, 401);
  assert.doesNotMatch(await expired.text(), /private-debug/);
  sessionValid = true;
  allowed = false;
  assert.equal((await POST(request(input))).status, 403);
  assert.ok(!requests.includes('/auth/v1/admin/users'));
  allowed = true;
  assert.equal((await POST(request('{'))).status, 400);
  assert.equal((await POST(request(input, 'POST', 'Bearer fake.token.signature', { 'content-type': 'text/plain' }))).status, 415);
  assert.equal((await PATCH(request(' '.repeat(4100), 'PATCH'))).status, 413);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(2048));
      controller.enqueue(new Uint8Array(2049));
      controller.close();
    },
  });
  assert.equal((await POST(request(stream))).status, 413);
  assert.equal((await POST(request(JSON.stringify({
    ...JSON.parse(input),
    role: 'manager',
  })))).status, 400);
  assert.equal((await POST(request(JSON.stringify({ ...JSON.parse(input), password: 'abc123XYZ78' })))).status, 400);
  assert.ok(!requests.includes('/auth/v1/admin/users'));
  quota = false;
  const limited = await POST(request(input));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.ok(!requests.includes('/auth/v1/admin/users'));
  quota = true;
  const created = await POST(request(input));
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('Cache-Control'), 'no-store');
  const activation = JSON.stringify({ id: '9fd2b31f-65b2-4d18-a62d-0c184daa7242', active: true });
  assert.equal((await PATCH(request(activation, 'PATCH'))).status, 200);
  changed = 'not_found';
  assert.equal((await PATCH(request(activation, 'PATCH'))).status, 404);

  // Exercise the legacy fallback independently of inherited CI environment.
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  expectedPublicKey = settings.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  changed = 'ok';
  assert.equal((await PATCH(request(activation, 'PATCH'))).status, 200);
});

test('CSP troca o nonce e isola a demonstração do Supabase', (t) => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const tiles = process.env.NEXT_PUBLIC_MAP_TILES_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.invalid';
  process.env.NEXT_PUBLIC_MAP_TILES_URL = 'https://maps.example.invalid/{z}/{x}/{y}.png';
  t.after(() => {
    if (url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = url;
    if (tiles === undefined) delete process.env.NEXT_PUBLIC_MAP_TILES_URL;
    else process.env.NEXT_PUBLIC_MAP_TILES_URL = tiles;
  });
  const res = (path: string) => proxy(new NextRequest('https://app.example.invalid' + path));
  const policy = (path: string) => res(path).headers.get('Content-Security-Policy') ?? '';
  const demo = policy('/demo');
  assert.match(demo, /connect-src 'none'/);
  assert.match(demo, /script-src .*'nonce-[^']+'/);
  assert.doesNotMatch(demo, /unsafe-eval|supabase\.example|maps\.example/);
  assert.notEqual(demo, policy('/demo'));
  assert.doesNotMatch(policy('/demo/funcionalidades'), /supabase\.example/);
  assert.match(policy('/'), /connect-src 'self' https:\/\/supabase\.example\.invalid/);
  assert.match(policy('/'), /img-src [^;]+https:\/\/maps\.example\.invalid/);
  assert.equal(res('/').headers.get('Cache-Control'), 'private, no-store');
});
