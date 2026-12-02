import { test, expect } from '@playwright/test';

async function openManager(page: import('@playwright/test').Page) {
  await page.goto('/demo?mapa=guarulhos');
  const profile = page.getByLabel('Alternar perfil demonstrativo');
  await profile.selectOption('demo-manager');
  await expect(page.getByRole('region', { name: 'Acessar funcionalidades novas' })).toBeVisible();
}

test('Guarulhos apresenta os três botões na MESMA tela, sem link a outra demo', async ({ page }) => {
  await openManager(page);
  await expect(page.getByRole('button', { name: 'Criar 1ª saída do próximo dia de trabalho' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Transferir entregas para o próximo dia' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Testar importação CEP + motorista' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrir transferência e importação' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/demo\?mapa=guarulhos/);
});

test('na mesma demo, cria a primeira saída, persiste ao recarregar e recusa duplicata', async ({ page }) => {
  await openManager(page);
  await page.getByRole('button', { name: 'Criar 1ª saída do próximo dia de trabalho' }).first().click();
  await expect(page.getByRole('heading', { name: 'Criar a 1ª saída do próximo dia' })).toBeVisible();
  await expect(page.getByText('Data de destino:')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar e criar 1ª saída' })).toBeDisabled();
  await page.getByRole('checkbox', { name: /Confirmo a criação da 1ª saída/ }).check();
  await page.getByRole('button', { name: 'Confirmar e criar 1ª saída' }).click();
  await expect(page.getByText(/1ª saída criada para/).first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Criar 1ª saída do próximo dia de trabalho' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Criar 1ª saída do próximo dia de trabalho' }).first().click();
  await expect(page.getByText(/Nenhuma rota duplicada será criada/)).toBeVisible();
});

test('na mesma demo, chega ao botão de transferência e à importação de CEP', async ({ page }) => {
  await openManager(page);
  await page.getByRole('button', { name: 'Transferir entregas para o próximo dia' }).click();
  await expect(page.getByRole('button', { name: 'Mover entregas para o próximo dia de trabalho' })).toBeVisible();
  await page.getByRole('button', { name: 'Testar importação CEP + motorista' }).click();
  await expect(page.getByRole('heading', { name: 'CEP + motorista' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar modelo CSV' })).toBeVisible();
});

test('link antigo da demo converge para Guarulhos em vez de abrir outra tela', async ({ page }) => {
  await page.goto('/demo/transferencia');
  await expect(page).toHaveURL(/\/demo\?mapa=guarulhos/);
});
