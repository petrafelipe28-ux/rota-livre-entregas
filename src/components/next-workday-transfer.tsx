'use client';
import { useState } from 'react';
import type { Delivery, Route } from '@/lib/types';
import { rpc } from '@/lib/supabase';
import { Busy, Modal } from './ui';

type ExceptionDay = { date: string; working: boolean; kind?: 'off' | 'holiday' | 'working'; reason: string };
type CalendarResult = { version: number; weekdays: number[]; exceptions: ExceptionDay[] };
type Target = { id: string; name: string; version: number };
type FirstDeparturePreview = {
  source: string;
  driver: string;
  source_date: string;
  destination_date: string;
  can_create: boolean;
  existing: Array<{ id: string; name: string; state: string; released: boolean }>;
};
type Preview = {
  source: string; source_version: number; driver: string;
  source_date: string; destination_date: string;
  targets: Target[]; target: string | null; target_version: number | null;
  can_create: boolean; count: number;
  selected_cents: string; existing_cents: string; projected_cents: string;
  limit_cents: string | null; balance_cents: string | null;
  capacity_ok: boolean;
};
const days = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const currency = (cents: string | number | null) =>
  cents === null ? 'Sem limite definido' :
    new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
      .format(Number(cents) / 100);

export default function NextWorkdayTransfer({
  route, items, onRefresh, notify, disabled = false, createOnly = false,
}: {
  route: Route;
  items: Delivery[];
  onRefresh: () => Promise<void>;
  notify: (message: string, error?: boolean) => void;
  disabled?: boolean;
  createOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [createMode, setCreateMode] = useState(false);
  const [firstPreview, setFirstPreview] = useState<FirstDeparturePreview | null>(null);
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selectedTarget, setSelectedTarget] = useState('');
  const [createTarget, setCreateTarget] = useState(false);
  const [reason, setReason] = useState('limit');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editingCalendar, setEditingCalendar] = useState(false);
  const [calendar, setCalendar] = useState<CalendarResult>({ version: 0, weekdays: [], exceptions: [] });
  const [exceptionDate, setExceptionDate] = useState('');
  const [exceptionKind, setExceptionKind] = useState<'off' | 'holiday' | 'working'>('off');
  const [exceptionReason, setExceptionReason] = useState('');

  const pending = items.filter((delivery) => delivery.status === 'pending');
  const canSelect = route.state === 'planned' && !route.released && pending.length > 0;
  const chosenTarget = preview?.targets.find((target) => target.id === selectedTarget);
  const canTransfer = Boolean(
    preview && preview.capacity_ok && confirmed && !busy &&
    ((chosenTarget && !createTarget) || (createTarget && preview.can_create && !chosenTarget)),
  );

  function reset() {
    setOpen(false);
    setCreateMode(false);
    setFirstPreview(null);
    setConfirmCreate(false);
    setIds([]);
    setPreview(null);
    setSelectedTarget('');
    setCreateTarget(false);
    setConfirmed(false);
    setEditingCalendar(false);
    setError('');
  }
  function toggle(id: string, selected: boolean) {
    setIds((prev) => selected ? [...prev, id] : prev.filter((item) => item !== id));
    setPreview(null);
    setConfirmed(false);
  }
  async function requestFirstDeparturePreview() {
    setBusy(true);
    setError('');
    setFirstPreview(null);
    setConfirmCreate(false);
    try {
      const result = await rpc('preview_next_workday_first_departure', {
        p_source: route.id,
        p_source_version: route.version,
      }) as FirstDeparturePreview;
      setFirstPreview(result);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function createFirstDeparture() {
    if (!firstPreview?.can_create || !confirmCreate || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await rpc('create_next_workday_first_departure', {
        p_source: route.id,
        p_source_version: route.version,
        p_expected_date: firstPreview.destination_date,
      }) as { target: string; destination_date: string };
      reset();
      notify('1ª saída criada para ' + result.destination_date + '. Abra a nova rota para organizar entregas.');
      await onRefresh();
    } catch (problem) {
      setFirstPreview(null);
      setConfirmCreate(false);
      setError((problem as Error).message + ' Consulte novamente a data antes de criar.');
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  function openCreateModal() {
    reset();
    setCreateMode(true);
    setOpen(true);
    void requestFirstDeparturePreview();
  }

  async function loadCalendar() {
    setError('');
    setBusy(true);
    try {
      const result = await rpc('get_driver_work_calendar', { p_driver: route.driver_id });
      const record = result as CalendarResult;
      setCalendar({
        version: Number.isInteger(record?.version) ? record.version : 0,
        weekdays: Array.isArray(record?.weekdays) ? record.weekdays : [],
        exceptions: Array.isArray(record?.exceptions) ? record.exceptions : [],
      });
      setEditingCalendar(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveCalendar() {
    if (!calendar.weekdays.length) {
      setError('Escolha pelo menos um dia de trabalho.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await rpc('save_driver_work_calendar', {
        p_route: route.id,
        p_weekdays: [...calendar.weekdays].sort((a, b) => a - b),
        p_exceptions: calendar.exceptions,
        p_expected_version: calendar.version,
      });
      setEditingCalendar(false);
      setPreview(null);
      setConfirmed(false);
      notify('Agenda do motorista salva.');
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function requestPreview(target: string | null = null) {
    if (!ids.length) {
      setError('Selecione pelo menos uma entrega pendente.');
      return;
    }
    setBusy(true);
    setError('');
    setConfirmed(false);
    try {
      const result = await rpc('preview_next_workday_transfer', {
        p_source: route.id,
        p_source_version: route.version,
        p_ids: ids,
        p_target: target,
      }) as Preview;
      setPreview(result);
      if (target && result.targets.some((item) => item.id === target)) {
        setSelectedTarget(target);
        setCreateTarget(false);
      } else if (result.targets.length === 1) {
        setSelectedTarget(result.targets[0].id);
        setCreateTarget(false);
      } else {
        setSelectedTarget('');
        setCreateTarget(result.targets.length === 0 && result.can_create);
      }
    } catch (e) {
      setPreview(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function transfer() {
    if (!preview || !canTransfer) return;
    setBusy(true);
    setError('');
    try {
      const result = await rpc('transfer_deliveries_next_workday', {
        p_source: route.id,
        p_source_version: route.version,
        p_ids: ids,
        p_target: createTarget ? null : chosenTarget?.id,
        p_target_version: createTarget ? null : chosenTarget?.version,
        p_create_target: createTarget,
        p_reason: reason,
      }) as { count: number; destination_date: string };
      reset();
      notify(result.count + ' entrega(s) transferida(s) para ' + result.destination_date + '.');
      await onRefresh();
    } catch (e) {
      setPreview(null);
      setConfirmed(false);
      setError((e as Error).message + ' Consulte novamente a prévia.');
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="btn primary" type="button" disabled={disabled}
        onClick={openCreateModal}>
        Criar 1ª saída do próximo dia de trabalho
      </button>
      {!createOnly && (
        <button className="btn secondary" type="button" disabled={disabled || !canSelect}
          onClick={() => { reset(); setOpen(true); }}>
          Mover entregas para o próximo dia de trabalho
        </button>
      )}
      {open && (
        <Modal title={createMode ? 'Criar a 1ª saída do próximo dia' : 'Transferir para o próximo dia de trabalho'}
          onClose={() => { if (!busy) reset(); }}>
          <p className="muted">
            {createMode
              ? 'Crie uma rota vazia e planejada para o próximo dia de trabalho do mesmo motorista, sem movimentar entregas ou valores financeiros.'
              : 'Somente gestor. Mesmo motorista, próxima data de trabalho e primeira saída ainda não liberada.'}
          </p>
          <p><strong>Origem:</strong> {route.name} · {route.planned_date}</p>
          {error && <p className="notice error" role="alert">{error}</p>}
          {editingCalendar ? (
            <section>
              <h3>Agenda de trabalho do motorista</h3>
              <p className="muted">Dias habituais (segunda a domingo). Folgas, feriados e dias extraordinários são exceções por data.</p>
              <div className="actions" role="group" aria-label="Dias da semana">
                {days.map((label, index) => {
                  const day = index + 1;
                  return (
                    <label key={day} style={{ marginRight: 10 }}>
                      <input type="checkbox" checked={calendar.weekdays.includes(day)}
                        onChange={(e) => setCalendar((prev) => ({
                          ...prev,
                          weekdays: e.target.checked
                            ? [...prev.weekdays, day] : prev.weekdays.filter((x) => x !== day),
                        }))} /> {label}
                    </label>
                  );
                })}
              </div>
              <h3>Folgas, feriados e exceções</h3>
              {calendar.exceptions.map((entry) => (
                <div className="actions" key={entry.date}>
                  <span>{entry.date}: {entry.kind === 'holiday' ? 'Feriado' : entry.working ? 'Trabalha (extra)' : 'Folga'} {entry.reason && '· ' + entry.reason}</span>
                  <button className="btn secondary" disabled={busy}
                    onClick={() => setCalendar((prev) => ({
                      ...prev, exceptions: prev.exceptions.filter((d) => d.date !== entry.date),
                    }))}>Remover</button>
                </div>
              ))}
              <label className="field"><span>Data da exceção</span>
                <input type="date" value={exceptionDate} onChange={(e) => setExceptionDate(e.target.value)} />
              </label>
              <label className="field"><span>Tipo de exceção</span>
                <select value={exceptionKind}
                  onChange={(e) => setExceptionKind(e.target.value as 'off' | 'holiday' | 'working')}>
                  <option value="off">Folga (não trabalha)</option>
                  <option value="holiday">Feriado (não trabalha)</option>
                  <option value="working">Dia extraordinário de trabalho</option>
                </select>
              </label>
              <label className="field"><span>Observação (opcional)</span>
                <input maxLength={200} value={exceptionReason}
                  onChange={(e) => setExceptionReason(e.target.value)} />
              </label>
              <button className="btn secondary" disabled={!exceptionDate || busy}
                onClick={() => {
                  if (!exceptionDate) return;
                  setCalendar((prev) => ({
                    ...prev,
                    exceptions: [...prev.exceptions.filter((d) => d.date !== exceptionDate),
                      { date: exceptionDate, kind: exceptionKind,
                        working: exceptionKind === 'working', reason: exceptionReason }]
                      .sort((a, b) => a.date.localeCompare(b.date)),
                  }));
                  setExceptionDate('');
                  setExceptionKind('off');
                  setExceptionReason('');
                }}>Adicionar exceção</button>
              <div className="actions">
                <button className="btn secondary" disabled={busy}
                  onClick={() => setEditingCalendar(false)}>Voltar</button>
                <button className="btn primary" disabled={busy} onClick={() => void saveCalendar()}>
                  {busy ? <Busy /> : 'Salvar agenda'}
                </button>
              </div>
            </section>
          ) : createMode ? (
            <section className="next-day-create-panel">
              <div className="actions">
                <button type="button" className="btn secondary" disabled={busy}
                  onClick={() => void loadCalendar()}>Configurar agenda do motorista</button>
                <button type="button" className="btn secondary" disabled={busy}
                  onClick={() => void requestFirstDeparturePreview()}>
                  Consultar data do próximo dia
                </button>
              </div>
              {busy && <p role="status">Conferindo a próxima data de trabalho…</p>}
              {firstPreview && (
                <>
                  <p><strong>Data de destino:</strong> {firstPreview.destination_date}</p>
                  <p><strong>Saída:</strong> 1ª saída do motorista, inicialmente vazia e não liberada.</p>
                  {firstPreview.can_create ? (
                    <>
                      <p>Não existe outra primeira saída nessa data. Você pode criar a rota.</p>
                      <label className="next-day-confirm">
                        <input type="checkbox" checked={confirmCreate}
                          onChange={(event) => setConfirmCreate(event.target.checked)} />
                        {' '}Confirmo a criação da 1ª saída para esta data e este motorista.
                      </label>
                      <div className="actions">
                        <button type="button" className="btn secondary" disabled={busy} onClick={reset}>
                          Cancelar
                        </button>
                        <button type="button" className="btn primary"
                          disabled={busy || !confirmCreate} onClick={() => void createFirstDeparture()}>
                          {busy ? <Busy /> : 'Confirmar e criar 1ª saída'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="notice info" role="status">
                      A primeira saída deste motorista já existe nessa data:
                      {' '}{firstPreview.existing.map((r) => r.name).join(', ')}.
                      Nenhuma rota duplicada será criada.
                    </p>
                  )}
                </>
              )}
            </section>
          ) : (
            <>
              <div className="actions">
                <button className="btn secondary" disabled={busy}
                  onClick={() => void loadCalendar()}>Configurar agenda do motorista</button>
              </div>
              <h3>Selecione as entregas pendentes</h3>
              {pending.map((delivery) => (
                <label key={delivery.id} className="field">
                  <span>
                    <input type="checkbox" checked={ids.includes(delivery.id)}
                      onChange={(e) => toggle(delivery.id, e.target.checked)} />
                    {' '}{delivery.customer} · NF {delivery.invoice_number || 'não informada'}
                    {' · '}{delivery.invoice_amount === null || delivery.invoice_amount === undefined
                      ? 'Valor não informado'
                      : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(delivery.invoice_amount)}
                  </span>
                </label>
              ))}
              <p><strong>{ids.length}</strong> entrega(s) selecionada(s).</p>
              <button className="btn secondary" disabled={busy || ids.length === 0}
                onClick={() => void requestPreview()}>Consultar prévia financeira</button>
              {preview && (
                <section>
                  <h3>Prévia do destino</h3>
                  <p><strong>Próximo dia de trabalho:</strong> {preview.destination_date}</p>
                  <label className="field"><span>Primeira saída de destino</span>
                    <select value={createTarget ? '__create__' : selectedTarget}
                      onChange={(e) => {
                        const value = e.target.value;
                        setCreateTarget(value === '__create__');
                        setSelectedTarget(value === '__create__' ? '' : value);
                        setConfirmed(false);
                      }}>
                      <option value="">Escolha o destino</option>
                      {preview.targets.map((target) => (
                        <option key={target.id} value={target.id}>{target.name}</option>
                      ))}
                      {preview.can_create && <option value="__create__">Criar nova rota planejada na primeira saída</option>}
                    </select>
                  </label>
                  <p>NF-e selecionadas: <strong>{currency(preview.selected_cents)}</strong></p>
                  <p>Já previsto no destino: <strong>{currency(preview.existing_cents)}</strong></p>
                  <p>Total projetado: <strong>{currency(preview.projected_cents)}</strong></p>
                  <p>Limite financeiro: <strong>{currency(preview.limit_cents)}</strong></p>
                  <p>Saldo restante: <strong>{currency(preview.balance_cents)}</strong></p>
                  {!preview.capacity_ok && (
                    <p className="notice error" role="alert">O lote ultrapassa o limite financeiro da saída.</p>
                  )}
                  <label className="field"><span>Motivo da transferência</span>
                    <select value={reason} onChange={(e) => setReason(e.target.value)}>
                      <option value="limit">Replanejamento por limite financeiro</option>
                      <option value="operational">Replanejamento operacional</option>
                      <option value="manager">Solicitação do gestor</option>
                    </select>
                  </label>
                  <label>
                    <input type="checkbox" checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)} />
                    {' '}Conferi motorista, data, entregas, valores e destino.
                  </label>
                  <p className="muted">A confirmação recalcula e verifica tudo novamente no banco. Se qualquer entrega falhar, o lote inteiro será cancelado.</p>
                  <div className="actions">
                    <button className="btn secondary" disabled={busy} onClick={reset}>Cancelar</button>
                    <button className="btn primary" disabled={!canTransfer} onClick={() => void transfer()}>
                      {busy ? <Busy /> : 'Confirmar transferência'}
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </Modal>
      )}
    </>
  );
}
