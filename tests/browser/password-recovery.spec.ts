import { test, expect } from '@playwright/test';

test('solicita recuperação com retorno para o domínio de produção', async ({ page }) => {
  let redirect = '';
  await page.route('https://example.test/auth/v1/recover**', async route => {
    redirect = new URL(route.request().url()).searchParams.get('redirect_to') ?? '';
    await route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, json: {} });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Esqueceu sua senha?' }).click();
  await page.getByLabel('E-mail').fill('pessoa@example.test');
  await page.getByRole('button', { name: 'Enviar link de recuperação' }).click();
  await expect(page.getByRole('status')).toContainText('Se houver uma conta');
  expect(redirect).toBe('https://petra-cd-rotas.vercel.app/redefinir-senha');
});

test('link expirado não exibe formulário de troca de senha', async ({ page }) => {
  await page.goto('/redefinir-senha#error=access_denied&error_code=otp_expired');
  await expect(page.locator('p[role="alert"]')).toContainText('inválido');
  await expect(page.getByLabel('Nova senha')).toHaveCount(0);
  await expect(page).not.toHaveURL(/otp_expired/);
});

test('sessão de recuperação permite definir uma senha e encerra a sessão', async ({ page }) => {
  const user = { id: '8ed70898-39ff-4f7c-98b9-144b84680323', aud: 'authenticated', role: 'authenticated', email: 'pessoa@example.test' };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })}.signature`;
  let updated = false;
  await page.route('https://example.test/auth/v1/**', async route => {
    const request = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS', 'Access-Control-Allow-Headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.url().includes('/user')) {
      if (request.method() === 'PUT') updated = request.postDataJSON().password === 'senha-de-teste-123';
      return route.fulfill({ status: 200, headers, json: user });
    }
    return route.fulfill({ status: 200, headers, json: {} });
  });
  await page.goto(`/redefinir-senha#access_token=${token}&refresh_token=test-refresh&expires_in=3600&token_type=bearer&type=recovery`);
  await page.getByLabel('Nova senha', { exact: true }).fill('senha-de-teste-123');
  await page.getByLabel('Confirmar nova senha').fill('senha-de-teste-123');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByRole('status')).toContainText('Senha alterada');
  expect(updated).toBe(true);
});
