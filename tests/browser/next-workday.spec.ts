import { expect, test } from '@playwright/test';

test('gestor abre transferência no próprio Guarulhos e consulta prévia', async ({ page }) => {
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  await page.getByRole('button', { name: 'Transferir entregas para o próximo dia' }).click();
  const transfer = page.getByRole('button', {
    name: 'Mover entregas para o próximo dia de trabalho',
  });
  await expect(transfer).toBeEnabled();
  await transfer.click();
  await expect(page.getByRole('heading', {
    name: 'Transferir para o próximo dia de trabalho',
  })).toBeVisible();
  await page.getByRole('checkbox', { name: /Papelaria Nova Página|Café da Praça|Mercado Primavera|Farmácia Horizonte/ }).first().check();
  await page.getByRole('button', { name: 'Consultar prévia financeira' }).click();
  await expect(page.getByText('Próximo dia de trabalho:')).toBeVisible();
  await expect(page.getByText('Total projetado:')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Controles da demonstração' })).toContainText('Dados fictícios');
});
