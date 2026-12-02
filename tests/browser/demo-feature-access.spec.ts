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
  await expect(page.getByRole('button', { name: 'Mover entregas para o próximo dia de trabalho' })).toBeVisible();
  await expect(page.getByRole('button', {
    name: 'Mover entregas para o próximo dia de trabalho',
  })).toBeVisible();

  await page.getByRole('button', { name: 'Testar importação CEP + motorista' }).click();
  await expect(page.getByRole('heading', { name: 'CEP + motorista' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar modelo CSV' })).toBeVisible();
});


test('cria primeira saída do próximo dia sem selecionar entregas e impede duplicata', async ({ page }) => {
  await page.goto('/demo/transferencia');
  await page.getByRole('button', { name: 'Criar 1ª saída do próximo dia de trabalho' }).first().click();
  await expect(page.getByRole('heading', { name: 'Criar a 1ª saída do próximo dia' })).toBeVisible();
  await expect(page.getByText('Data de destino:')).toBeVisible();
  await expect(page.getByText('Não existe outra primeira saída nessa data.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar e criar 1ª saída' })).toBeDisabled();
  await page.getByRole('checkbox', {
    name: 'Confirmo a criação da 1ª saída para esta data e este motorista.',
  }).check();
  await page.getByRole('button', { name: 'Confirmar e criar 1ª saída' }).click();
  await expect(page.getByText(/1ª saída criada para/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Criar 1ª saída do próximo dia de trabalho' }).first().click();
  await expect(page.getByText(/Nenhuma rota duplicada será criada/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar e criar 1ª saída' })).toHaveCount(0);
});
