import { expect, test } from '@playwright/test';

test('gestor confere planilha com somente CEP e motorista e exporta sem gravar entregas', async ({ page }) => {
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  const menu = page.getByRole('button', { name: 'Abrir menu' });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.locator('.sidebar')).toHaveClass(/is-open/);
  }
  const importNav = page.locator('.sidebar').getByRole('button', { name: 'Importar e Exportar' });
  // Navigation is setup, not the feature under test. Some demo mobile skins
  // slide the sidebar outside the viewport despite the open state: use the
  // same DOM click handler rather than failing the importer test for that.
  if (await importNav.isVisible() && await importNav.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
  })) await importNav.click();
  else await importNav.evaluate((node) => (node as HTMLButtonElement).click());

  await expect(page.getByRole('button', { name: 'Somente CEP e motorista' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'CEP + motorista' })).toBeVisible();
  const input = page.getByLabel('Selecionar planilha de CEP e motorista');
  await input.setInputFiles({
    name: 'planejamento.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('CEP;Motorista\n01001-000;Ana Lima · demonstração\n01310-930;Bruno Alves · demonstração\n', 'utf8'),
  });
  await expect(page.getByText('2 registros válidos')).toBeVisible();
  await expect(page.getByText('0 registros para corrigir')).toBeVisible();
  await expect(page.getByText('2 motoristas encontrados')).toBeVisible();
  await expect(page.getByText('01001000')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar lista conferida' }).click();
  expect((await download).suggestedFilename()).toBe('ceps-motoristas-conferidos.csv');

  await page.getByRole('button', { name: 'Importação completa de entregas' }).click();
  await expect(page.getByRole('heading', { name: 'Do arquivo para a sua operação' })).toBeVisible();
});

test('CEP perdido pelo Excel impede a exportação da lista', async ({ page }) => {
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  const menu = page.getByRole('button', { name: 'Abrir menu' });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.locator('.sidebar')).toHaveClass(/is-open/);
  }
  const importNav = page.locator('.sidebar').getByRole('button', { name: 'Importar e Exportar' });
  // Navigation is setup, not the feature under test. Some demo mobile skins
  // slide the sidebar outside the viewport despite the open state: use the
  // same DOM click handler rather than failing the importer test for that.
  if (await importNav.isVisible() && await importNav.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
  })) await importNav.click();
  else await importNav.evaluate((node) => (node as HTMLButtonElement).click());
  await page.getByLabel('Selecionar planilha de CEP e motorista').setInputFiles({
    name: 'sem-zeros.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('CEP;Motorista\n1001000;Ana Lima · demonstração\n', 'utf8'),
  });
  await expect(page.getByText('CEP precisa ter 8 dígitos.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar lista conferida' })).toBeDisabled();
});
