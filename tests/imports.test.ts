import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseNfe,
  parseFile,
  previewRows,
  suggestMapping,
  importFields,
} from '../src/lib/imports';
import { Workbook } from 'exceljs';
import { spreadsheetValues } from '../src/lib/spreadsheet-values';
const raw = {
  Pedido: '123',
  Cliente: 'Mercado A',
  Endereço: 'Rua Exemplo, 10',
  CEP: '01001-000',
  Cidade: 'São Paulo',
  UF: 'SP',
  Volumes: '2',
  Peso: '3,5',
};
const xml = `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe${'1'.repeat(44)}"><ide><nNF>123</nNF><serie>1</serie></ide><dest><xNome>Cliente</xNome><enderDest><xLgr>Rua Destinatário</xLgr><nro>10</nro><CEP>01001000</CEP><xMun>São Paulo</xMun><UF>SP</UF></enderDest></dest><entrega><xLgr>Rua Entrega</xLgr><nro>20</nro><CEP>01002000</CEP><xMun>São Paulo</xMun><UF>SP</UF></entrega><transp><vol><qVol>2</qVol><pesoB>4.5</pesoB></vol><vol><qVol>3</qVol><pesoB>5</pesoB></vol></transp></infNFe></NFe></nfeProc>`;
test('CSV: mapeia, normaliza CEP, número decimal e sinaliza coordenadas ausentes', async () => {
  const file = new File(
    [
      'Pedido;Cliente;Endereço;CEP;Cidade;UF;Volumes;Peso\n123;Mercado A;Rua Exemplo, 10;01001-000;São Paulo;SP;2;3,5',
    ],
    'a.csv',
  );
  const rows = await parseFile(file);
  const result = previewRows(rows, suggestMapping(Object.keys(rows[0])))[0];
  assert.equal(result.errors.length, 0);
  assert.equal(result.row.postal_code, '01001000');
  assert.equal(result.row.weight, 3.5);
  assert.equal(result.row.lat, null);
  assert.ok(result.warnings.some((x) => x.includes('Sem coordenadas')));
});
test('Excel XLSX: lê primeira aba preservando identificadores textuais', async () => {
  const book = new Workbook();
  const sheet = book.addWorksheet('Entregas');
  sheet.addRow(Object.keys(raw));
  sheet.addRow(Object.values(raw));
  const file = new File([await book.xlsx.writeBuffer()], 'entregas.xlsx');
  const result = await parseFile(file);
  assert.deepEqual(result, [raw]);
});
test('Excel rejeita fórmulas em vez de executá-las ou confiar no cache', async () => {
  const book = new Workbook();
  const sheet = book.addWorksheet('Entregas');
  sheet.addRow(['Pedido']);
  sheet.addRow([{ formula: '1+1', result: 2 }]);
  await assert.rejects(
    parseFile(new File([await book.xlsx.writeBuffer()], 'a.xlsx')),
    /fórmulas/,
  );
});
test('XML NF-e prioriza entrega, soma volumes e preserva chave', () => {
  const row = parseNfe(xml);
  assert.equal(row.address, 'Rua Entrega, 20');
  assert.equal(row.volumes, '5');
  assert.equal(row.weight, '9.5');
  assert.equal(row.nfe_key, '1'.repeat(44));
  assert.equal(row.customer, 'Cliente');
  assert.equal(row.scheduled_date, '');
  const previews = previewRows([row], suggestMapping(Object.keys(row)));
  assert.equal(previews[0].errors.length, 0);
});
test('XML sem endereço específico usa destinatário e exige conferência', () => {
  const row = parseNfe(xml.replace(/<entrega>.*?<\/entrega>/, ''));
  assert.equal(row.address, 'Rua Destinatário, 10');
  assert.match(row.address_note, /conferência obrigatória/);
});
test('XML rejeita DTD, entidade e formato inválido', () => {
  assert.throws(
    () =>
      parseNfe(
        '<!DOCTYPE nfe [<!ENTITY x SYSTEM "file:///etc/passwd">]><nfe>&x;</nfe>',
      ),
    /inseguro/,
  );
  assert.throws(() => parseNfe('<NFe>'), /malformado/);
  assert.throws(() => parseNfe('<other/>'), /NF-e válida/);
});
test('prévia identifica duplicidades no lote e no banco', () => {
  const result = previewRows([raw, raw], suggestMapping(Object.keys(raw)));
  assert.equal(result[0].errors.length, 0);
  assert.match(result[1].errors.join(' '), /duplicidade/);
  const row = result[0].row;
  assert.match(
    previewRows([raw], suggestMapping(Object.keys(raw)), [row])[0].errors.join(
      ' ',
    ),
    /duplicidade/,
  );
});
test('entregas distintas podem compartilhar pedido e nota com referências próprias', () => {
  const rows = [
    { ...raw, 'Referência da entrega': 'Exp-001' },
    { ...raw, 'Referência da entrega': 'Exp-002' },
    { ...raw, 'Referência da entrega': 'exp-001' },
  ];
  const result = previewRows(rows, suggestMapping(Object.keys(rows[0])));
  assert.equal(result[0].errors.length, 0);
  assert.equal(result[1].errors.length, 0);
  assert.match(result[2].errors.join(' '), /duplicidade/);
});
test('CSV rejeita cabeçalho repetido e limites de linhas e colunas', async () => {
  await assert.rejects(
    parseFile(new File(['Pedido,Pedido\n1,2'], 'repetido.csv')),
    /repetidos/,
  );
  const columns = Array.from({ length: 61 }, (_, i) => 'Coluna' + i);
  await assert.rejects(
    parseFile(new File([columns.join(',') + '\n' + columns.join(',')], 'largura.csv')),
    /Cabeçalhos/,
  );
  const csv = (n: number) => new File([
    'Pedido,Cliente\n' + Array.from({ length: n }, (_, i) => `${i},Cliente`).join('\n'),
  ], 'entregas.csv');
  assert.equal((await parseFile(csv(1000))).length, 1000);
  await assert.rejects(parseFile(csv(1001)), /1\.000/);
});
test('XLSX rejeita um arquivo truncado antes da leitura', async () => {
  const book = new Workbook();
  book.addWorksheet('Entregas').addRow(['Pedido']);
  const contents = await book.xlsx.writeBuffer();
  await assert.rejects(parseFile(new File([contents.slice(0, 90)], 'truncado.xlsx')), /Estrutura XLSX inválida/);
});
test('exportação XLSX mantém texto e descarta estruturas de fórmula', async () => {
  const book = new Workbook();
  const sheet = book.addWorksheet('Entregas');
  sheet.columns = [{ key: 'client' }, { key: 'notes' }];
  sheet.addRow(spreadsheetValues({ client: '=1+2', notes: { formula: '1+2', result: 3 } }));
  const exported = new Workbook();
  await exported.xlsx.load(await book.xlsx.writeBuffer());
  assert.equal(exported.worksheets[0].getCell('A1').value, '=1+2');
  assert.equal(exported.worksheets[0].getCell('B1').value, null);
});
test('endereços, datas, números, chave e coordenadas inválidos são bloqueados', () => {
  const source = {
    ...raw,
    CEP: '12',
    UF: 'XX',
    Volumes: '-1',
    Peso: 'abc',
    Latitude: '500',
    Longitude: '0',
    'Data prevista': '31/02/2026',
    'Chave NF-e': '123',
  };
  const result = previewRows([source], suggestMapping(Object.keys(source)))[0];
  assert.ok(result.errors.length >= 7);
  assert.equal(result.row.nfe_key, '123');
});
test('dados fiscais e volumes ausentes não são inventados', () => {
  const row = parseNfe(xml.replace(/<transp>.*?<\/transp>/, ''));
  assert.equal(row.weight, '');
  assert.equal(row.volumes, '');
});
test('limites e formatos proibidos', async () => {
  await assert.rejects(
    parseFile(new File(['fake'], 'arquivo.pdf')),
    /não suportado/,
  );
  await assert.rejects(
    parseFile(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'a.xml')),
    /5 MB/,
  );
  assert.throws(
    () =>
      previewRows(
        Array.from({ length: 1001 }, () => raw),
        suggestMapping(Object.keys(raw)),
      ),
    /1.000/,
  );
  assert.equal(Object.keys(importFields).length, 18);
});
