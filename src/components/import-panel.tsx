'use client';
import { useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Download,
  Check,
} from 'lucide-react';
import {
  parseFile,
  suggestMapping,
  previewRows,
  importFields,
  cepIssue,
  type RawRow,
  type OriginalDeliverySource,
  type Field,
  type Preview,
} from '@/lib/imports';
import { db, rpc } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { displayBrl } from '@/lib/delivery-display';
import { downloadDeliveryFile } from '@/lib/delivery-export';
import type { Route, Profile } from '@/lib/types';
import { Field as FormField, Busy, Empty, Modal } from './ui';
import CepDriverImport from './cep-driver-import';
function FullImportPanel({
  routes,
  drivers,
  onDone,
  onPrepared,
}: {
  routes: Route[];
  drivers: Profile[];
  onDone: () => Promise<void>;
  onPrepared: (id: string) => void;
}) {
  const [raw, setRaw] = useState<RawRow[]>([]),
    [mapping, setMapping] = useState<Record<Field, string>>(
      {} as Record<Field, string>,
    ),
    [preview, setPreview] = useState<Preview[]>([]);
  const [original, setOriginal] = useState<OriginalDeliverySource[]>([]);
  const [existing, setExisting] = useState<NonNullable<Parameters<typeof previewRows>[2]>>([]);
  const [edits, setEdits] = useState<Record<number, Partial<Record<Field, string>>>>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [mode, setMode] = useState<'manual' | 'automatic'>(() => isDemo() ? 'manual' : 'automatic');
  const [fallbackDate, setFallbackDate] = useState('');
  const [routeId, setRouteId] = useState(''),
    [fileNames, setFileNames] = useState<string[]>([]),
    [step, setStep] = useState(1),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [success, setSuccess] = useState('');
  const selectedRoute = routes.find((r) => r.id === routeId && !r.departure_id && r.state === 'planned');
  const automatic = mode === 'automatic' && !isDemo();
  const blockers = preview.some((item) => item.errors.some((message) => !automatic || message !== cepIssue));
  async function load(files: File[]) {
    if (!files.length) return;
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      if (files.length > 100)
        throw new Error('No máximo 100 arquivos por lote.');
      if (files.reduce((total, file) => total + file.size, 0) > 5 * 1024 * 1024)
        throw new Error('Os arquivos do lote podem ter até 5 MiB no total.');
      if (
        files.length > 1 &&
        files.some((f) => !f.name.toLowerCase().endsWith('.xml'))
      )
        throw new Error(
          'O envio em lote é exclusivo para XML. Envie uma planilha por vez.',
        );
      const rows: RawRow[] = [];
      const sources: OriginalDeliverySource[] = [];
      for (const file of files) {
        let xml = '';
        const parsed = await parseFile(file, (contents) => { xml = contents; });
        rows.push(...parsed);
        sources.push(...parsed.map((fields) => xml ? { fields, xml } : { fields }));
        if (rows.length > 1000)
          throw new Error('Limite total de 1.000 entregas.');
      }
      if (!rows.length) throw new Error('Nenhuma entrega encontrada.');
      setRaw(rows);
      setOriginal(sources);
      setEdits({});
      setMapping(suggestMapping(Object.keys(rows[0])));
      setFileNames(files.map((f) => f.name));
      setStep(2);
      setPreview([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function evaluate(saved: NonNullable<Parameters<typeof previewRows>[2]>, changes = edits) {
    const rows = previewRows(raw, mapping, saved, changes);
    if (!automatic && selectedRoute) {
      const driver = drivers.find((d) => d.id === selectedRoute.driver_id);
      for (const item of rows) {
        if (item.row.driver && ![driver?.name, driver?.id].includes(item.row.driver))
          item.errors.push('Motorista da planilha difere da rota de destino');
        if (item.row.route && ![selectedRoute.name, selectedRoute.id].includes(item.row.route))
          item.errors.push('Rota da planilha difere da rota de destino');
      }
    }
    setPreview(rows);
  }
  async function validate() {
    setBusy(true);
    setError('');
    try {
      if (automatic ? !fallbackDate : !selectedRoute)
        throw new Error(automatic ? 'Informe a data para os registros sem previsão.' : 'Selecione a rota de destino.');
      // Busca só identificadores fiscais necessários à conferência de duplicidade.
      const saved: NonNullable<Parameters<typeof previewRows>[2]> = [];
      for (let start = 0; ; start += 1000) {
        const result = await db()
          .from('deliveries')
          .select('order_number,invoice_number,invoice_series,customer,nfe_key,delivery_reference')
          .order('id')
          .range(start, start + 999);
        if (result.error) throw new Error('Não foi possível consultar as entregas já importadas.');
        saved.push(...result.data);
        if (result.data.length < 1000) break;
      }
      setExisting(saved);
      evaluate(saved);
      setStep(3);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (
      (automatic ? !fallbackDate : !selectedRoute) ||
      blockers ||
      !preview.length
    )
      return;
    setBusy(true);
    setError('');
    try {
      if (automatic) {
        const id = await rpc('prepare_distribution', {
          p_date: fallbackDate,
          p_rows: preview.map((item, index) => ({ row: item.row, source: original[index] })),
        }) as string;
        setRaw([]);
        setOriginal([]);
        setPreview([]);
        setStep(1);
        onPrepared(id);
        return;
      }
      if (!selectedRoute) return;
      const demo = isDemo();
      await rpc(demo ? 'import_deliveries' : 'import_delivery_file', {
        p_route: routeId,
        p_version: selectedRoute.version,
        p_rows: demo ? preview.map((p) => p.row)
          : preview.map((item,index) => ({ row: item.row, source: original[index] })),
      });
      setSuccess(
        `${preview.length} entrega(s) importada(s). Aguardam conferência dos endereços para aparecer no mapa.`,
      );
      setRaw([]);
      setOriginal([]);
      setPreview([]);
      setStep(1);
      await onDone();
    } catch (e) {
      setError((e as Error).message);
      await onDone();
    } finally {
      setBusy(false);
    }
  }
  async function template() {
    setTemplateBusy(true);
    setError('');
    try {
      const { default: Excel } = await import('exceljs');
      const book = new Excel.Workbook();
      const sheet = book.addWorksheet('Entregas');
      const textColumns = new Set(['delivery_reference', 'order_number', 'invoice_number', 'invoice_series', 'nfe_key', 'postal_code', 'phone', 'scheduled_date']);
      sheet.columns = Object.entries(importFields).map(([key, header]) => ({
        header, width: key === 'nfe_key' ? 48 : Math.max(15, header.length + 2),
        style: textColumns.has(key) ? { numFmt: '@' } : {},
      }));
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      downloadDeliveryFile(new Blob([await book.xlsx.writeBuffer()], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }), 'modelo-entregas.xlsx');
    } catch {
      setError('Não foi possível gerar a planilha-modelo. Tente novamente.');
    } finally {
      setTemplateBusy(false);
    }
  }
  return (
    <div className="import-page">
      {isDemo() && (
        <div className="notice warning">
          Demonstração: use apenas arquivos fictícios. A leitura e a prévia são
          reais, mas a confirmação grava somente no navegador, sem Supabase.
        </div>
      )}
      <div className="section-heading">
        <div>
          <h2>Do arquivo para a sua operação</h2>
          <p>Importe, confira e distribua. Sem redigitar cada entrega.</p>
        </div>
        <button className="btn secondary" onClick={template} disabled={templateBusy}>
          <Download size={17} /> {templateBusy ? 'Gerando modelo…' : 'Baixar modelo Excel'}
        </button>
      </div>
      <div className="steps">
        {['Enviar arquivo', 'Mapear campos', 'Conferir e importar'].map(
          (label, i) => (
            <div
              className={
                step === i + 1 ? 'current' : step > i + 1 ? 'passed' : ''
              }
              key={label}
            >
              <span>{step > i + 1 ? <Check size={16} /> : i + 1}</span>
              {label}
            </div>
          ),
        )}
      </div>
      {error && (
        <div role="alert" className="notice error">
          {error}
        </div>
      )}
      {success && (
        <div role="status" className="notice success">
          <CheckCircle2 size={18} />
          {success}
        </div>
      )}
      <div className="panel import-card">
        {step === 1 && (
          <>
            <label className="upload-zone">
              <input
                type="file"
                accept=".csv,.xlsx,.xml"
                multiple
                disabled={busy}
                onChange={(e) => {
                  void load(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
              <span className="upload-symbol">
                <Upload size={28} />
              </span>
              <h3>Suas entregas começam aqui</h3>
              <p>Selecione uma planilha ou envie XMLs de NF-e em lote</p>
              <span className="btn primary">
                Selecionar arquivos <ArrowRight size={17} />
              </span>
              <small>
                CSV em UTF-8, primeira aba do XLSX ou XML de NF-e · até 1.000 entregas e 5 MiB por lote
              </small>
            </label>
            <div className="privacy-note">
              <CheckCircle2 size={18} />
              <p>
                O navegador lê o arquivo. Ao confirmar, a operação autenticada guarda os dados
                conferidos e a origem para revisão pelo gestor.
              </p>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <div className="file-summary">
              <FileSpreadsheet size={24} />
              <div>
                <strong>{fileNames.join(', ')}</strong>
                <small>{raw.length} registros encontrados</small>
              </div>
            </div>
            {!isDemo() && (
              <FormField label="Forma de distribuição">
                <select value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
                  <option value="automatic">Revisar distribuição por cobertura</option>
                  <option value="manual">Importar para uma rota existente</option>
                </select>
              </FormField>
            )}
            {automatic ? (
              <>
                <FormField label="Data para entregas sem previsão">
                  <input type="date" required value={fallbackDate} onChange={(event) => setFallbackDate(event.target.value)} />
                </FormField>
                <p className="muted">As regras de cobertura serão avaliadas no Supabase. Motorista ou rota informados na planilha ficam no registro de origem para consulta.</p>
              </>
            ) : <FormField label="Rota de destino">
              <select
                value={routeId}
                required
                onChange={(e) => setRouteId(e.target.value)}
              >
                <option value="">Selecione uma rota planejada</option>
                {routes
                  .filter((r) => r.state === 'planned' && !r.departure_id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ·{' '}
                      {drivers.find((d) => d.id === r.driver_id)?.name}
                    </option>
                  ))}
              </select>
            </FormField>}
            <p className="muted">
              {automatic ? 'O lote ficará disponível para revisão antes de criar as rotas.' :
                'Na importação manual, use um arquivo por destino. Os campos de atribuição serão conferidos.'}
            </p>
            <p className="muted">
              Se um pedido ou uma nota for dividido em várias entregas, informe
              a referência única de cada entrega. Use a mesma referência ao
              reenviar uma entrega.
            </p>
            {fileNames.every((name) => name.toLowerCase().endsWith('.xml')) && (
              <details>
                <summary>Informar referências para entregas em XML</summary>
                {fileNames.map((name, index) => (
                  <FormField key={index} label={`Referência · ${name}`}>
                    <input
                      value={raw[index].delivery_reference ?? ''}
                      maxLength={100}
                      onChange={(event) => {
                        const reference = event.target.value;
                        setRaw((rows) => rows.map((row, i) => i === index
                          ? { ...row, delivery_reference: reference }
                          : row));
                      }}
                    />
                  </FormField>
                ))}
              </details>
            )}
            <div className="mapping-grid">
                  {Object.entries(importFields).map(([key, label]) => (
                <FormField key={key} label={label}>
                  <select
                    value={mapping[key as Field] ?? ''}
                    onChange={(e) =>
                      setMapping({ ...mapping, [key]: e.target.value })
                    }
                  >
                    <option value="">Não informado</option>
                    {Object.keys(raw[0])
                      .filter((h) => h !== 'address_note')
                      .map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                  </select>
                </FormField>
              ))}
            </div>
            <div className="actions">
              <button className="btn secondary" onClick={() => setStep(1)}>
                Voltar
              </button>
              <button
                className="btn primary"
                disabled={busy || (automatic ? !fallbackDate : !routeId)}
                onClick={validate}
              >
                {busy ? (
                  <Busy />
                ) : (
                  <>
                    Conferir dados <ArrowRight size={17} />
                  </>
                )}
              </button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <div className="preview-stats">
              <span>
                <CheckCircle2 size={20} />
                <b>{preview.filter((p) => !p.errors.length).length}</b> válidos
              </span>
              <span>
                <AlertTriangle size={20} />
                <b>{preview.filter((p) => p.errors.length).length}</b> com erros
              </span>
              <span>{preview.length} endereços para conferir</span>
            </div>
            <p className="muted">
              Corrija os registros na tabela. O banco verifica duplicidades novamente.
              {automatic && ' CEPs inválidos podem seguir para Pendências e precisam de conferência antes da aprovação.'}
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Linha</th>
                    <th>Cliente / identificação</th>
                    <th>Endereço</th>
                    <th>Conferência</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.map((p) => (
                    <tr key={p.line}>
                      <td>{p.line}</td>
                      <td>
                        <strong>{p.row.customer || 'Sem cliente'}</strong>
                        <small>
                          Pedido {p.row.order_number || '—'} · NF{' '}
                          {p.row.invoice_number || '—'}
                        </small>
                        {p.row.delivery_reference && <small>{p.row.delivery_reference}</small>}
                        <small>Valor da NF · {displayBrl(p.row.invoice_amount)}</small>
                        <small>Valor do pedido · {displayBrl(p.row.order_amount)}</small>
                      </td>
                      <td>
                        {p.row.address}
                        <small>
                          {p.row.district && `${p.row.district} · `}{p.row.city}/{p.row.state} · {p.row.postal_code}
                        </small>
                      </td>
                      <td>
                        {p.errors.map((x) => (
                          <small className="text-error" key={x}>
                            {x}
                          </small>
                        ))}
                        {p.warnings.map((x) => (
                          <small className="text-warning" key={x}>
                            {x}
                          </small>
                        ))}
                        <button className="text-btn" onClick={() => setEditing(p.line - 2)}>
                          Corrigir linha {p.line}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="actions">
              <button
                className="btn secondary"
                disabled={busy}
                onClick={() => setStep(2)}
              >
                Revisar mapeamento
              </button>
              <button
                className="btn primary"
                disabled={busy || blockers}
                onClick={confirm}
              >
                {busy ? (
                  <Busy />
                ) : (
                  <>
                    {automatic ? 'Enviar para análise' : `Importar ${preview.length} entregas`} <ArrowRight size={17} />
                  </>
                )}
              </button>
            </div>
          </>
        )}
        {busy && step === 1 && <Busy />}
      </div>
      {editing !== null && (
        <Modal title={`Corrigir linha ${editing + 2}`} onClose={() => setEditing(null)}>
          <form onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const changes = { ...edits, [editing]: Object.fromEntries(values) as Partial<Record<Field, string>> };
            setEdits(changes);
            evaluate(existing, changes);
            setEditing(null);
          }}>
            <div className="form-grid">
              {(Object.entries(importFields) as [Field, string][]).map(([field, label]) => (
                <FormField key={field} label={label}>
                  <input name={field} maxLength={2000} defaultValue={
                    edits[editing]?.[field] ?? raw[editing]?.[mapping[field]] ??
                    (field === 'delivery_reference' ? raw[editing]?.delivery_reference : '') ?? ''
                  } />
                </FormField>
              ))}
            </div>
            <button className="btn primary">Aplicar correção</button>
          </form>
        </Modal>
      )}
      <div className="feature-row">
        <div>
          <FileSpreadsheet size={23} />
          <h3>Planilhas flexíveis</h3>
          <p>
            Mapeie as colunas de CSV e Excel para os campos da sua operação.
          </p>
        </div>
        <div>
          <CheckCircle2 size={23} />
          <h3>NF-e com conferência</h3>
          <p>
            Prioriza o endereço específico de entrega e sinaliza informações
            ausentes.
          </p>
        </div>
        <div>
          <AlertTriangle size={23} />
          <h3>Controle antes de salvar</h3>
          <p>
            Identifique endereços incompletos, divergências e possíveis
            duplicidades.
          </p>
        </div>
      </div>
      {!automatic && !routes.some((r) => r.state === 'planned' && !r.departure_id) && (
        <Empty
          title="Crie uma rota primeiro"
          text="Uma rota planejada e um motorista cadastrado são necessários para receber as entregas."
        />
      )}
    </div>
  );
}

export default function ImportPanel(props: Parameters<typeof FullImportPanel>[0]) {
  const [simple, setSimple] = useState(true);
  return (
    <div>
      <div className="actions" role="group" aria-label="Formato de importação">
        <button type="button" className={simple ? 'btn primary' : 'btn secondary'}
          aria-pressed={simple} onClick={() => setSimple(true)}>
          Somente CEP e motorista
        </button>
        <button type="button" className={!simple ? 'btn primary' : 'btn secondary'}
          aria-pressed={!simple} onClick={() => setSimple(false)}>
          Importação completa de entregas
        </button>
      </div>
      {simple ? <CepDriverImport drivers={props.drivers} /> : <FullImportPanel {...props} />}
    </div>
  );
}
