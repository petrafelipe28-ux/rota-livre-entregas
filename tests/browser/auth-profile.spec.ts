import { expect, test } from '@playwright/test';

// Exercise the real decorative canvas; do not disable motion to make login pass.
test.use({ reducedMotion: 'no-preference' });

for (const role of ['manager', 'driver'] as const) {
  test(`o perfil ${role} abre seu painel depois do login`, async ({ page }) => {
    const user = { id: '8ed70898-39ff-4f7c-98b9-144b84680323', aud: 'authenticated', role: 'authenticated', email: 'pessoa@example.test' };
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })}.c2lnbmF0dXJl`;
    const profile = { id: user.id, name: 'Pessoa de teste', role, active: true };
    let apiKey = '';
    await page.route('https://example.test/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Content-Range': '0-0/1' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname === '/auth/v1/token') {
        apiKey = request.headers().apikey;
        return route.fulfill({ status: 200, headers, json: { access_token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, user } });
      }
      if (url.pathname === '/rest/v1/profiles') return route.fulfill({ status: 200, headers, json: request.headers().accept?.includes('application/vnd.pgrst.object') ? profile : [profile] });
      return route.fulfill({ status: 200, headers, json: [] });
    });
    await page.goto('/');
    await page.getByLabel('E-mail').fill('pessoa@example.test');
    await page.getByLabel('Senha', { exact: true }).fill('senha-de-teste-123');
    await expect(page.locator('.auth-topography canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Entrar', exact: true })).toHaveCount(0);
    await expect(page.getByText(role === 'manager' ? 'Visão geral' : 'Minhas entregas').first()).toBeVisible();
    await expect(page.getByText('Login confirmado')).toHaveCount(0);
    expect(apiKey).toBe('test-publishable-key');
  });
}

test('falha na chave do serviço não é apresentada como senha inválida', async ({ page }) => {
  await page.route('https://example.test/auth/v1/token**', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    return route.fulfill({ status: 401, headers, json: { message: 'Invalid API key', code: 'invalid_api_key' } });
  });
  await page.goto('/');
  await page.getByLabel('E-mail').fill('pessoa@example.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-de-teste-123');
  await expect(page.locator('.auth-topography canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.locator('p[role="alert"]')).toContainText('serviço de autenticação');
  await expect(page.locator('.auth-topography canvas')).toBeVisible();
});
