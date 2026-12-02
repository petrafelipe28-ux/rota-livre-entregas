import { test, expect } from '@playwright/test';

test('piloto Guarulhos explica por que as novas funções não aparecem e abre a demo correta', async ({ page }) => {
  await page.goto('/demo?mapa=guarulhos');
  await expect(page.getByRole('region', { name: 'Acessar funcionalidades novas' })).toBeVisible();
  await expect(page.getByText('Você está no piloto de Guarulhos, somente para consulta.', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Abrir transferência e importação' }).click();
  await expect(page).toHaveURL(/\/demo\/transferencia/);
  await expect(page.getByRole('button', { name: 'Testar próximo dia de trabalho' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Testar importação CEP + motorista' })).toBeVisible();
});

test('atalhos da demo abrem a rota planejada e a planilha diretamente', async ({ page }) => {
  await page.goto('/demo/transferencia');
  await page.getByRole('button', { name: 'Testar próximo dia de trabalho' }).click();
  await expect(page.getByText('Rota em preparação', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', {
    name: 'Mover para a 1ª saída do próximo dia de trabalho',
  })).toBeVisible();

  await page.getByRole('button', { name: 'Testar importação CEP + motorista' }).click();
  await expect(page.getByRole('heading', { name: 'CEP + motorista' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar modelo CSV' })).toBeVisible();
});
