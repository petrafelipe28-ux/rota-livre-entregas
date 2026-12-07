import { expect, test } from '@playwright/test';
import { Workbook } from 'exceljs';

test('arquivo ROTA.xlsx original é reconhecido na interface', async ({page}) => {
  const path=process.env.ROTAS_ORIGINAL_WORKBOOK;
  test.skip(!path,'Planilha original não fornecida para este teste.');
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  const menu=page.getByRole('button',{name:'Abrir menu'});if(await menu.isVisible()) await menu.click();
  await page.locator('.sidebar').getByRole('button',{name:'Importar e Exportar'}).evaluate(node=>(node as HTMLButtonElement).click());
  await page.getByLabel('Selecionar planilha de CEP e motorista').setInputFiles(path!);
  await expect(page.getByText('9050 CEPs ou linhas inválidas após consolidar duplicidades')).toBeVisible();
  await expect(page.getByText('Abas ROTA e MOTORISTAS cruzadas.',{exact:false})).toBeVisible();
});

test('gestor confere as abas ROTA e MOTORISTAS sem substituir nomes ou duplicar CEPs', async ({page}) => {
  const book=new Workbook();
  const routes=book.addWorksheet('ROTA');routes.addRow(['Cep','Nº']);
  routes.addRow([1001000,1]);routes.addRow(['01001-000',1]);routes.addRow(['01001001','RISCO']);
  const people=book.addWorksheet('MOTORISTAS');people.addRow(['ROTA','MOTORISTA','MOTORISTA']);people.addRow([1,'Primeiro motorista','Segundo motorista']);
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  const menu=page.getByRole('button',{name:'Abrir menu'});if(await menu.isVisible()) await menu.click();
  await page.locator('.sidebar').getByRole('button',{name:'Importar e Exportar'}).evaluate(node=>(node as HTMLButtonElement).click());
  await page.getByLabel('Selecionar planilha de CEP e motorista').setInputFiles({name:'ROTA.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(await book.xlsx.writeBuffer())});
  await expect(page.getByText('2 CEPs ou linhas inválidas após consolidar duplicidades')).toBeVisible();
  await expect(page.getByRole('cell',{name:'Primeiro motorista'})).toBeVisible();
  await expect(page.getByRole('cell',{name:'Segundo motorista'})).toBeVisible();
  await expect(page.getByText('RISCO: sem atribuição automática')).toBeVisible();
  await expect(page.getByText('3 linhas lidas')).toBeVisible();
  await expect(page.getByText('1 linhas repetidas')).toBeVisible();
  await expect(page.getByRole('checkbox',{name:/Confirmo a consolidação/})).not.toBeChecked();
  await expect(page.getByRole('button',{name:'Salvar planejamento pendente'})).toHaveCount(0);
});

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
