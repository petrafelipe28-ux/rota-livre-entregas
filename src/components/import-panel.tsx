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
  type RawRow,
  type Field,
  type Preview,
} from '@/lib/imports';
import { db, rpc } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { displayBrl } from '@/lib/delivery-display';
import type { Route, Profile } from '@/lib/types';
import { Field as FormField, Busy, Empty } from './ui';
export default function ImportPanel({
  routes,
  drivers,
  onDone,
}: {
  routes: Route[];
  drivers: Profile[];
  onDone: () => Promise<void>;
}) {
  const [raw, setRaw] = useState<RawRow[]>([]),
    [mapping, setMapping] = useState<Record<Field, string>>(
      {} as Record<Field, string>,
    ),
    [preview, setPreview] = useState<Preview[]>([]);
  const [routeId, setRouteId] = useState(''),
    [fileNames, setFileNames] = useState<string[]>([]),
    [step, setStep] = useState(1),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [success, setSuccess] = useState('');
  const selectedRoute = routes.find((r) => r.id === routeId);
  async function load(files: FileList | null) {
    if (!files?.length) return;
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      if (files.length > 100)
        throw new Error('No máximo 100 arquivos por lote.');
      if (Array.from(files).reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024)
        throw new Error('O lote pode ter no máximo 25 MB.');
      if (
        files.length > 1 &&
        Array.from(files).some((f) => !f.name.toLowerCase().endsWith('.xml'))
      )
        throw new Error(
          'O envio em lote é exclusivo para XML. Envie uma planilha por vez.',
        );
      const rows: RawRow[] = [];
      for (const file of Array.from(files)) {
        rows.push(...(await parseFile(file)));
        if (rows.length > 1000)
          throw new Error('Limite total de 1.000 entregas.');
      }
      if (!rows.length) throw new Error('Nenhuma entrega encontrada.');
      setRaw(rows);
      setMapping(suggestMapping(Object.keys(rows[0])));
      setFileNames(Array.from(files).map((f) => f.name));
      setStep(2);
      setPreview([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function validate() {
    setBusy(true);
    setError('');
    try {
      if (!selectedRoute) throw new Error('Selecione a rota de destino.');
      // Busca só identificadores fiscais necessários à conferência de duplicidade.
      const existing: {
        delivery_reference?: string;
        order_number: string;
        invoice_number: string;
        invoice_series: string;
        customer: string;
        nfe_key: string;
      }[] = [];
      for (let start = 0; ; start += 1000) {
        const result = await db()
          .from('deliveries')
          .select('order_number,invoice_number,invoice_series,customer,nfe_key,delivery_reference')
          .order('id')
          .range(start, start + 999);
        if (result.error) throw new Error('Não foi possível consultar as entregas já importadas.');
        existing.push(...result.data);
        if (result.data.length < 1000) break;
      }
      const rows = previewRows(raw, mapping, existing);
      const driver = drivers.find((d) => d.id === selectedRoute.driver_id);
      for (const item of rows) {
        if (
          item.row.driver &&
          ![driver?.name, driver?.id].includes(item.row.driver)
        )
          item.errors.push('Motorista da planilha difere da rota de destino');
        if (
          item.row.route &&
          ![selectedRoute.name, selectedRoute.id].includes(item.row.route)
        )
          item.errors.push('Rota da planilha difere da rota de destino');
      }
      setPreview(rows);
      setStep(3);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (
      !selectedRoute ||
      preview.some((r) => r.errors.length) ||
      !preview.length
    )
      return;
    setBusy(true);
    setError('');
    try {
      await rpc('import_deliveries', {
        p_route: routeId,
        p_version: selectedRoute.version,
        p_rows: preview.map((p) => p.row),
      });
      setSuccess(
        `${preview.length} entrega(s) importada(s). Aguardam conferência dos endereços para aparecer no mapa.`,
      );
      setRaw([]);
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
  function template() {
    const csv =
      'Referência da entrega;Pedido;Nota fiscal;Série;Valor da NF;Valor do pedido;Chave NF-e;Cliente;Endereço completo;Bairro;CEP;Cidade;UF;Volumes;Peso;Telefone;Motorista;Rota;Data prevista;Latitude;Longitude\r\n';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' }),
    );
    a.download = 'modelo-entregas.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
        <button className="btn secondary" onClick={template}>
          <Download size={17} /> Baixar modelo CSV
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
                  void load(e.target.files);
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
                CSV em UTF-8, XLSX ou XML · até 5 MB por arquivo · 1.000
                entregas por lote
              </small>
            </label>
            <div className="privacy-note">
              <CheckCircle2 size={18} />
              <p>
                O arquivo é lido no seu navegador. Apenas os dados conferidos
                são enviados ao banco na confirmação. Nenhum endereço é enviado
                a serviços de mapas.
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
            <FormField label="Rota de destino">
              <select
                value={routeId}
                required
                onChange={(e) => setRouteId(e.target.value)}
              >
                <option value="">Selecione uma rota planejada</option>
                {routes
                  .filter((r) => r.state === 'planned')
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ·{' '}
                      {drivers.find((d) => d.id === r.driver_id)?.name}
                    </option>
                  ))}
              </select>
            </FormField>
            <p className="muted">
              Para várias rotas ou motoristas, separe os arquivos por destino.
              Os campos de atribuição serão conferidos.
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
                disabled={busy || !routeId}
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
              O lote é importado por inteiro. Corrija erros no arquivo e reenvie
              antes de confirmar. O banco verifica duplicidades novamente.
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
                disabled={busy || preview.some((p) => p.errors.length > 0)}
                onClick={confirm}
              >
                {busy ? (
                  <Busy />
                ) : (
                  <>
                    Importar {preview.length} entregas <ArrowRight size={17} />
                  </>
                )}
              </button>
            </div>
          </>
        )}
        {busy && step === 1 && <Busy />}
      </div>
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
      {!routes.some((r) => r.state === 'planned') && (
        <Empty
          title="Crie uma rota primeiro"
          text="Uma rota planejada e um motorista cadastrado são necessários para receber as entregas."
        />
      )}
    </div>
  );
}
