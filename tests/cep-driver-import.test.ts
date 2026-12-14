import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from 'exceljs';
import { parseFile } from '../src/lib/imports';
import {
  cepDriverCsv,
  cepDriverTemplateCsv,
  reviewCepDriverRows,
  readCepDriverFile,
  suggestCepDriverMapping,
  summarizeRouteWorkbook,
} from '../src/lib/cep-driver-import';

const drivers = [
  { id: 'ana-id', name: 'Ana Lima', role: 'driver' as const, active: true },
  { id: 'joao-id', name: 'João Silva', role: 'driver' as const, active: true },
  { id: 'inactive-id', name: 'Pedro Souza', role: 'driver' as const, active: false },
  { id: 'mgr-id', name: 'Marina Silva', role: 'manager' as const, active: true },
];

test('two-column CSV imports CEP and driver without any delivery details', async () => {
  const file = new File(['CEP;Nome do Motorista\n01001-000;ana lima\n01310930;Joao Silva\n'],
    'rotas-simplificadas.csv');
  const rows = await parseFile(file);
  const mapping = suggestCepDriverMapping(Object.keys(rows[0]));
  assert.deepEqual(mapping, { cep: 'CEP', driver: 'Nome do Motorista' });
  const review = reviewCepDriverRows(rows, mapping, drivers);
  assert.equal(review.length, 2);
  assert.deepEqual(review.map((r) => r.cep), ['01001000', '01310930']);
  assert.deepEqual(review.map((r) => r.driverId), ['ana-id', 'joao-id']);
  assert.ok(review.every((r) => r.errors.length === 0));
  assert.ok(cepDriverCsv(review).includes('"01001000";"Ana Lima"'));
});

test('XLSX can read just CEP and motorista without order/customer/address', async () => {
  const book = new Workbook();
  const sheet = book.addWorksheet('Planejamento');
  sheet.addRow(['CEP', 'Motorista']);
  sheet.addRow(['06093-000', 'Ana Lima']);
  const file = new File([await book.xlsx.writeBuffer()], 'planejamento.xlsx');
  const rows = await parseFile(file);
  const preview = reviewCepDriverRows(rows, suggestCepDriverMapping(Object.keys(rows[0])), drivers);
  assert.equal(preview.length, 1);
  assert.equal(preview[0].cep, '06093000');
  assert.equal(preview[0].driverId, 'ana-id');
  assert.equal(preview[0].errors.length, 0);
});

test('leading-zero CEP loss is rejected instead of guessing', () => {
  const preview = reviewCepDriverRows(
    [{ CEP: '1001000', Motorista: 'Ana Lima' }],
    { cep: 'CEP', driver: 'Motorista' }, drivers);
  assert.match(preview[0].errors.join(' '), /8 dígitos/);
  assert.throws(() => cepDriverCsv(preview), /Corrija/);
});

test('unknown, inactive and manager profiles cannot be used as drivers', () => {
  const preview = reviewCepDriverRows(
    [{ CEP: '01001000', Motorista: 'Inexistente' },
      { CEP: '01001000', Motorista: 'Pedro Souza' },
      { CEP: '01001000', Motorista: 'Marina Silva' }],
    { cep: 'CEP', driver: 'Motorista' }, drivers);
  assert.ok(preview.every((r) => !r.driverId && /não encontrado/.test(r.errors.join(' '))));
});

test('ambiguous driver names require manual account correction', () => {
  const preview = reviewCepDriverRows(
    [{ CEP: '01001000', Motorista: 'Ana Lima' }],
    { cep: 'CEP', driver: 'Motorista' },
    [...drivers, { id: 'ana-id-2', name: 'Ána Lima', role: 'driver', active: true }]);
  assert.match(preview[0].errors.join(' '), /mesmo nome/);
});

test('CSV export escapes formula-like names and model contains only two columns', () => {
  assert.equal(cepDriverTemplateCsv, '\uFEFFCEP;Motorista\n');
  const rows = reviewCepDriverRows(
    [{ CEP: '01001000', Motorista: '=Motorista' }],
    { cep: 'CEP', driver: 'Motorista' },
    [{ id: 'safe-id', name: '=Motorista', role: 'driver', active: true }]);
  assert.ok(cepDriverCsv(rows).includes('"\u0027=Motorista"'));
});

test('row limit and missing mappings are rejected', () => {
  assert.throws(() => reviewCepDriverRows(
    Array.from({ length: 50001 }, () => ({ CEP: '01001000', Motorista: 'Ana Lima' })),
    { cep: 'CEP', driver: 'Motorista' }, drivers), /50.000/);
  const preview = reviewCepDriverRows([{ X: '01001000', Y: 'Ana Lima' }],
    { cep: '', driver: '' }, drivers);
  assert.match(preview[0].errors.join(' '), /Associe/);
});

for (const size of [1000,5000,10000,50000]) test(`leitura e conferência de ${size} registros XLSX`,async()=>{
  const book=new Workbook();
  book.addWorksheet('Instruções').addRow(['Outros']);
  const sheet=book.addWorksheet('Dados');
  sheet.addRow(['Motorista','CEP','Extra']);
  for(let i=0;i<size;i++) sheet.addRow(['Ana Lima',i+7000000,'ignorado']);
  sheet.getCell('F2').value='residual';
  const file=new File([await book.xlsx.writeBuffer()],'planejamento.xlsx');
  const result=await readCepDriverFile(file,'Dados');
  assert.equal(result.rows.length,size);
  const review=reviewCepDriverRows(result.rows,suggestCepDriverMapping(Object.keys(result.rows[0])),drivers);
  assert.equal(review[0].cep,'07000000');
  assert.ok(review.every(row=>row.errors.length===0));
});

test('identifica todos os CEPs duplicados',()=>{
  const rows=reviewCepDriverRows([{CEP:'01001000',Motorista:'Ana Lima'},{CEP:'01001-000',Motorista:'Ana Lima'}],{cep:'CEP',driver:'Motorista'},drivers);
  assert.ok(rows.every(row=>row.errors.some(error=>error.includes('duplicado'))));
});

test('cruza as abas originais preservando motoristas, duplicidades, conflitos e RISCO',async()=>{
  const book=new Workbook();
  const routes=book.addWorksheet('ROTA');
  routes.addRow(['Cep','Nº']);
  routes.addRow([1001000,1]);
  routes.addRow(['01001-000',1]);
  routes.addRow(['01001001',1]);
  routes.addRow(['01001001',2]);
  routes.addRow(['01001002','RISCO']);
  const people=book.addWorksheet('MOTORISTAS');
  people.addRow(['ROTA','MOTORISTA','MOTORISTA']);
  people.addRow([1,'Ana Lima','Pessoa não cadastrada']);
  people.addRow([2,'João Silva']);
  const file=new File([await book.xlsx.writeBuffer()],'ROTA.xlsx');
  const parsed=await readCepDriverFile(file);
  assert.ok('routeRows' in parsed && parsed.routeRows);
  assert.equal(parsed.routeRows.length,3);
  assert.equal(parsed.routeRows[0].cep,'01001000');
  assert.deepEqual(parsed.routeRows[0].lines,[2,3]);
  assert.deepEqual(parsed.routeRows[0].driverNames,['Ana Lima','Pessoa não cadastrada']);
  assert.match(parsed.routeRows[1].errors.join(' '),/conflitantes/);
  assert.deepEqual(parsed.routeRows[1].routeDrivers['2'],['João Silva']);
  assert.equal(parsed.routeRows[2].risk,true);
  const summary=summarizeRouteWorkbook(parsed.routeRows,drivers);
  assert.equal(summary.read,5);
  assert.equal(summary.duplicates,2);
  assert.equal(summary.conflicts,1);
  assert.equal(summary.risk,1);
  assert.deepEqual(summary.missing,['Pessoa não cadastrada']);
  assert.deepEqual(summary.found,['Ana Lima','João Silva']);
});

test('cruza 50.000 registros das abas ROTA e MOTORISTAS',async()=>{
  const book=new Workbook();
  const routes=book.addWorksheet('ROTA');routes.addRow(['Cep','Nº']);
  for(let index=0;index<50000;index++) routes.addRow([7000000+index,1]);
  const people=book.addWorksheet('MOTORISTAS');people.addRow(['ROTA','MOTORISTA','MOTORISTA']);people.addRow([1,'Ana Lima','Outra pessoa']);
  const parsed=await readCepDriverFile(new File([await book.xlsx.writeBuffer()],'ROTA.xlsx'));
  assert.ok('routeRows' in parsed && parsed.routeRows);
  assert.equal(parsed.routeRows.length,50000);
  assert.deepEqual(parsed.routeRows[49999].driverNames,['Ana Lima','Outra pessoa']);
});

test('exportação territorial neutraliza fórmulas após espaços e caracteres invisíveis',()=>{
  for(const name of [' =2+2','\u200B=2+2','\t+2+2','＠SUM(A1)','\r-2+2']){
    const rows=[{line:2,cep:'01001000',driverInput:name,driverId:'safe-id',driverName:name,errors:[]}];
    assert.ok(cepDriverCsv(rows).includes('"\u0027'+name+'"'));
  }
});
