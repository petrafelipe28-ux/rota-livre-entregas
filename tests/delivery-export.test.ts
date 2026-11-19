import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from 'exceljs';
import { seedDemo } from '../src/lib/demo';
import { exportCsv, exportRows, exportXlsx } from '../src/lib/delivery-export';
import { parseFile, previewRows, suggestMapping } from '../src/lib/imports';

test('CSV e Excel conservam CEP, chave e valores separados na reimportação', async () => {
  const demo = seedDemo();
  const delivery = {
    ...demo.deliveries[0], postal_code: '01001000', invoice_amount: 1250.90, order_amount: 1299,
    order_number: '000102', nfe_key: '0' + '1'.repeat(43), notes: '=1+2',
  };
  const rows = exportRows([delivery], demo.routes, demo.profiles);
  const csv = exportCsv(rows);
  assert.match(csv, /"'01001000"/);
  assert.match(csv, /"'=1\+2"/);
  assert.match(csv, /"1250,90";"1299,00"/);
  const xlsx = await exportXlsx(rows);
  const book = new Workbook();
  await book.xlsx.load(xlsx);
  const sheet = book.worksheets[0];
  assert.equal(sheet.getRow(2).getCell(16).value, '01001000');
  assert.equal(sheet.getRow(2).getCell(24).value, '=1+2');
  for (const file of [new File([csv], 'entregas.csv'), new File([xlsx], 'entregas.xlsx')]) {
    const raw = await parseFile(file);
    const [result] = previewRows(raw, suggestMapping(Object.keys(raw[0])));
    assert.deepEqual(result.errors, []);
    assert.equal(result.row.postal_code, '01001000');
    assert.equal(result.row.order_number, '000102');
    assert.equal(result.row.nfe_key, delivery.nfe_key);
    assert.equal(result.row.invoice_amount, 1250.90);
    assert.equal(result.row.order_amount, 1299);
    assert.equal(result.row.notes, '=1+2');
    assert.match(previewRows(raw, suggestMapping(Object.keys(raw[0])), [delivery])[0].errors.join(' '), /duplicidade/);
  }
});

test('exportação aplica os filtros e exclui entregas sem rota da seleção autorizada', () => {
  const { deliveries, routes, profiles } = seedDemo();
  const route = routes[0];
  const rows = exportRows(deliveries, [route], profiles, {
    driver: route.driver_id, route: route.id, region: route.region, date: route.planned_date,
    from: route.planned_date, to: route.planned_date, status: 'pending',
  });
  assert.equal(rows.length, 6);
  assert.ok(rows.every((row) => row.route_id === route.id));
  assert.deepEqual(exportRows(deliveries, [route], profiles, { status: 'failed' }), []);
  const distributed = { ...deliveries[0], coverage_region: 'Cobertura Centro' };
  assert.equal(exportRows([distributed], [route], profiles, { region: 'Cobertura Centro' })[0].region, 'Cobertura Centro');
  assert.deepEqual(exportRows([distributed], [route], profiles, { region: route.region }), []);
});

test('a importação conserva zeros de uma máscara explícita do Excel e mantém o XML de origem', async () => {
  const book = new Workbook();
  const sheet = book.addWorksheet('Entregas');
  sheet.addRow(['CEP']);
  sheet.getCell('A2').value = 1001000;
  sheet.getCell('A2').numFmt = '00000000';
  assert.deepEqual(await parseFile(new File([await book.xlsx.writeBuffer()], 'enderecos.xlsx')), [{ CEP: '01001000' }]);

  const xml = '<NFe><infNFe Id="NFe0001"><infAdic><infCpl>Informação adicional</infCpl></infAdic></infNFe></NFe>';
  let original: string | undefined;
  const [row] = await parseFile(new File([xml], 'nota.xml'), (contents) => { original = contents; });
  assert.equal(row.nfe_key, '0001');
  assert.equal(original, xml);
});
