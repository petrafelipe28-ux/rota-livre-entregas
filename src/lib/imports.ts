import Papa from 'papaparse';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { z } from 'zod';
export const importFields = {
  order_number: 'Pedido',
  invoice_number: 'Nota fiscal',
  invoice_series: 'Série',
  nfe_key: 'Chave NF-e',
  customer: 'Cliente',
  address: 'Endereço completo',
  postal_code: 'CEP',
  city: 'Cidade',
  state: 'UF',
  volumes: 'Volumes',
  weight: 'Peso (kg)',
  phone: 'Telefone',
  driver: 'Motorista',
  route: 'Rota',
  scheduled_date: 'Data prevista',
  lat: 'Latitude',
  lng: 'Longitude',
};
export type Field = keyof typeof importFields;
export type RawRow = Record<string, string>;
export type ImportRow = {
  order_number: string;
  invoice_number: string;
  invoice_series: string;
  nfe_key: string;
  customer: string;
  address: string;
  postal_code: string;
  city: string;
  state: string;
  volumes: number | null;
  weight: number | null;
  phone: string;
  driver: string;
  route: string;
  scheduled_date: string | null;
  lat: number | null;
  lng: number | null;
  address_note: string;
};
export type Preview = {
  row: ImportRow;
  errors: string[];
  warnings: string[];
  line: number;
};
const aliases: Record<Field, string[]> = {
  order_number: ['pedido', 'numero do pedido', 'order_number'],
  invoice_number: [
    'nf',
    'nota',
    'nota fiscal',
    'numero da nota fiscal',
    'invoice_number',
  ],
  invoice_series: ['serie', 'invoice_series'],
  nfe_key: ['chave', 'chave nfe', 'chave nf e', 'chave de nf e', 'nfe_key'],
  customer: ['cliente', 'destinatario', 'customer'],
  address: ['endereco', 'endereco completo', 'address'],
  postal_code: ['cep', 'postal_code'],
  city: ['cidade', 'municipio', 'city'],
  state: ['uf', 'estado', 'state'],
  volumes: ['volumes', 'quantidade de volumes', 'qtd volumes'],
  weight: ['peso', 'peso kg', 'weight'],
  phone: ['telefone', 'fone', 'phone'],
  driver: ['motorista', 'driver'],
  route: ['rota', 'identificacao da rota', 'route'],
  scheduled_date: ['data', 'data prevista', 'scheduled_date'],
  lat: ['latitude', 'lat'],
  lng: ['longitude', 'lng'],
};
const norm = (x: string) =>
  x
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
export function suggestMapping(headers: string[]) {
  return Object.fromEntries(
    Object.entries(aliases).map(([field, names]) => [
      field,
      headers.find((h) => names.some((n) => norm(n) === norm(h))) ?? '',
    ]),
  ) as Record<Field, string>;
}
function numeric(v: string) {
  return v.trim() === '' ? null : Number(v.replace(',', '.'));
}
function date(v: string) {
  if (!v.trim()) return null;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(v)) return v.split('/').reverse().join('-');
  return v;
}
const dateSchema = z.iso.date();
export function previewRows(
  raw: RawRow[],
  mapping: Record<Field, string>,
  existing: {
    order_number: string;
    invoice_number: string;
    invoice_series: string;
    customer: string;
    nfe_key: string;
  }[] = [],
): Preview[] {
  if (raw.length > 1000) throw new Error('Limite de 1.000 entregas por lote.');
  const seen = new Set<string>();
  for (const r of existing) for (const k of duplicateKeys(r)) seen.add(k);
  return raw.map((source, i) => {
    const get = (k: Field) => (source[mapping[k]] ?? '').trim();
    const row: ImportRow = {
      order_number: get('order_number'),
      invoice_number: get('invoice_number'),
      invoice_series: get('invoice_series'),
      nfe_key: get('nfe_key').replace(/\s/g, ''),
      customer: get('customer'),
      address: get('address'),
      postal_code: get('postal_code').replace(/\D/g, ''),
      city: get('city'),
      state: get('state').toUpperCase(),
      volumes: numeric(get('volumes')),
      weight: numeric(get('weight')),
      phone: get('phone'),
      driver: get('driver'),
      route: get('route'),
      scheduled_date: date(get('scheduled_date')),
      lat: numeric(get('lat')),
      lng: numeric(get('lng')),
      address_note:
        source.address_note ??
        'Endereço importado; conferir antes de validar coordenadas.',
    };
    const errors: string[] = [],
      warnings: string[] = [];
    if (!row.customer || row.customer.length > 250)
      errors.push('Cliente obrigatório (até 250 caracteres)');
    if (
      row.address.length < 5 ||
      row.address.length > 500 ||
      !row.city ||
      row.city.length > 150
    )
      errors.push('Endereço e cidade incompletos');
    const states = [
      'AC',
      'AL',
      'AP',
      'AM',
      'BA',
      'CE',
      'DF',
      'ES',
      'GO',
      'MA',
      'MT',
      'MS',
      'MG',
      'PA',
      'PB',
      'PR',
      'PE',
      'PI',
      'RJ',
      'RN',
      'RS',
      'RO',
      'RR',
      'SC',
      'SP',
      'SE',
      'TO',
    ];
    if (!states.includes(row.state)) errors.push('UF inválida');
    if (!/^\d{8}$/.test(row.postal_code))
      errors.push('CEP deve conter 8 dígitos');
    if (!row.order_number && !row.invoice_number && !row.nfe_key)
      errors.push('Informe pedido, nota fiscal ou chave NF-e');
    if (row.nfe_key && !/^\d{44}$/.test(row.nfe_key))
      errors.push('Chave NF-e deve conter 44 dígitos');
    if (
      row.volumes !== null &&
      (!Number.isInteger(row.volumes) ||
        row.volumes < 0 ||
        row.volumes > 1000000)
    )
      errors.push('Volumes inválidos');
    if (
      row.weight !== null &&
      (!Number.isFinite(row.weight) || row.weight < 0 || row.weight > 100000000)
    )
      errors.push('Peso inválido');
    if (
      (row.lat === null) !== (row.lng === null) ||
      (row.lat !== null &&
        (!Number.isFinite(row.lat) || Math.abs(row.lat) > 90)) ||
      (row.lng !== null &&
        (!Number.isFinite(row.lng) || Math.abs(row.lng) > 180))
    )
      errors.push('Par de coordenadas inválido');
    if (row.scheduled_date && !dateSchema.safeParse(row.scheduled_date).success)
      errors.push('Data inválida; use AAAA-MM-DD ou DD/MM/AAAA');
    if (Object.values(source).some((x) => x.length > 2000))
      errors.push('Campo excede 2.000 caracteres');
    const keys = duplicateKeys(row);
    if (keys.some((k) => seen.has(k)))
      errors.push('Possível duplicidade de pedido, nota ou chave');
    for (const key of keys) seen.add(key);
    warnings.push(row.address_note);
    if (row.lat === null)
      warnings.push('Sem coordenadas: ficará na lista até conferência manual');
    if (row.volumes === null) warnings.push('Volumes não informados');
    return { row, errors, warnings, line: i + 2 };
  });
}
export function duplicateKeys(row: {
  order_number: string;
  invoice_number: string;
  invoice_series: string;
  customer: string;
  nfe_key: string;
}) {
  return [
    row.order_number ? `order:${row.order_number}` : '',
    row.nfe_key ? `key:${row.nfe_key}` : '',
    row.invoice_number
      ? `invoice:${row.invoice_number}|${row.invoice_series}|${row.customer.toLowerCase()}`
      : '',
  ].filter(Boolean);
}
function checkZip(data: ArrayBuffer) {
  const view = new DataView(data);
  let end = -1;
  for (
    let i = view.byteLength - 22;
    i >= Math.max(0, view.byteLength - 65557);
    i--
  )
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error('Arquivo XLSX inválido.');
  const entries = view.getUint16(end + 10, true),
    offset = view.getUint32(end + 16, true);
  if (entries > 500)
    throw new Error('Planilha possui arquivos internos demais.');
  let total = 0,
    pos = offset;
  for (let i = 0; i < entries; i++) {
    if (pos + 46 > data.byteLength || view.getUint32(pos, true) !== 0x02014b50)
      throw new Error('Estrutura XLSX inválida.');
    total += view.getUint32(pos + 24, true);
    if (total > 25 * 1024 * 1024)
      throw new Error('Planilha descompactada excede 25 MB.');
    pos +=
      46 +
      view.getUint16(pos + 28, true) +
      view.getUint16(pos + 30, true) +
      view.getUint16(pos + 32, true);
  }
}
export async function parseFile(file: File): Promise<RawRow[]> {
  if (file.size > 5 * 1024 * 1024)
    throw new Error('Cada arquivo pode ter no máximo 5 MB.');
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'xml') return [parseNfe(await file.text())];
  if (ext === 'csv') {
    const text = await file.text();
    if (text.includes('\ufffd'))
      throw new Error('Salve o CSV com codificação UTF-8.');
    const result = Papa.parse<RawRow>(text, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (h) => h.trim(),
    });
    if (result.errors.length)
      throw new Error('CSV inválido: ' + result.errors[0].message);
    if (
      !result.meta.fields?.length ||
      new Set(result.meta.fields).size !== result.meta.fields.length
    )
      throw new Error('Cabeçalhos inválidos ou repetidos');
    if (result.data.length > 1000)
      throw new Error('Limite de 1.000 linhas por lote.');
    return result.data;
  }
  if (ext === 'xlsx') {
    const buffer = await file.arrayBuffer();
    checkZip(buffer);
    const { default: Excel } = await import('exceljs');
    const workbook = new Excel.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount > 1001 || sheet.columnCount > 60)
      throw new Error('Use a primeira aba, até 1.000 linhas e 60 colunas.');
    const headers: string[] = [];
    sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, i) => {
      headers[i - 1] = cell.text.trim();
    });
    if (headers.some((h) => !h) || new Set(headers).size !== headers.length)
      throw new Error('Cabeçalhos vazios ou repetidos.');
    const rows: RawRow[] = [];
    sheet.eachRow((r, n) => {
      if (n === 1) return;
      const row: RawRow = {};
      headers.forEach((h, i) => {
        const v = r.getCell(i + 1);
        if (v.type === Excel.ValueType.Formula)
          throw new Error('Substitua fórmulas por valores antes de importar.');
        row[h] =
          v.value instanceof Date ? v.value.toISOString().slice(0, 10) : v.text;
      });
      if (Object.values(row).some(Boolean)) rows.push(row);
    });
    return rows;
  }
  throw new Error('Formato não suportado. Envie CSV, XLSX ou XML de NF-e.');
}
export function parseNfe(xml: string): RawRow {
  if (xml.length > 5 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error(
      'XML inseguro: declarações DTD/entidades não são permitidas.',
    );
  if (XMLValidator.validate(xml) !== true) throw new Error('XML malformado.');
  const parsed = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    trimValues: true,
    processEntities: false,
  }).parse(xml);
  const info = (parsed.nfeProc?.NFe ?? parsed.NFe)?.infNFe;
  if (!info || Array.isArray(info))
    throw new Error('Arquivo não contém uma NF-e válida.');
  const ide = info.ide ?? {},
    dest = info.dest ?? {},
    delivery = info.entrega,
    addr = delivery ?? dest.enderDest ?? {};
  const volumes = info.transp?.vol
    ? Array.isArray(info.transp.vol)
      ? info.transp.vol
      : [info.transp.vol]
    : [];
  const sum = (key: string) => {
    const values = volumes
      .map((v: Record<string, string>) => v[key])
      .filter((v: unknown) => v !== undefined);
    return values.length === 0
      ? ''
      : String(values.reduce((a: number, v: string) => a + Number(v), 0));
  };
  return {
    order_number: String(info.compra?.xPed ?? ''),
    invoice_number: String(ide.nNF ?? ''),
    invoice_series: String(ide.serie ?? ''),
    nfe_key: String(info['@_Id'] ?? '').replace(/^NFe/, ''),
    customer: String(dest.xNome ?? ''),
    address: [addr.xLgr, addr.nro, addr.xCpl, addr.xBairro]
      .filter(Boolean)
      .join(', '),
    postal_code: String(addr.CEP ?? ''),
    city: String(addr.xMun ?? ''),
    state: String(addr.UF ?? ''),
    volumes: sum('qVol'),
    weight: sum('pesoB'),
    phone: String(addr.fone ?? dest.enderDest?.fone ?? ''),
    scheduled_date: '',
    driver: '',
    route: '',
    lat: '',
    lng: '',
    address_note: delivery
      ? 'Endereço específico de entrega extraído do XML; conferir coordenadas.'
      : 'XML sem endereço específico de entrega: utilizado destinatário; conferência obrigatória.',
  };
}
