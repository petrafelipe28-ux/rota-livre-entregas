'use client';

import { useState } from 'react';
import { isDemo } from '@/lib/demo';
import type { Delivery, Profile, Route } from '@/lib/types';
import ImportPanel from './import-panel';
import ExportPanel from './export-panel';
import CoveragePanel from './coverage-panel';
import DistributionPanel from './distribution-panel';

const tabs = [
  ['import', 'Importar'], ['export', 'Exportar'], ['distribution', 'Distribuição automática'],
  ['pending', 'Pendências'], ['coverages', 'Coberturas'],
] as const;
type Tab = typeof tabs[number][0];

export default function DeliveryOperations({ routes, deliveries, people, onRefresh }: {
  routes: Route[]; deliveries: Delivery[]; people: Profile[]; onRefresh: () => Promise<void>;
}) {
  const [view, setView] = useState<Tab>('import');
  const [prepared, setPrepared] = useState('');
  const demo = isDemo();
  const distribution = view === 'distribution' || view === 'pending';
  return (
    <div className="delivery-operations">
      <div className="delivery-tools-nav" role="group" aria-label="Operações com entregas">
        {tabs.map(([id,label]) => (
          <button key={id} type="button" className="btn secondary" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>
        ))}
      </div>
      <div hidden={view !== 'import'}>
        <ImportPanel routes={routes} drivers={people} onDone={onRefresh}
          onPrepared={(id) => { setPrepared(id); setView('distribution'); }} />
      </div>
      {view === 'export' && <ExportPanel routes={routes} deliveries={deliveries} drivers={people} />}
      {demo && (distribution || view === 'coverages') && (
        <section className="panel delivery-tool-panel">
          <h2>{tabs.find(([id]) => id === view)?.[1]}</h2>
          <p className="notice info">Use a operação autenticada com a migration 005 para cadastrar coberturas e distribuir lotes. Na demonstração, a importação manual e a exportação usam entregas fictícias.</p>
        </section>
      )}
      {!demo && view === 'coverages' && <CoveragePanel drivers={people} />}
      {!demo && distribution && <DistributionPanel key={prepared} people={people} routes={routes} initialId={prepared} pendingOnly={view === 'pending'} onApproved={onRefresh} />}
    </div>
  );
}
