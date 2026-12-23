import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bdHeaders, isBdWorkbook, parseBdWorkbook } from '../src/lib/bd-workbook';

const row = {
  PEDIDO: '548040979',
  NOME: 'Cliente ilustrativo',
  VALOR: '5703.06',
  CEP: '07172-200RUA EXEMPLO NÚMERO 290',
  ROTA: '3',
  'DATA DE CAPTAÇÃO': '18/12/2026',
};

test('modelo B.D respeita exatamente as seis colunas da planilha', () => {
  assert.deepEqual([...bdHeaders],
    ['PEDIDO', 'NOME', 'VALOR', 'CEP', 'ROTA', 'DATA DE CAPTAÇÃO']);
  assert.equal(isBdWorkbook([row]), true);
  assert.equal(isBdWorkbook([{...row, 'DATA DE CAPTAÇÃO': undefined} as unknown as typeof row]), true);
  assert.equal(isBdWorkbook([{...row, 'OUTRA': 'texto'}]), true);
  assert.equal(isBdWorkbook([{ PEDIDO: '42' }]), false);
});

test('separa somente o CEP inicial sem inventar bairro, número ou data prevista', () => {
  const [item] = parseBdWorkbook([row]);
  assert.equal(item.line, 2);
  assert.equal(item.pedido, '548040979');
  assert.equal(item.cep, '07172200');
  assert.equal(item.endereco_original, 'RUA EXEMPLO NÚMERO 290');
  assert.equal(item.rota, '3');
  assert.equal(item.valor, 5703.06);
  assert.equal(item.data_captacao, '18/12/2026');
  assert.deepEqual(item.issues, []);
  assert.equal(Object.hasOwn(item, 'scheduled_date'), false);
});

test('valor brasileiro, pedido sem dados e CEP inválido ficam em rascunho com aviso', () => {
  const rows = parseBdWorkbook([
    { ...row, VALOR: 'R$ 1.234,56' },
    { ...row, PEDIDO: '', NOME: '', VALOR: 'erro', CEP: 'sem cep', ROTA: '' },
  ]);
  assert.equal(rows[0].valor, 1234.56);
  assert.equal(rows[1].valor, null);
  assert.match(rows[1].issues.join('; '), /Pedido ausente/);
  assert.match(rows[1].issues.join('; '), /CEP inválido/);
});

test('pedidos repetidos são sinalizados e não se excluem automaticamente', () => {
  const rows = parseBdWorkbook([row, row]);
  assert.equal(rows.length, 2);
  assert.match(rows[1].issues.join(' '), /repetido/);
});

test('220 linhas B.D são reconhecidas, sem extrapolar o limite de 1000', () => {
  const rows = parseBdWorkbook(Array.from({length: 220}, (_,i) => ({
    ...row, PEDIDO: String(548000000+i), ROTA: String((i%14)+1),
  })));
  assert.equal(rows.length, 220);
  assert.equal(rows.filter(r=>r.issues.length).length, 0);
  assert.throws(() => parseBdWorkbook(Array.from({length: 1001},()=>row)), /1\.000/);
});
