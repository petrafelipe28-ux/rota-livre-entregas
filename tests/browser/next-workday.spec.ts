import { expect, test } from '@playwright/test';

test('gestor revisa a próxima rota na Agenda V2 sem gravar antes de confirmar', async ({ page }) => {
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  await expect(page.getByRole('region', { name: 'Acessar funcionalidades novas' })).toBeVisible();
  const sidebar = page.locator('#main-sidebar');
  const menu = page.locator('button.mobile-menu');
  if ((page.viewportSize()?.width ?? 1440) <= 760) {
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(sidebar).toHaveClass(/is-open/);
  }
  const routes = sidebar.getByRole('button', { name: /Rotas de entrega/ });
  await expect(routes).toBeInViewport();
  await routes.click();
  await page.locator('.operation-driver-card').filter({ hasText: 'Ana Lima' }).click();
  const agenda = page.getByRole('region', { name: 'Agenda do motorista' });
  await expect(agenda).toBeVisible();
  const third = agenda.getByRole('checkbox', { name: /Café da Praça/ });
  await expect(third).toBeChecked();
  await expect(third).toBeDisabled();
  await agenda.getByRole('checkbox', { name: /Papelaria Nova Página/ }).check();
  await expect(agenda.getByText('Próxima rota:')).toBeVisible();
  await expect(agenda.getByText('Total de entregas selecionadas:')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Valores da saída' })).toBeVisible();
  await expect(agenda.getByRole('button', { name: 'Criar rota do próximo dia' })).toBeEnabled();
  const before = await page.evaluate(() => localStorage.getItem('rota-livre:guarulhos:v2:simulacao'));
  await agenda.getByRole('button', { name: 'Criar rota do próximo dia' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Confirmar criação da rota' })).toBeVisible();
  await expect(dialog).toContainText('Papelaria Nova Página');
  await expect(dialog).toContainText('Café da Praça');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('rota-livre:guarulhos:v2:simulacao'))).toBe(before);
  await expect(page.getByRole('region', { name: 'Controles da demonstração' })).toContainText('Dados fictícios');
});
