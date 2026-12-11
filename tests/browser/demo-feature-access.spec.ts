import { test, expect, type Page } from '@playwright/test';

async function openManager(page: Page) {
  await page.goto('/demo?mapa=guarulhos');
  const profile = page.getByLabel('Alternar perfil demonstrativo');
  await profile.selectOption('demo-manager');
  await expect(page.getByRole('region', { name: 'Acessar funcionalidades novas' })).toBeVisible();
}

async function openAgenda(page: Page) {
  const menu = page.getByRole('button', { name: 'Abrir menu' });
  if (await menu.isVisible()) await menu.click();
  await page.locator('.sidebar').getByRole('button', { name: /Rotas de entrega/ }).click();
  await page.locator('.operation-driver-card').filter({ hasText: 'Ana Lima' }).click();
  const agenda = page.getByRole('region', { name: 'Agenda do motorista' });
  await expect(agenda).toBeVisible();
  return agenda;
}

test('Guarulhos apresenta os atalhos atuais, sem link a outra demo', async ({ page }) => {
  await openManager(page);
  await expect(page.getByRole('button', { name: 'Abrir rota do motorista' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Testar importação CEP + motorista' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrir transferência e importação' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/demo\?mapa=guarulhos/);
  await page.getByRole('button', { name: 'Abrir rota do motorista' }).click();
  await expect(page.getByRole('region', { name: 'Consulta da rota vinculada' })).toBeVisible();
});

test('Agenda V2 cria a rota, persiste ao recarregar e recusa duplicata', async ({ page }) => {
  await openManager(page);
  let agenda = await openAgenda(page);
  const origin = await page.getByLabel('Data e saída').inputValue();
  const third = agenda.getByRole('checkbox', { name: /Café da Praça/ });
  await expect(third).toBeChecked();
  await expect(third).toBeDisabled();
  await expect(agenda.getByRole('button', { name: 'Criar rota do próximo dia' })).toBeEnabled();
  await agenda.getByRole('button', { name: 'Criar rota do próximo dia' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Confirmar criação da rota' })).toBeVisible();
  await expect(dialog).toContainText('Café da Praça');
  await dialog.getByRole('button', { name: 'Confirmar criação' }).click();
  await expect(page.getByText('Rota do próximo dia criada.', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Alternar perfil demonstrativo')).toHaveValue('demo-manager');
  agenda = await openAgenda(page);
  await page.getByLabel('Data e saída').selectOption(origin);
  await expect(agenda.getByRole('checkbox', { name: /Café da Praça/ })).toHaveCount(0);
  await agenda.getByRole('checkbox', { name: /Papelaria Nova Página/ }).check();
  await expect(agenda.getByRole('button', { name: 'Criar rota do próximo dia' })).toBeEnabled();
  await agenda.getByRole('button', { name: 'Criar rota do próximo dia' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar criação' }).click();
  await expect(agenda.getByRole('alert')).toContainText('Já existe primeira saída para este dia.');
});

test('na mesma demo, chega à Agenda V2 e à importação de CEP', async ({ page }) => {
  await openManager(page);
  const agenda = await openAgenda(page);
  await expect(agenda.getByRole('button', { name: 'Criar rota do próximo dia' })).toBeVisible();
  await page.getByRole('button', { name: 'Testar importação CEP + motorista' }).click();
  await expect(page.getByRole('heading', { name: 'Central de Gestão Territorial' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar modelo CSV' })).toBeVisible();
});

test('link antigo da demo converge para Guarulhos em vez de abrir outra tela', async ({ page }) => {
  await page.goto('/demo/transferencia');
  await expect(page).toHaveURL(/\/demo\?mapa=guarulhos/);
});
