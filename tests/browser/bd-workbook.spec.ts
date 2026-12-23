import { expect, test } from '@playwright/test';
import { Workbook } from 'exceljs';

test('modelo B.D abre 220 pedidos, preserva colunas e permite paginar rascunho', async ({ page }) => {
  const book = new Workbook();
  const sheet = book.addWorksheet('B.D');
  sheet.addRow(['PEDIDO', 'NOME', 'VALOR', 'CEP', 'ROTA', 'DATA DE CAPTAÇÃO']);
  for (let i = 0; i < 220; i++) {
    sheet.addRow([548000000 + i, 'Cliente fictício ' + i, 100.50 + i,
      '07172-200RUA EXEMPLO ' + i, (i % 14) + 1, '18/12/2026']);
  }
  await page.goto('/demo?mapa=guarulhos');
  await page.getByLabel('Alternar perfil demonstrativo').selectOption('demo-manager');
  const nav = page.locator('.sidebar').getByRole('button', { name: 'Importar e Exportar' });
  await nav.evaluate(node => (node as HTMLButtonElement).click());
  await page.getByRole('button', { name: 'Importação completa de entregas' }).click();
  await expect(page.getByRole('heading', { name: 'Importação de pedidos · Modelo B.D' })).toBeVisible();
  await page.getByLabel('Selecionar planilha B.D').setInputFiles({
    name: 'B.D.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await expect(page.getByText(/220 pedidos · 0 linha/)).toBeVisible();
  await expect(page.locator('.import-page tbody tr')).toHaveCount(25);
  await expect(page.getByText('07172200', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar planilha pendente' })).toBeDisabled();
  await page.getByRole('button', { name: 'Próxima' }).click();
  await expect(page.getByText('Página 2 de 9')).toBeVisible();
  await page.getByRole('tab', { name: 'Planilhas salvas' }).click();
  await expect(page.getByText('Nenhuma planilha B.D salva.')).toBeVisible();
});
