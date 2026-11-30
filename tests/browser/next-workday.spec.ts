import { expect, test } from '@playwright/test';

test('gestor pode abrir a demonstração de transferência e consultar a prévia', async ({ page }) => {
  await page.goto('/demo/transferencia');
  await expect(page).toHaveURL(/\/demo\/transferencia/);
  const menu = page.getByRole('button', { name: 'Abrir menu' });
  if (await menu.isVisible()) await menu.click();
  await page.locator('.sidebar').getByRole('button', { name: /Rotas de entrega/ }).click();
  await expect(page.getByRole('heading', { name: 'Motoristas da operação' })).toBeVisible();

  await page.getByRole('button', { name: /Ver entregas no mapa de Ana Lima/ }).click();
  const routeSelector = page.getByLabel('Consultar rota vinculada');
  await expect(routeSelector).toBeVisible();

  const draftId = await routeSelector.locator('option').filter({
    hasText: 'Rota em preparação',
  }).getAttribute('value');
  expect(draftId).toBeTruthy();
  await routeSelector.selectOption(draftId!);

  const transfer = page.getByRole('button', {
    name: 'Mover para a 1ª saída do próximo dia de trabalho',
  });
  await expect(transfer).toBeEnabled();
  await transfer.click();
  await expect(page.getByRole('heading', {
    name: 'Transferir para o próximo dia de trabalho',
  })).toBeVisible();

  await page.getByRole('checkbox', { name: /Mercado Primavera/ }).check();
  await page.getByRole('button', { name: 'Consultar prévia financeira' }).click();

  await expect(page.getByText('Próximo dia de trabalho:')).toBeVisible();
  await expect(page.getByText('Total projetado:')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar transferência' })).toBeDisabled();

  // Demo must remain fictitious and contain no production credentials.
  await expect(page.getByRole('region', { name: 'Controles da demonstração' })).toContainText('Dados fictícios');
});
