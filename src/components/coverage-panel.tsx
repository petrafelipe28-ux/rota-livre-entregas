'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { db, rpc } from '@/lib/supabase';
import { normalizedCep } from '@/lib/imports';
import type { Profile } from '@/lib/types';
import { Busy, Field, Modal } from './ui';

type Coverage = {
  id: string; version: number; driver_id: string; name: string; state: string; city: string;
  district: string | null; first_cep: string; last_cep: string;
  valid_from: string; valid_until: string | null; active: boolean;
  min_lat: number | null; max_lat: number | null; min_lng: number | null; max_lng: number | null;
};
const boundaries = [
  ['min_lat', 'Latitude mínima'], ['max_lat', 'Latitude máxima'],
  ['min_lng', 'Longitude mínima'], ['max_lng', 'Longitude máxima'],
] as const;

export default function CoveragePanel({ drivers }: { drivers: Profile[] }) {
  const [rules, setRules] = useState<Coverage[]>([]);
  const [editing, setEditing] = useState<Coverage | 'new' | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const current = editing === 'new' ? null : editing;
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error } = await db().from('delivery_coverages').select('*').order('name').order('id');
      if (error) throw error;
      setRules(data);
    } catch {
      setError('Não foi possível ler as coberturas cadastradas.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  function edit(rule: Coverage | 'new') {
    setFormError('');
    setEditing(rule);
  }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    setSaving(true);
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    try {
      const first = normalizedCep(value('first_cep'));
      const last = normalizedCep(value('last_cep'));
      if (!first || !last || last < first) throw new Error('Informe uma faixa de CEP válida, do menor ao maior.');
      if (value('valid_until') && value('valid_until') < value('valid_from'))
        throw new Error('O fim da vigência deve ser igual ou posterior ao início.');
      const area = boundaries.map(([key]) => value(key));
      if (area.some(Boolean) && !area.every(Boolean)) throw new Error('Preencha os quatro limites da área.');
      await rpc('save_delivery_coverage', {
        p_id: current?.id ?? null,
        p_version: current?.version ?? null,
        p_rule: {
          name: value('name'), driver_id: value('driver_id'), state: value('state').toUpperCase(),
          city: value('city'), district: value('district'), first_cep: first, last_cep: last,
          valid_from: value('valid_from'), valid_until: value('valid_until') || null,
          active: form.has('active'),
          ...Object.fromEntries(boundaries.map(([key], i) => [key, area[i] ? Number(area[i]) : null])),
        },
      });
      setEditing(null);
      await load();
    } catch (problem) {
      setFormError((problem as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="panel delivery-tool-panel">
      <div className="section-heading">
        <div><h2>Coberturas dos motoristas</h2><p>Cadastre uma regra por faixa de CEP e, quando necessário, por bairro. Quando houver sobreposição, o sistema compara os trajetos com paradas conferidas.</p></div>
        <button className="btn primary" onClick={() => edit('new')}><Plus size={16} /> Nova cobertura</button>
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
      {loading ? <Busy /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Região e motorista</th><th>Localidade e CEP</th><th>Vigência</th><th>Status</th><th>Ação</th></tr></thead>
            <tbody>{rules.map((rule) => (
              <tr key={rule.id}>
                <td><strong>{rule.name}</strong><small>{drivers.find((driver) => driver.id === rule.driver_id)?.name}</small></td>
                <td>{rule.city}/{rule.state}{rule.district && ` · ${rule.district}`}<small>{rule.first_cep} a {rule.last_cep}</small></td>
                <td>{rule.valid_from}{rule.valid_until && ` a ${rule.valid_until}`}</td>
                <td>{rule.active ? 'Ativa' : 'Inativa'}</td>
                <td><button className="text-btn" onClick={() => edit(rule)}>Editar <span className="sr-only">{rule.name}</span></button></td>
              </tr>
            ))}</tbody>
          </table>
          {!rules.length && <p className="table-empty">Nenhuma cobertura cadastrada.</p>}
        </div>
      )}
      {editing && (
        <Modal title={current ? 'Editar cobertura' : 'Nova cobertura'} onClose={() => !saving && setEditing(null)}>
          <form key={current?.id ?? 'new'} onSubmit={save}>
            <div className="form-grid">
              <Field label="Nome da região"><input name="name" required minLength={2} maxLength={100} defaultValue={current?.name} /></Field>
              <Field label="Motorista responsável"><select name="driver_id" required defaultValue={current?.driver_id ?? ''}>
                <option value="">Selecione</option>
                {drivers.filter((driver) => driver.role === 'driver').map((driver) => (
                  <option key={driver.id} value={driver.id}>{driver.name}{driver.active ? '' : ' · inativo'}</option>
                ))}
              </select></Field>
              <Field label="Cidade"><input name="city" required maxLength={150} defaultValue={current?.city} /></Field>
              <Field label="UF"><input name="state" required pattern="[A-Za-z]{2}" maxLength={2} defaultValue={current?.state} /></Field>
              <Field label="Bairro opcional"><input name="district" maxLength={150} defaultValue={current?.district ?? ''} /></Field>
              <Field label="CEP inicial"><input name="first_cep" inputMode="numeric" required defaultValue={current?.first_cep} /></Field>
              <Field label="CEP final"><input name="last_cep" inputMode="numeric" required defaultValue={current?.last_cep} /></Field>
              <Field label="Início da vigência"><input name="valid_from" type="date" required defaultValue={current?.valid_from} /></Field>
              <Field label="Fim da vigência opcional"><input name="valid_until" type="date" defaultValue={current?.valid_until ?? ''} /></Field>
            </div>
            <label className="checkbox-field"><input name="active" type="checkbox" defaultChecked={current?.active ?? true} /> Cobertura ativa</label>
            <details open={current?.min_lat != null}>
              <summary>Limites geográficos opcionais</summary>
              <p className="muted">Informe uma área retangular de fonte confiável. Ela será usada apenas com coordenadas conferidas.</p>
              <div className="form-grid">{boundaries.map(([key,label]) => (
                <Field key={key} label={label}><input name={key} type="number" step="any" defaultValue={current?.[key] ?? ''} /></Field>
              ))}</div>
            </details>
            {formError && <p className="notice error" role="alert">{formError}</p>}
            <button className="btn primary" disabled={saving}>{saving ? <Busy /> : 'Salvar cobertura'}</button>
          </form>
        </Modal>
      )}
    </section>
  );
}
