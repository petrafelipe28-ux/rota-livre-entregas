import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Workbook } from 'exceljs';
import { readTerritorialWorkbook } from '../src/lib/territorial-workbook';
import { consolidateTerritorialDriverReview, projectTerritorialRoutes } from '../src/lib/territorial-driver-matching';

test('preserva motoristas compartilhados e posições sem criar credenciais', () => {
  const book = new Workbook();
  const routes=book.addWorksheet('ROTA'); routes.addRow(['CEP','Nº']);
  routes.addRow([1001000,1]); routes.addRow(['01001-000',1]);
  routes.addRow(['01001001',2]); routes.addRow(['01001001',1]); routes.addRow(['01001002','RISCO']);
  const people=book.addWorksheet('MOTORISTAS'); people.addRow(['ROTA','MOTORISTA','MOTORISTA']);
  people.addRow([1,'João Silva','Maria']); people.addRow([2,'JOAO SILVA','']);
  people.addRow([3,'Sem CEP','']);
  const result=readTerritorialWorkbook(book);
  assert.deepEqual(result.routes.map(route=>route.code),['RT-001','RT-002','RT-003']);
  assert.equal(result.drivers.length,3);
  assert.deepEqual(result.drivers.find(driver=>driver.key==='joao silva')?.originalNames,['João Silva','JOAO SILVA']);
  assert.deepEqual(result.routes[0].drivers.map(driver=>driver.priority),[1,2]);
  assert.equal(result.routes[1].drivers[0].driverKey,'joao silva');
  assert.equal(result.ceps.find(row=>row.cep==='01001000')?.lines.length,2);
  assert.equal(result.ceps.find(row=>row.cep==='01001001')?.routes.length,2);
  assert.equal(result.ceps.find(row=>row.cep==='01001002')?.risk,true);
  const pending=consolidateTerritorialDriverReview(result,[
    {input_name:'JOÃO SILVA',profile_id:null,driver_code:null,status:'missing'},
    {input_name:'Maria',profile_id:'registered',driver_code:'MOT-002',status:'linked'},
  ]);
  assert.deepEqual(pending.find(item=>item.name==='João Silva')?.routes,['RT-001','RT-002']);
  assert.equal(pending.filter(item=>item.name==='João Silva').length,1);
  assert.ok(!pending.some(item=>item.name==='Maria'));
  const bound=projectTerritorialRoutes(result,[{input_name:'João Silva',profile_id:'registered',driver_code:'MOT-001',status:'linked'}]);
  assert.deepEqual(bound.filter(route=>route.drivers.some(person=>person.profileId==='registered')).map(route=>route.code),['RT-001','RT-002']);
});

test('arquivo original identifica base territorial sem alterá-lo', async (t) => {
  const path=process.env.ROTAS_ORIGINAL_WORKBOOK;
  if (!path) { t.skip('Planilha original não fornecida.'); return; }
  const before=await readFile(path), book=new Workbook();
  await book.xlsx.load(before as unknown as Parameters<typeof book.xlsx.load>[0]);
  const result=readTerritorialWorkbook(book);
  assert.equal(result.ceps.length,9050);
  assert.equal(result.ceps.reduce((sum,row)=>sum+row.lines.length,0),9054);
  assert.equal(result.ceps.filter(row=>row.risk).length,1);
  assert.equal(result.routes.filter(route=>route.drivers.length>0).length,14);
  assert.equal(result.drivers.length,15);
  assert.deepEqual(await readFile(path),before);
});
