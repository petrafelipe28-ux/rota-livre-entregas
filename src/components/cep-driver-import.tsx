'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import type { Profile } from '@/lib/types';
import { db, rpc } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { parseFile, type RawRow } from '@/lib/imports';
import {
  cepDriverCsv,
  cepDriverTemplateCsv,
  reviewCepDriverRows,
  suggestCepDriverMapping,
  type CepDriverMapping,
} from '@/lib/cep-driver-import';

function downloadCsv(content: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function CepDriverImport({ drivers }: { drivers: Profile[] }) {
  const [rows, setRows] = useState<RawRow[]>([]);
  const [mapping, setMapping] = useState<CepDriverMapping>({ cep: '', driver: '' });
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<Array<{ id: string; filename: string; row_count: number; created_at: string }>>([]);
  const [savedId, setSavedId] = useState('');
  const [historyError, setHistoryError] = useState('');
  const demo = isDemo();
  const headers = rows.length ? Object.keys(rows[0]) : [];
  const preview = useMemo(
    () => reviewCepDriverRows(rows, mapping, drivers),
    [rows, mapping, drivers],
  );
  const errorCount = preview.filter((item) => item.errors.length).length;
  const allValid = preview.length > 0 && errorCount === 0;
  const grouped = useMemo(() => {
    const count = new Map<string, number>();
    for (const row of preview) {
      if (!row.errors.length && row.driverId)
        count.set(row.driverName, (count.get(row.driverName) ?? 0) + 1);
    }
    return [...count].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
  }, [preview]);

  const refreshHistory = useCallback(async () => {
    if (isDemo()) return;
    const { data, error: readError } = await db()
      .from('cep_driver_import_batches')
      .select('id,filename,row_count,created_at')
      .order('created_at', { ascending: false })
      .limit(10);
    if (readError) {
      setHistoryError('Não foi possível consultar os planejamentos salvos.');
      return;
    }
    setHistoryError('');
    setHistory(data ?? []);
  }, []);

  useEffect(() => {
    if (!demo) {
      // Start network reading asynchronously; never synchronously update React state in an effect.
      void Promise.resolve().then(() => refreshHistory());
    }
  }, [demo, refreshHistory]);

  async function savePlan() {
    if (demo || !allValid || busy) return;
    setError('');
    setBusy(true);
    try {
      const id = await rpc('save_cep_driver_import', {
        p_filename: fileName,
        p_rows: preview.map((row) => ({ cep: row.cep, driver_id: row.driverId })),
      });
      if (typeof id !== 'string') throw new Error('O banco não confirmou o planejamento.');
      setSavedId(id);
      await refreshHistory();
      setHistoryError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar no Supabase.');
    } finally {
      setBusy(false);
    }
  }

  async function load(file: File | undefined) {
    if (!file) return;
    setError('');
    setRows([]);
    setFileName('');
    setSavedId('');
    if (!/\.(csv|xlsx)$/i.test(file.name)) {
      setError('Escolha uma planilha CSV ou Excel (.xlsx).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('O arquivo deve ter no máximo 5 MiB.');
      return;
    }
    setBusy(true);
    try {
      const records = await parseFile(file);
      if (!records.length) throw new Error('A planilha não possui linhas de dados.');
      if (records.length > 1000) throw new Error('O limite é de 1.000 linhas.');
      setRows(records);
      setMapping(suggestCepDriverMapping(Object.keys(records[0])));
      setFileName(file.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível ler a planilha.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="import-page" aria-label="Importação simplificada de CEP e motorista">
      <div className="section-heading">
        <div>
          <h2>CEP + motorista</h2>
          <p>Para testar a distribuição inicial, envie uma planilha com somente duas colunas.</p>
        </div>
        <button className="btn secondary" type="button"
          onClick={() => downloadCsv(cepDriverTemplateCsv, 'modelo-cep-motorista.csv')}>
          <Download size={17} /> Baixar modelo CSV
        </button>
      </div>
      <div className="notice info">
        Esta fase confere CEPs e associa nomes aos motoristas ativos. <strong>Não cria entregas,
        rotas nem notas fiscais e não altera limites financeiros.</strong>{' '}
        {demo ? 'Na demonstração, os dados não são enviados ao Supabase.' :
          'No acesso real, o gestor pode salvar este planejamento separado no Supabase.'}
        {' '}Após a conferência, você pode baixar a lista normalizada.
      </div>
      <div className="panel import-card">
        <label className="upload-zone">
          <input aria-label="Selecionar planilha de CEP e motorista" type="file"
            accept=".csv,.xlsx" disabled={busy} onChange={(event) => {
              void load(event.target.files?.[0]);
              event.target.value = '';
            }} />
          <span className="upload-symbol"><Upload size={28} /></span>
          <h3>Selecione sua planilha</h3>
          <p>São necessárias apenas as colunas CEP e Motorista.</p>
          <span className="btn primary">Selecionar arquivo</span>
          <small>CSV UTF-8 ou primeira aba do XLSX · até 1.000 linhas e 5 MiB</small>
        </label>
        {busy && <p role="status">Conferindo arquivo…</p>}
        {error && <p role="alert" className="notice error">{error}</p>}
        {rows.length > 0 && (
          <>
            <div className="file-summary">
              <FileSpreadsheet size={24} />
              <div>
                <strong>{fileName}</strong>
                <small>{rows.length} registros encontrados</small>
              </div>
            </div>
            <div className="mapping-grid">
              <label className="field">
                <span>Coluna do CEP</span>
                <select aria-label="Coluna do CEP" value={mapping.cep}
                  onChange={(e) => setMapping((prev) => ({ ...prev, cep: e.target.value }))}>
                  <option value="">Selecione a coluna</option>
                  {headers.map((header) => <option value={header} key={header}>{header}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Coluna do motorista</span>
                <select aria-label="Coluna do motorista" value={mapping.driver}
                  onChange={(e) => setMapping((prev) => ({ ...prev, driver: e.target.value }))}>
                  <option value="">Selecione a coluna</option>
                  {headers.map((header) => <option value={header} key={header}>{header}</option>)}
                </select>
              </label>
            </div>
            <div className="preview-stats" role="status">
              <span><b>{preview.length - errorCount}</b> registros válidos</span>
              <span><b>{errorCount}</b> registros para corrigir</span>
              <span><b>{grouped.length}</b> motoristas encontrados</span>
            </div>
            {grouped.length > 0 && (
              <p className="muted">Distribuição preliminar: {grouped.map(([name, count]) =>
                name + ' (' + count + ')').join(' · ')}</p>
            )}
            <div className="table-wrap">
              <table>
                <thead><tr><th>Linha</th><th>CEP</th><th>Motorista</th><th>Conferência</th></tr></thead>
                <tbody>
                  {preview.map((row) => (
                    <tr key={row.line}>
                      <td>{row.line}</td>
                      <td>{row.cep || '—'}</td>
                      <td>{row.driverName || '—'}</td>
                      <td>{row.errors.length ? row.errors.map((message) =>
                        <small className="text-error" key={message}>{message}</small>) :
                        <span className="muted">Pronto para exportar</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="actions">
              <button type="button" className="btn secondary" onClick={() => {
                setRows([]); setMapping({ cep: '', driver: '' }); setFileName(''); setError(''); setSavedId('');
              }}>Trocar planilha</button>
              {!demo && (
                <button type="button" className="btn primary" disabled={!allValid || busy || Boolean(savedId)}
                  onClick={() => void savePlan()}>
                  {savedId ? 'Planejamento salvo' : busy ? 'Salvando…' : 'Salvar planejamento no Supabase'}
                </button>
              )}
              <button type="button" className="btn primary" disabled={!allValid}
                onClick={() => {
                  try {
                    downloadCsv(cepDriverCsv(preview), 'ceps-motoristas-conferidos.csv');
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : 'Confira os dados.');
                  }
                }}>
                <Download size={17} /> Baixar lista conferida
              </button>
            </div>
            {savedId && <p role="status" className="notice info">Planejamento registrado no Supabase com sucesso. Identificador: {savedId}</p>}
          </>
        )}
      </div>
      {!demo && (
        <div className="panel import-card">
          <h3>Últimos planejamentos salvos</h3>
          {historyError && <p role="alert">{historyError}</p>}
          {!history.length && !historyError && <p>Não há planejamentos registrados.</p>}
          {history.length > 0 && (
            <div className="table-wrap"><table>
              <thead><tr><th>Arquivo</th><th>Registros</th><th>Data</th></tr></thead>
              <tbody>{history.map((item) => (
                <tr key={item.id}><td>{item.filename}</td><td>{item.row_count}</td>
                <td>{new Date(item.created_at).toLocaleString('pt-BR')}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}
    </section>
  );
}
