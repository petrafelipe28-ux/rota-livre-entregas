import Papa from 'papaparse';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { z } from 'zod';
import { validateXlsxArchive } from './xlsx-limit';
import { restoreExportedCsv } from './delivery-export';
export const importFields = {
  delivery_reference: 'Referência da entrega',
  order_number: 'Pedido',
  invoice_number: 'Nota fiscal',
  invoice_series: 'Série',
  invoice_amount: 'Valor da NF',
  order_amount: 'Valor do pedido',
  nfe_key: 'Chave NF-e',
  customer: 'Cliente',
  address: 'Endereço completo',
  district: 'Bairro',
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
  notes: 'Observações',
};
export type Field = keyof typeof importFields;
/** Campos logísticos do formulário; o contrato fiscal legado permanece intacto. */
export const deliveryImportFields = {
  delivery_reference: importFields.delivery_reference,
  order_number: importFields.order_number,
  customer: importFields.customer,
  address: importFields.address,
  postal_code: importFields.postal_code,
  city: importFields.city,
  state: importFields.state,
  phone: importFields.phone,
  driver: importFields.driver,
  route: importFields.route,
  scheduled_date: importFields.scheduled_date,
} satisfies Partial<Record<Field, string>>;
export const cepIssue = 'CEP deve conter 8 dígitos';
export type RawRow = Record<string, string>;
export type OriginalDeliverySource = { fields: RawRow; xml?: string };
export type ImportRow = {
  delivery_reference?: string;
  order_number: string;
  invoice_number: string;
  invoice_series: string;
  invoice_amount?: number | null;
  order_amount?: number | null;
  nfe_key: string;
  customer: string;
  address: string;
  district?: string;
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
  notes?: string;
};
export type Preview = {
  row: ImportRow;
  errors: string[];
  warnings: string[];
  line: number;
};
const aliases: Record<Field, string[]> = {
  delivery_reference: ['referencia da entrega', 'id da entrega', 'delivery_reference'],
  order_number: ['pedido', 'numero do pedido', 'order_number'],
  invoice_number: [
    'nf',
    'nota',
    'nota fiscal',
    'numero da nota fiscal',
    'invoice_number',
  ],
  invoice_series: ['serie', 'invoice_series'],
  invoice_amount: ['valor da nf', 'valor nf', 'valor da nf e', 'valor nf e', 'valor da nota fiscal', 'valor nota fiscal', 'valor total da nf e', 'vnf', 'invoice_amount'],
  order_amount: ['valor', 'valor do pedido', 'valor pedido', 'valor total do pedido', 'total do pedido', 'order_amount'],
  nfe_key: ['chave', 'chave nfe', 'chave nf e', 'chave de nf e', 'nfe_key'],
  customer: ['nome', 'cliente', 'destinatario', 'customer'],
  address: ['endereco', 'endereco completo', 'address'],
  district: ['bairro', 'bairro de entrega', 'district'],
  postal_code: ['cep', 'postal_code'],
  city: ['cidade', 'municipio', 'city'],
  state: ['uf', 'estado', 'state'],
  volumes: ['volumes', 'quantidade de volumes', 'qtd volumes'],
  weight: ['peso', 'peso kg', 'weight'],
  phone: ['telefone', 'fone', 'phone'],
  driver: ['motorista', 'driver'],
  route: ['rota', 'identificacao da rota', 'route'],
  scheduled_date: ['data de captacao', 'data', 'data prevista', 'scheduled_date'],
  lat: ['latitude', 'lat'],
  lng: ['longitude', 'lng'],
  notes: ['observacoes', 'observacao', 'notes'],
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
export function normalizedCep(value: string) {
  const text = value.trim();
  return /^\d{5}-?\d{3}$/.test(text) && text.replace('-', '') !== '00000000'
    ? text.replace('-', '')
    : null;
}
function money(value: string) {
  const text = value.replace(/^R\$\s*/i, '');
  if (!value) return null;
  if (/^\d+(?:\.\d{1,2})?$/.test(text)) return Number(text);
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(text))
    return Number(text.replace(/\./g, '').replace(',', '.'));
  return NaN;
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
    delivery_reference?: string;
    order_number: string;
    invoice_number: string;
    invoice_series: string;
    customer: string;
    nfe_key: string;
  }[] = [],
  corrections: Record<number, Partial<Record<Field, string>>> = {},
): Preview[] {
  if (raw.length > 1000) throw new Error('Limite de 1.000 entregas por lote.');
  const seen = new Set<string>();
  for (const r of existing) for (const k of duplicateKeys(r)) seen.add(k);
  return raw.map((source, i) => {
    const get = (k: Field) => {
      const key = mapping[k];
      return (corrections[i]?.[k] ?? (key && Object.hasOwn(source, key) ? source[key] : '')).trim();
    };
    const postalSource = get('postal_code');
    const embeddedCep = postalSource.match(/^\s*(\d{5}-?\d{3})(?!\d)/)?.[1];
    const row: ImportRow = {
      delivery_reference: get('delivery_reference') || source.delivery_reference?.trim() || '',
      order_number: get('order_number'),
      invoice_number: get('invoice_number'),
      invoice_series: get('invoice_series'),
      invoice_amount: money(get('invoice_amount')),
      order_amount: money(get('order_amount')),
      nfe_key: get('nfe_key').replace(/\s/g, ''),
      customer: get('customer'),
      address: get('address') || (embeddedCep && postalSource.trim() !== embeddedCep ? postalSource : ''),
      district: get('district'),
      postal_code: normalizedCep(embeddedCep ?? postalSource) ?? postalSource,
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
      notes: get('notes'),
    };
    const errors: string[] = [],
      warnings: string[] = [];
    for (const [amount, label] of [
      [row.invoice_amount, 'Valor da NF'],
      [row.order_amount, 'Valor do pedido'],
    ] as const) {
      if (amount != null && (!Number.isFinite(amount) || amount < 0 || amount > 9999999999999.99))
        errors.push(`${label} inválido. Informe um valor em reais com até duas casas decimais.`);
    }
    if ((row.district?.length ?? 0) > 150) errors.push('Bairro deve ter até 150 caracteres');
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
    if (!normalizedCep(row.postal_code))
      errors.push(cepIssue);
    if (!row.order_number && !row.invoice_number && !row.nfe_key)
      errors.push('Informe pedido, nota fiscal ou chave NF-e');
    if (row.nfe_key && !/^\d{44}$/.test(row.nfe_key))
      errors.push('Chave NF-e deve conter 44 dígitos');
    if (!/^[A-Za-z0-9._-]{0,100}$/.test(row.delivery_reference ?? ''))
      errors.push('Referência deve ter até 100 caracteres: letras, números, ponto, traço ou sublinhado');
    if (row.order_number.length > 150 || row.invoice_number.length > 100 ||
        row.invoice_series.length > 30 || row.phone.length > 50)
      errors.push('Pedido, nota, série ou telefone excede o tamanho permitido');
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
      errors.push('Possível duplicidade. Use a referência única de cada entrega em caso de desdobramento.');
    for (const key of keys) seen.add(key);
    warnings.push(row.address_note);
    if (row.lat === null)
      warnings.push('Sem coordenadas: ficará na lista até conferência manual');
    if (row.volumes === null) warnings.push('Volumes não informados');
    return { row, errors, warnings, line: i + 2 };
  });
}
export function duplicateKeys(row: {
  delivery_reference?: string;
  order_number: string;
  invoice_number: string;
  invoice_series: string;
  customer: string;
  nfe_key: string;
}) {
  const reference = row.delivery_reference?.trim().toLowerCase();
  if (reference) return [`delivery:${reference}`];
  const customer = row.customer.trim().toLowerCase();
  const order = row.order_number.trim();
  const invoice = row.invoice_number.trim();
  return [
    order ? `order:${JSON.stringify([order, customer])}` : '',
    row.nfe_key ? `key:${row.nfe_key}` : '',
    invoice
      ? `invoice:${JSON.stringify([invoice, row.invoice_series.trim(), customer])}`
      : '',
  ].filter(Boolean);
}
export async function parseFile(file: File, keepXml?: (xml: string) => void): Promise<RawRow[]> {
  if (file.size > 5 * 1024 * 1024)
    throw new Error('Cada arquivo pode ter no máximo 5 MB.');
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'xml') {
    const xml = await file.text();
    if (xml.includes('\ufffd')) throw new Error('Envie o XML de NF-e com codificação UTF-8.');
    const row = parseNfe(xml);
    keepXml?.(xml);
    return [row];
  }
  if (ext === 'csv') {
    const text = await file.text();
    if (text.includes('\ufffd'))
      throw new Error('Salve o CSV com codificação UTF-8.');
    const result = Papa.parse<RawRow>(text, {
      header: true,
      preview: 1001,
      skipEmptyLines: 'greedy',
      transformHeader: (h) => h.trim(),
    });
    if (result.errors.length)
      throw new Error('CSV inválido. Confira cabeçalhos e quantidade de colunas.');
    if (
      !result.meta.fields?.length ||
      result.meta.fields.length > 60 ||
      result.meta.fields.some((header) => !header || header.length > 150) ||
      Object.keys(result.meta.renamedHeaders ?? {}).length > 0 ||
      new Set(result.meta.fields).size !== result.meta.fields.length
    )
      throw new Error('Cabeçalhos inválidos ou repetidos');
    if (result.data.length > 1000 || result.meta.truncated)
      throw new Error('Limite de 1.000 linhas por lote.');
    return restoreExportedCsv(result.data, result.meta.fields);
  }
  if (ext === 'xlsx') {
    const buffer = await file.arrayBuffer();
    await validateXlsxArchive(buffer);
    const { default: Excel } = await import('exceljs');
    const workbook = new Excel.Workbook();
    try {
      await workbook.xlsx.load(buffer);
    } catch {
      throw new Error('Planilha inválida. Salve novamente no formato XLSX.');
    }
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount > 1001 || sheet.columnCount > 60)
      throw new Error('Use a primeira aba, até 1.000 linhas e 60 colunas.');
    const headers: string[] = [];
    sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, i) => {
      if (cell.type === Excel.ValueType.Formula)
        throw new Error('Substitua fórmulas por valores antes de importar.');
      headers[i - 1] = cell.text.trim();
    });
    if (!headers.length || headers.some((h) => !h || h.length > 150) || new Set(headers).size !== headers.length)
      throw new Error('Cabeçalhos vazios ou repetidos.');
    const rows: RawRow[] = [];
    sheet.eachRow((r, n) => {
      if (n === 1) return;
      const row: RawRow = Object.create(null);
      headers.forEach((h, i) => {
        const v = r.getCell(i + 1);
        if (v.type === Excel.ValueType.Formula)
          throw new Error('Substitua fórmulas por valores antes de importar.');
        const value = v.value;
        if (value instanceof Date) row[h] = value.toISOString().slice(0, 10);
        else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && /^0{2,60}$/.test(v.numFmt ?? ''))
          row[h] = String(value).padStart(v.numFmt.length, '0');
        else row[h] = v.text;
      });
      if (Object.values(row).some(Boolean)) rows.push({ ...row });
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
  let parsed;
  try {
    parsed = new XMLParser({
      ignoreAttributes: false,
      removeNSPrefix: true,
      parseTagValue: false,
      trimValues: true,
      processEntities: false,
      maxNestedTags: 32,
    }).parse(xml);
  } catch {
    throw new Error('XML fora dos limites aceitos.');
  }
  const info = (parsed.nfeProc?.NFe ?? parsed.NFe)?.infNFe;
  if (!info || Array.isArray(info))
    throw new Error('Arquivo não contém uma NF-e válida.');
  const ide = info.ide ?? {},
    dest = info.dest ?? {},
    delivery = info.entrega,
    addr = delivery ?? dest.enderDest ?? {};
  const fiscalTotal = info.total?.ICMSTot?.vNF;
  if (fiscalTotal != null && (typeof fiscalTotal !== 'string' || !/^\d{1,13}(?:\.\d{1,2})?$/.test(fiscalTotal)))
    throw new Error('Valor total da NF-e inválido.');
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
    invoice_amount: fiscalTotal ?? '',
    order_amount: '',
    nfe_key: String(info['@_Id'] ?? '').replace(/^NFe/, ''),
    customer: String(dest.xNome ?? ''),
    address: [addr.xLgr, addr.nro, addr.xCpl]
      .filter(Boolean)
      .join(', '),
    district: String(addr.xBairro ?? ''),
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
