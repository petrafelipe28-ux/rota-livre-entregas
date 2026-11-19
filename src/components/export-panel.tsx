'use client';

import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { downloadDeliveries, exportRows, type ExportFilters } from '@/lib/delivery-export';
import { isDemo } from '@/lib/demo';
import { statusLabel, type Delivery, type Profile, type Route } from '@/lib/types';
import { Busy, Field } from './ui';

export default function ExportPanel({ deliveries, routes, drivers }: {
  deliveries: Delivery[]; routes: Route[]; drivers: Profile[];
}) {
  const [filters, setFilters] = useState<ExportFilters>({});
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rows = useMemo(() => exportRows(deliveries, routes, drivers, filters), [deliveries, routes, drivers, filters]);
  const reversed = !!(filters.from && filters.to && filters.from > filters.to);
  const regions = [...new Set([...routes.map((route) => route.region), ...deliveries.map((delivery) => delivery.coverage_region)]
    .filter((region): region is string => Boolean(region)))].sort();
  function setFilter(key: keyof ExportFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }
  async function download(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await downloadDeliveries(rows, format, isDemo());
    } catch {
      setError('Não foi possível gerar o arquivo. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel delivery-tool-panel">
      <div className="section-heading"><div><h2>Exportar entregas</h2><p>Filtre os registros e escolha o formato do arquivo.</p></div></div>
      <form onSubmit={download}>
        <div className="form-grid">
          <Field label="Motorista"><select value={filters.driver ?? ''} onChange={(e) => setFilter('driver', e.target.value)}>
            <option value="">Todos</option>
            {drivers.filter((driver) => driver.role === 'driver').map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
          </select></Field>
          <Field label="Rota"><select value={filters.route ?? ''} onChange={(e) => setFilter('route', e.target.value)}>
            <option value="">Todas</option>
            {routes.map((route) => <option key={route.id} value={route.id}>{route.name} · {route.planned_date}</option>)}
          </select></Field>
          <Field label="Região"><select value={filters.region ?? ''} onChange={(e) => setFilter('region', e.target.value)}>
            <option value="">Todas</option>{regions.map((region) => <option key={region}>{region}</option>)}
          </select></Field>
          <Field label="Status da entrega"><select value={filters.status ?? ''} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">Todos</option>{Object.entries(statusLabel).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
          </select></Field>
          <Field label="Data da rota"><input type="date" value={filters.date ?? ''} onChange={(e) => setFilter('date', e.target.value)} /></Field>
          <Field label="Formato"><select value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
            <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV (.csv)</option>
          </select></Field>
          <Field label="Data prevista inicial"><input type="date" value={filters.from ?? ''} onChange={(e) => setFilter('from', e.target.value)} /></Field>
          <Field label="Data prevista final"><input type="date" value={filters.to ?? ''} onChange={(e) => setFilter('to', e.target.value)} /></Field>
        </div>
        <p aria-live="polite">{rows.length} entrega(s) no arquivo</p>
        {(error || reversed) && <p className="notice error" role="alert">{error || 'O fim do período deve ser igual ou posterior ao início.'}</p>}
        <div className="actions">
          <button className="btn secondary" type="button" onClick={() => setFilters({})}>Limpar filtros</button>
          <button className="btn primary" disabled={busy || reversed || !rows.length}>{busy ? <Busy /> : <><Download size={17} /> Baixar entregas</>}</button>
        </div>
      </form>
    </section>
  );
}
