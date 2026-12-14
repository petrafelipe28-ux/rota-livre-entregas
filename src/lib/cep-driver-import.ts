import type { Profile } from './types';
import type { RawRow } from './imports';
import { validateXlsxArchive } from './xlsx-limit';
import Papa from 'papaparse';

export type CepDriverMapping = { cep: string; driver: string };
export type CepDriverReview = {
  line: number;
  cep: string;
  driverInput: string;
  driverId: string | null;
  driverName: string;
  errors: string[];
};
const sourceLines = new WeakMap<RawRow,number>();
export type RouteWorkbookRow = { cep:string; routes:string[]; driverNames:string[]; routeDrivers:Record<string,string[]>; lines:number[]; risk:boolean; errors:string[] };

// Preserve route identifiers as labels: no arithmetic or inferred driver account.
function routeKey(value:string) { return normalize(value).replace(/^0+(?=\d)/,''); }
function routeLabel(value:string) { return value.trim().replace(/\s+/g,' '); }

export function readRouteWorkbook(book: import('exceljs').Workbook): RouteWorkbookRow[] | null {
  const routeSheet=book.worksheets.find(sheet=>normalize(sheet.name)==='rota');
  const driverSheet=book.worksheets.find(sheet=>normalize(sheet.name)==='motoristas');
  if (!routeSheet || !driverSheet) return null;
  const head=routeSheet.getRow(1), driverHead=driverSheet.getRow(1);
  if (headerKey(head.getCell(1).text)!=='cep' || !['n','no','numero','rota'].includes(headerKey(head.getCell(2).text)) ||
    headerKey(driverHead.getCell(1).text)!=='rota' || headerKey(driverHead.getCell(2).text)!=='motorista' ||
    (driverHead.getCell(3).text.trim() && headerKey(driverHead.getCell(3).text)!=='motorista')) return null;
  const byRoute=new Map<string,string[]>();
  let driverRows=0;
  driverSheet.eachRow((row,line)=>{
    if(line===1) return;
    if ([1,2,3].some(index=>row.getCell(index).formula)) throw new Error(`Fórmula não suportada na aba MOTORISTAS, linha ${line}.`);
    const route=routeLabel(row.getCell(1).text), names=[row.getCell(2).text,row.getCell(3).text].map(name=>name.trim().replace(/\s+/g,' ')).filter(Boolean);
    if (!route && !names.length) return;
    if (++driverRows>50000) throw new Error('A aba MOTORISTAS deve ter no máximo 50.000 registros.');
    if (route.length>150 || names.some(name=>name.length>150)) throw new Error(`Rota ou nome excede o limite de 150 caracteres na aba MOTORISTAS, linha ${line}.`);
    if (!route) throw new Error(`Rota ausente na aba MOTORISTAS, linha ${line}.`);
    const key=routeKey(route), existing=byRoute.get(key) ?? [];
    for(const name of names) if(!existing.some(item=>normalize(item)===normalize(name))) existing.push(name);
    byRoute.set(key,existing);
  });
  const byCep=new Map<string,RouteWorkbookRow>();
  const result:RouteWorkbookRow[]=[];
  let count=0;
  routeSheet.eachRow((row,line)=>{
    if(line===1) return;
    const cepCell=row.getCell(1),routeCell=row.getCell(2);
    if(cepCell.formula || routeCell.formula) throw new Error(`Fórmula não suportada na aba ROTA, linha ${line}.`);
    const cep=typeof cepCell.value==='number' && Number.isSafeInteger(cepCell.value) && cepCell.value>=0 && cepCell.value<=99999999
      ? String(cepCell.value).padStart(8,'0') : cepCell.text.trim().replace(/[.\s-]/g,'');
    const route=routeLabel(routeCell.text);
    if(!cep && !route) return;
    if(++count>50000) throw new Error('O limite é de 50.000 registros.');
    const valid=/^\d{8}$/.test(cep) && cep!=='00000000';
    const prior=valid ? byCep.get(cep) : undefined;
    const item=prior ?? {cep,routes:[],driverNames:[],routeDrivers:Object.create(null) as Record<string,string[]>,lines:[],risk:false,errors:[]};
    if(!prior) {result.push(item);if(valid) byCep.set(cep,item);}
    item.lines.push(line);
    if(route && !item.routes.some(existing=>routeKey(existing)===routeKey(route))) item.routes.push(route);
    if(route) item.routeDrivers[routeKey(route)]=[...(byRoute.get(routeKey(route)) ?? [])];
    if(routeKey(route)==='risco') item.risk=true;
    for(const name of byRoute.get(routeKey(route)) ?? []) if(!item.driverNames.some(existing=>normalize(existing)===normalize(name))) item.driverNames.push(name);
    if(!valid && !item.errors.includes('CEP inválido.')) item.errors.push('CEP inválido.');
    if(!route && !item.errors.includes('Rota ausente.')) item.errors.push('Rota ausente.');
  });
  for(const item of result) if(item.routes.length>1) item.errors.push('CEP associado a rotas conflitantes; requer revisão.');
  return result;
}

function normalize(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLocaleLowerCase('pt-BR');
}

export function summarizeRouteWorkbook(rows: RouteWorkbookRow[], drivers: Pick<Profile, 'name' | 'role' | 'active'>[]) {
  const names = new Map<string, string>();
  for (const row of rows) for (const name of row.driverNames) names.set(normalize(name), name);
  const found: string[] = [], missing: string[] = [], ambiguous: string[] = [];
  for (const [key, name] of names) {
    const matches = drivers.filter(driver => driver.role === 'driver' && driver.active && normalize(driver.name) === key);
    if (matches.length === 1) found.push(name);
    else if (matches.length > 1) ambiguous.push(name);
    else missing.push(name);
  }
  return {
    read: rows.reduce((total, row) => total + row.lines.length, 0),
    duplicates: rows.reduce((total, row) => total + Math.max(0, row.lines.length - 1), 0),
    conflicts: rows.filter(row => row.routes.length > 1).length,
    risk: rows.filter(row => row.risk).length,
    found, missing, ambiguous,
  };
}

function headerKey(value: string) {
  return normalize(value).replace(/[^a-z0-9]/g, '');
}

export function suggestCepDriverMapping(headers: string[]): CepDriverMapping {
  const match = (aliases: string[]) =>
    headers.find((header) => aliases.includes(headerKey(header))) ?? '';
  return {
    cep: match(['cep', 'cepentrega', 'codigopostal', 'postalcode']),
    driver: match(['motorista', 'nomedomotorista', 'motoristanome', 'driver', 'drivername']),
  };
}

export function reviewCepDriverRows(
  rows: RawRow[],
  mapping: CepDriverMapping,
  drivers: Pick<Profile, 'id' | 'name' | 'role' | 'active'>[],
): CepDriverReview[] {
  if (rows.length > 50000) throw new Error('O limite é de 50.000 linhas por planilha.');
  const byName = new Map<string, typeof drivers>();
  for (const driver of drivers.filter((item) => item.role === 'driver' && item.active)) {
    const key = normalize(driver.name);
    byName.set(key, [...(byName.get(key) ?? []), driver]);
  }
  const counts = new Map<string,number>();
  for (const source of rows) {
    const cep=String(source[mapping.cep] ?? '').trim().replace(/[.\s-]/g,'');
    if (/^\d{8}$/.test(cep)) counts.set(cep,(counts.get(cep) ?? 0)+1);
  }
  return rows.map((source, index) => {
    const rawCep = mapping.cep ? String(source[mapping.cep] ?? '').trim() : '';
    const cep = rawCep.replace(/[.\s-]/g, '');
    const driverInput = mapping.driver ? String(source[mapping.driver] ?? '').trim() : '';
    const matches = byName.get(normalize(driverInput)) ?? [];
    const errors: string[] = [];
    if (!mapping.cep || !mapping.driver) errors.push('Associe as colunas CEP e Motorista.');
    if (!/^\d{8}$/.test(cep)) {
      errors.push('CEP precisa ter 8 dígitos. Preserve zeros à esquerda na planilha.');
    }
    if (cep === '00000000') errors.push('CEP inválido.');
    if ((counts.get(cep) ?? 0)>1) errors.push('CEP duplicado na planilha.');
    if (!driverInput) errors.push('Informe o nome do motorista.');
    else if (!matches.length) errors.push('Motorista não encontrado entre os motoristas ativos.');
    else if (matches.length > 1) errors.push('Existem motoristas ativos com o mesmo nome; identifique-os antes de importar.');
    return {
      line: sourceLines.get(source) ?? index + 2,
      cep,
      driverInput,
      driverId: matches.length === 1 ? matches[0].id : null,
      driverName: matches.length === 1 ? matches[0].name : driverInput,
      errors,
    };
  });
}

export async function readCepDriverFile(file:File, sheetName?:string) {
  if (file.size > 25*1024*1024) throw new Error('O arquivo deve ter no máximo 25 MiB.');
  if (/\.csv$/i.test(file.name)) {
    const text=await file.text();
    if (text.includes('\ufffd')) throw new Error('Salve o CSV em UTF-8.');
    const parsed=Papa.parse<string[]>(text,{skipEmptyLines:'greedy',preview:50002});
    if (parsed.errors.length || parsed.meta.truncated || parsed.data.length>50001) throw new Error('CSV inválido ou com mais de 50.000 registros.');
    const headers=parsed.data[0]?.map(value=>value.trim()) ?? [];
    const mapping=suggestCepDriverMapping(headers);
    if (!mapping.cep || !mapping.driver) throw new Error('Colunas CEP e Motorista não encontradas.');
    const cep=headers.indexOf(mapping.cep), driver=headers.indexOf(mapping.driver);
    const rows=parsed.data.slice(1).filter(row=>row[cep]?.trim() || row[driver]?.trim()).map(row=>({[mapping.cep]:row[cep] ?? '',[mapping.driver]:row[driver] ?? ''}));
    return {rows,sheets:[] as string[],selectedSheet:''};
  }
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Escolha uma planilha CSV ou XLSX.');
  const buffer=await file.arrayBuffer();
  await validateXlsxArchive(buffer);
  const {default:Excel}=await import('exceljs');
  const workbook=new Excel.Workbook();
  await workbook.xlsx.load(buffer);
  const routeRows=readRouteWorkbook(workbook);
  if(routeRows && (!sheetName || normalize(sheetName)==='rota')) return {rows:[] as RawRow[],routeRows,sheets:workbook.worksheets.map(item=>item.name),selectedSheet:workbook.worksheets.find(item=>normalize(item.name)==='rota')!.name};
  const sheet=sheetName ? workbook.getWorksheet(sheetName) : workbook.worksheets[0];
  if (!sheet) throw new Error('Aba não encontrada.');
  const header=sheet.getRow(1);
  const headers:string[]=[];
  header.eachCell((cell,index)=>{ headers[index]=cell.text.trim(); });
  const mapping=suggestCepDriverMapping(headers.filter(Boolean));
  if (!mapping.cep || !mapping.driver) return {rows:[] as RawRow[],sheets:workbook.worksheets.map(item=>item.name),selectedSheet:sheet.name,problem:'Colunas CEP e Motorista não encontradas na aba selecionada.'};
  const cepColumn=headers.indexOf(mapping.cep), driverColumn=headers.indexOf(mapping.driver);
  const rows:RawRow[]=[];
  sheet.eachRow((row,line)=>{
    if (line===1) return;
    const cepCell=row.getCell(cepColumn), driverCell=row.getCell(driverColumn);
    if (cepCell.type===Excel.ValueType.Formula || driverCell.type===Excel.ValueType.Formula) throw new Error(`Substitua fórmulas por valores na linha ${line}.`);
    const cep=typeof cepCell.value==='number' && Number.isSafeInteger(cepCell.value) && cepCell.value>=0 && cepCell.value<=99999999
      ? String(cepCell.value).padStart(8,'0') : cepCell.text.trim();
    const driver=driverCell.text.trim();
    if (!cep && !driver) return;
    if (rows.length===50000) throw new Error('O limite é de 50.000 registros.');
    const record={[mapping.cep]:cep,[mapping.driver]:driver};
    sourceLines.set(record,line);
    rows.push(record);
  });
  return {rows,sheets:workbook.worksheets.map(item=>item.name),selectedSheet:sheet.name};
}

export function cepDriverErrorsCsv(rows:CepDriverReview[]) {
  const lines=rows.filter(row=>row.errors.length).map(row=>[String(row.line),row.cep,row.driverInput,row.errors.join('; ')]);
  return '\uFEFF'+[['Linha','CEP','Motorista','Inconsistências'],...lines].map(line=>line.map(csvCell).join(';')).join('\r\n');
}

function csvCell(value: string) {
  // Excel interprets leading =,+,-,@ as formulas: neutralize for exported CSV.
  const safe = /^(?:[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]*[=+\-@＝＋－＠]|['\t\r\n])/u.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function cepDriverCsv(rows: CepDriverReview[]) {
  if (!rows.length || rows.some((row) => row.errors.length || !row.driverId)) {
    throw new Error('Corrija os CEPs e os motoristas antes de exportar a conferência.');
  }
  return '\uFEFFCEP;Motorista\n' +
    rows.map((row) => [csvCell(row.cep), csvCell(row.driverName)].join(';')).join('\n') + '\n';
}

export const cepDriverTemplateCsv = '\uFEFFCEP;Motorista\n';
