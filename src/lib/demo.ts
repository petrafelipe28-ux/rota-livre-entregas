import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import type { Delivery, Event, Profile, Route, Vehicle, Status } from './types';
import { duplicateKeys, type ImportRow } from './imports';
import { samePlanningDay } from './driver-routes';
import { nextDriverWorkday, type DriverWorkCalendar } from './driver-work-calendar';

// Exclusivo de /demo. Não cria conexão HTTP, sessão Supabase ou usuários reais.
export const DEMO_KEY = 'rota-livre:demo:v1';
export const DEMO_MANAGER = 'demo-manager';
type Tables = {
  profiles: Profile[];
  routes: Route[];
  deliveries: Delivery[];
  vehicles: Vehicle[];
  events: Event[];
};
type DemoState = Tables & { schema: 1; actor: string | null; calendars?: Record<string, DriverWorkCalendar> };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
type Row = Record<string, unknown>;
export function isDemo() {
  return (
    typeof window !== 'undefined' &&
    /^\/demo(?:\/|$)/.test(window.location.pathname)
  );
}
export function seedDemo(): DemoState {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const profiles: Profile[] = [
    {
      id: DEMO_MANAGER,
      name: 'Marina Costa · demonstração',
      role: 'manager',
      active: true,
    },
    {
      id: 'demo-driver-ana',
      name: 'Ana Lima · demonstração',
      role: 'driver',
      active: true,
    },
    {
      id: 'demo-driver-bruno',
      name: 'Bruno Alves · demonstração',
      role: 'driver',
      active: true,
    },
  ];
  const vehicles = [
    { id: 'demo-van', name: 'Van de demonstração', plate: 'DEMO001' },
    { id: 'demo-truck', name: 'Caminhão de demonstração', plate: 'DEMO002' },
  ];
  const routes: Route[] = [
    {
      id: 'demo-route-centro',
      name: 'Centro · manhã',
      region: 'Centro e Vila Aurora · cenário fictício',
      planned_date: date,
      driver_id: profiles[1].id,
      vehicle_id: vehicles[0].id,
      released: true,
      state: 'planned',
      version: 1,
    },
    {
      id: 'demo-route-jardins',
      name: 'Jardins · tarde',
      region: 'Jardim das Flores · cenário fictício',
      planned_date: date,
      driver_id: profiles[1].id,
      vehicle_id: vehicles[0].id,
      released: true,
      state: 'planned',
      version: 1,
    },
    {
      id: 'demo-route-norte',
      name: 'Vila Aurora · em operação',
      region: 'Vila Aurora · cenário fictício',
      planned_date: date,
      driver_id: profiles[2].id,
      vehicle_id: vehicles[1].id,
      released: true,
      state: 'in_progress',
      version: 1,
    },
    {
      id: 'demo-route-draft',
      name: 'Rota em preparação',
      region: 'Centro · ainda não liberada',
      planned_date: date,
      driver_id: profiles[1].id,
      vehicle_id: null,
      released: false,
      state: 'planned',
      version: 1,
    },
  ];
  const samples: [string, string, number, number][] = [
    ['Mercado Primavera', 'Rua das Palmeiras, 120', -23.551, -46.652],
    ['Padaria Bom Dia', 'Avenida Aurora, 85', -23.544, -46.645],
    ['Empório das Flores', 'Rua dos Ipês, 310', -23.559, -46.638],
    ['Farmácia Horizonte', 'Rua das Acácias, 42', -23.548, -46.631],
    ['Papelaria Nova Página', 'Avenida Central, 200', -23.563, -46.652],
    ['Café da Praça', 'Praça do Encontro, 15', -23.556, -46.625],
  ];
  const deliveries: Delivery[] = routes.flatMap((r, routeIndex) =>
    samples
      .slice(0, routeIndex === 0 ? 6 : routeIndex === 3 ? 0 : 3)
      .map(([customer, address, lat, lng], index) => ({
        id: `demo-stop-${routeIndex}-${index}`,
        route_id: r.id,
        position: index + 1,
        customer: customer + ' · fictício',
        address,
        district: routeIndex === 1 ? 'Jardim das Flores' : index % 2 ? 'Vila Aurora' : 'Centro',
        postal_code: '00000000',
        city: 'Cidade Demonstração',
        state: 'SP',
        order_number: `DEMO-${routeIndex + 1}-${index + 1}`,
        invoice_number: `DEMO-${routeIndex + 1}0${index + 1}`,
        invoice_series: 'DEMO',
        invoice_amount: [1250.90, 480, 0, null, 230.50, 345.25][index],
        order_amount: [1299, null, 0, null, 250.50, 360][index],
        nfe_key: '',
        volumes: [3, 2, 5, 1, 4, 2][index],
        weight: [12.5, 4, 16, 2.5, 8, 6][index],
        phone: '',
        lat: lat + routeIndex * 0.0005,
        lng: lng + routeIndex * 0.0005,
        address_verified: true,
        address_note:
          'Local e coordenadas ilustrativos; não representam um cliente real.',
        status:
          routeIndex === 2
            ? index === 0
              ? 'delivered'
              : index === 1
                ? 'failed'
                : 'pending'
            : 'pending',
        notes:
          routeIndex === 2 && index === 1
            ? 'Cliente fictício ausente; ocorrência demonstrativa.'
            : '',
        scheduled_date: date,
        updated_at: new Date().toISOString(),
      })),
  );
  return {
    schema: 1,
    actor: DEMO_MANAGER,
    calendars: {
      'demo-driver-ana': { weekdays: [1, 2, 3, 4, 5], exceptions: [] },
      'demo-driver-bruno': { weekdays: [1, 2, 3, 4, 5], exceptions: [] },
    },
    profiles,
    routes,
    deliveries,
    vehicles,
    events: routes.map((r) => ({
      id: `demo-event-${r.id}`,
      route_id: r.id,
      delivery_id: null,
      actor_id: DEMO_MANAGER,
      kind: 'route_created',
      data: { demo: true },
      created_at: new Date().toISOString(),
    })),
  };
}
export class DemoStore {
  private state: DemoState;
  private listeners = new Set<(session: Session | null) => void>();
  constructor(private storage?: Storage) {
    let saved: DemoState | undefined;
    try {
      const raw = storage?.getItem(DEMO_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed.schema === 1 &&
          ['profiles', 'routes', 'deliveries', 'vehicles', 'events'].every(
            (k) => Array.isArray(parsed[k]),
          )
        )
          saved = parsed;
      }
    } catch {
      /* Dados locais inválidos não impedem reiniciar o cenário. */
    }
    this.state = saved ?? seedDemo();
  }
  private persist() {
    this.storage?.setItem(DEMO_KEY, JSON.stringify(this.state));
  }
  session(): Session | null {
    const profile = this.state.profiles.find((p) => p.id === this.state.actor);
    if (!profile) return null;
    const user: User = {
      id: profile.id,
      email: `${profile.id}@example.invalid`,
      aud: 'demo-local',
      role: 'demo',
      app_metadata: { demo: true },
      user_metadata: { name: profile.name },
      created_at: '2026-11-16T12:00:00Z',
    };
    return {
      user,
      access_token: 'DEMO-LOCAL-NAO-E-UM-JWT',
      refresh_token: '',
      expires_in: 0,
      token_type: 'bearer',
    };
  }
  subscribe(callback: (session: Session | null) => void) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
  actors() {
    return structuredClone(this.state.profiles.filter((p) => p.active));
  }
  choose(id: string | null) {
    if (id && !this.state.profiles.some((p) => p.id === id && p.active))
      throw new Error('Perfil demonstrativo indisponível.');
    this.state.actor = id;
    this.persist();
    this.listeners.forEach((fn) => fn(this.session()));
  }
  reset() {
    this.state = seedDemo();
    this.persist();
    this.listeners.forEach((fn) => fn(this.session()));
  }
  private manager() {
    if (
      this.state.profiles.find((p) => p.id === this.state.actor && p.active)
        ?.role !== 'manager'
    )
      throw new Error('Use o perfil de gestor da demonstração.');
  }
  private allowed(route: Route) {
    return this.state.profiles.some(
      (p) =>
        p.id === this.state.actor &&
        p.active &&
        (p.role === 'manager' || (route.driver_id === p.id && route.released)),
    );
  }
  select(table: keyof Tables): Row[] {
    const manager = this.state.profiles.some(
      (p) => p.id === this.state.actor && p.active && p.role === 'manager',
    );
    const ids = new Set(
      this.state.routes.filter((r) => this.allowed(r)).map((r) => r.id),
    );
    const rows = this.state[table].filter((item) =>
      table === 'profiles'
        ? manager || item.id === this.state.actor
        : table === 'routes'
          ? ids.has(item.id)
          : table === 'vehicles'
            ? manager ||
              this.state.routes.some(
                (r) => ids.has(r.id) && r.vehicle_id === item.id,
              )
            : ids.has((item as Delivery | Event).route_id),
    );
    return structuredClone(rows) as unknown as Row[];
  }
  createDriver(name: string) {
    this.manager();
    this.state.profiles.push({
      id: crypto.randomUUID(),
      name: name + ' · demonstração',
      role: 'driver',
      active: true,
    });
    this.persist();
  }
  activate(id: string, active: boolean) {
    this.manager();
    const driver = this.state.profiles.find(
      (p) => p.id === id && p.role === 'driver',
    );
    if (!driver) throw new Error('Motorista inexistente.');
    driver.active = active;
    this.persist();
  }
  insertVehicle(value: Row) {
    this.manager();
    if (this.state.vehicles.some((v) => v.plate === value.plate))
      throw new Error('Placa repetida na demonstração.');
    this.state.vehicles.push({
      id: crypto.randomUUID(),
      name: String(value.name),
      plate: String(value.plate),
    });
    this.persist();
  }
  rpc(name: string, a: Record<string, unknown>): unknown {
    const previous = structuredClone(this.state);
    try {
      const result = this.mutate(name, a);
      this.persist();
      return result;
    } catch (error) {
      this.state = previous;
      throw error;
    }
  }
  private mutate(name: string, a: Record<string, unknown>): unknown {
    if (name === 'get_driver_work_calendar') {
      this.manager();
      return structuredClone(this.state.calendars?.[String(a.p_driver)]
        ?? { weekdays: [], exceptions: [] });
    }
    if (name === 'preview_next_workday_transfer') {
      this.manager();
      return this.demoNextWorkdayPreview(a);
    }
    if (name === 'create_route') {
      this.manager();
      if (
        !this.state.profiles.some(
          (p) => p.id === a.p_driver && p.role === 'driver' && p.active,
        )
      )
        throw new Error('Escolha um motorista ativo.');
      const id = crypto.randomUUID();
      this.state.routes.push({
        id,
        name: String(a.p_name),
        region: String(a.p_region ?? ''),
        planned_date: String(a.p_date),
        driver_id: String(a.p_driver),
        vehicle_id: a.p_vehicle ? String(a.p_vehicle) : null,
        released: false,
        state: 'planned',
        version: 1,
      });
      this.event(id, 'route_created');
      return id;
    }
    const delivery = this.state.deliveries.find((d) => d.id === a.p_delivery);
    const route = this.state.routes.find(
      (r) => r.id === (a.p_route ?? a.p_source ?? delivery?.route_id),
    );
    if (!route || !this.allowed(route))
      throw new Error('Rota indisponível para este perfil demonstrativo.');
    if ((a.p_version ?? a.p_source_version) !== route.version)
      throw new Error('Rota alterada. Recarregue antes de continuar.');
    const stops = this.state.deliveries
      .filter((d) => d.route_id === route.id)
      .sort((a, b) => a.position - b.position);
    if (name === 'save_driver_work_calendar') {
      this.manager();
      const weekdays = a.p_weekdays as number[];
      const exceptions = a.p_exceptions as DriverWorkCalendar['exceptions'];
      if (!Array.isArray(weekdays) || !weekdays.length ||
        weekdays.some((x) => !Number.isInteger(x) || x < 1 || x > 7) ||
        new Set(weekdays).size !== weekdays.length ||
        !Array.isArray(exceptions) || exceptions.length > 128 ||
        new Set(exceptions.map((x) => x.date)).size !== exceptions.length) {
        throw new Error('Agenda inválida.');
      }
      this.state.calendars ??= {};
      this.state.calendars[route.driver_id] = {
        weekdays: [...weekdays],
        exceptions: structuredClone(exceptions),
      };
      this.event(route.id, 'driver_calendar_saved', { driver: route.driver_id });
      return null;
    }
    if (name === 'transfer_deliveries_next_workday') {
      this.manager();
      const preview = this.demoNextWorkdayPreview(a);
      if (!preview.capacity_ok) throw new Error('Capacidade financeira insuficiente.');
      const targetId = a.p_target as string | null;
      const create = a.p_create_target === true;
      if (create === Boolean(targetId)) throw new Error('Escolha um destino ou autorize a criação.');
      let target = this.state.routes.find((r) => r.id === targetId);
      if (create) {
        if (!preview.can_create) throw new Error('Já existe rota inicial.');
        target = {
          id: crypto.randomUUID(),
          name: route.name + ' · próximo dia',
          region: route.region,
          planned_date: preview.destination_date,
          driver_id: route.driver_id,
          vehicle_id: route.vehicle_id,
          state: 'planned',
          released: false,
          version: 1,
        };
        this.state.routes.push(target);
        this.event(target.id, 'route_created', { next_workday: true });
      }
      if (!target || target.version !== a.p_target_version && !create ||
          !preview.targets.some((r) => r.id === target!.id) && !create)
        throw new Error('Destino alterado ou inválido. Recarregue.');
      const ids = a.p_ids as string[];
      const selected = stops.filter((d) => ids.includes(d.id));
      let position = Math.max(0, ...this.state.deliveries
        .filter((d) => d.route_id === target.id).map((d) => d.position));
      const operation = crypto.randomUUID();
      for (const stop of selected) {
        stop.route_id = target.id;
        stop.position = ++position;
        stop.updated_at = new Date().toISOString();
        this.event(route.id, 'next_workday_moved_out', {
          operation, destination_date: preview.destination_date,
          target: target.id, reason: a.p_reason,
        }, stop.id);
        this.event(target.id, 'next_workday_moved_in', {
          operation, destination_date: preview.destination_date,
          source: route.id, reason: a.p_reason,
        }, stop.id);
      }
      this.state.deliveries.filter((d) => d.route_id === route.id)
        .sort((a, b) => a.position - b.position)
        .forEach((d, i) => { d.position = i + 1; });
      target.version++;
      route.version++;
      return { operation, count: selected.length, target: target.id,
        source: route.id, destination_date: preview.destination_date };
    }
    if (name === 'move_planned_delivery') {
      this.manager();
      const target = this.state.routes.find((r) => r.id === a.p_target);
      if (!target || !samePlanningDay(route, target))
        throw new Error('Escolha rotas planejadas do mesmo motorista e da mesma data.');
      if (target.version !== a.p_target_version)
        throw new Error('Rota alterada. Recarregue antes de continuar.');
      if (!delivery || delivery.route_id !== route.id || delivery.status !== 'pending')
        throw new Error('Escolha uma entrega pendente da rota.');
      const destinationPosition = this.state.deliveries.reduce(
        (last, item) => item.route_id === target.id ? Math.max(last, item.position) : last, 0,
      ) + 1;
      stops.filter((item) => item.position > delivery.position).forEach((item) => item.position--);
      delivery.route_id = target.id;
      delivery.position = destinationPosition;
      delivery.updated_at = new Date().toISOString();
      target.version++;
      this.event(route.id, 'delivery_moved_out', {}, delivery.id);
      this.event(target.id, 'delivery_moved_in', {}, delivery.id);
    } else if (name === 'reorder_deliveries') {
      if (route.state === 'completed') throw new Error('Rota já concluída.');
      const ids = a.p_ids as string[];
      if (
        !Array.isArray(ids) ||
        ids.length !== stops.length ||
        new Set(ids).size !== stops.length ||
        stops.some((d) => !ids.includes(d.id))
      )
        throw new Error(
          'A sequência deve conter todas as entregas exatamente uma vez.',
        );
      if (
        stops.some(
          (d) => d.status === 'delivered' && ids[d.position - 1] !== d.id,
        )
      )
        throw new Error('Entregas concluídas mantêm sua posição.');
      stops.forEach((d) => (d.position = ids.indexOf(d.id) + 1));
      this.event(route.id, 'sequence_changed', { sequence: ids });
    } else if (name === 'start_route') {
      if (!route.released || route.state !== 'planned' || !stops.length)
        throw new Error(
          'A rota precisa estar liberada, planejada e conter entregas.',
        );
      if (
        this.state.routes.some(
          (r) => r.driver_id === route.driver_id && r.state === 'in_progress',
        )
      )
        throw new Error('Este motorista já tem uma rota em andamento.');
      route.state = 'in_progress';
      this.event(route.id, 'route_started');
    } else if (name === 'configure_route') {
      this.manager();
      if (route.state !== 'planned')
        throw new Error('Somente rotas planejadas podem ser redistribuídas.');
      if (
        !this.state.profiles.some(
          (p) => p.id === a.p_driver && p.role === 'driver' && p.active,
        )
      )
        throw new Error('Motorista inválido.');
      route.driver_id = String(a.p_driver);
      route.vehicle_id = a.p_vehicle ? String(a.p_vehicle) : null;
      route.released = Boolean(a.p_released);
      this.event(route.id, 'route_configured', {
        driver: route.driver_id,
        released: route.released,
      });
    } else if (name === 'set_delivery_status') {
      const status = a.p_status as Status;
      if (!delivery || route.state !== 'in_progress')
        throw new Error('Inicie a rota antes de atualizar a entrega.');
      if (delivery.status === 'delivered')
        throw new Error('Entrega concluída é imutável.');
      if (
        ![
          'pending',
          'in_progress',
          'delivered',
          'failed',
          'rescheduled',
        ].includes(status)
      )
        throw new Error('Status inválido.');
      if (
        ['failed', 'rescheduled'].includes(status) &&
        String(a.p_notes ?? '').trim().length < 3
      )
        throw new Error('Descreva a ocorrência.');
      if (status === 'rescheduled' && !a.p_scheduled_date)
        throw new Error('Informe a nova data.');
      const from = delivery.status;
      delivery.status = status;
      delivery.notes = String(a.p_notes ?? '');
      if (a.p_scheduled_date)
        delivery.scheduled_date = String(a.p_scheduled_date);
      delivery.updated_at = new Date().toISOString();
      if (!stops.some((d) => ['pending', 'in_progress'].includes(d.status)))
        route.state = 'completed';
      this.event(
        route.id,
        'status_changed',
        { from, to: status, notes: delivery.notes },
        delivery.id,
      );
    } else if (name === 'verify_address') {
      this.manager();
      if (!delivery) throw new Error('Entrega inexistente.');
      if (route.state === 'completed' || delivery.status === 'delivered')
        throw new Error('Entrega concluída é imutável.');
      if (
        !Number.isFinite(a.p_lat) ||
        !Number.isFinite(a.p_lng) ||
        Math.abs(Number(a.p_lat)) > 90 ||
        Math.abs(Number(a.p_lng)) > 180
      )
        throw new Error('Coordenadas inválidas.');
      Object.assign(delivery, {
        address: String(a.p_address),
        district: typeof a.p_district === 'string' ? a.p_district.trim() || null : delivery.district,
        city: String(a.p_city),
        state: String(a.p_state),
        postal_code: String(a.p_postal_code),
        lat: Number(a.p_lat),
        lng: Number(a.p_lng),
        address_verified: true,
        address_note: 'Conferência simulada; endereço fictício.',
      });
      this.event(route.id, 'address_verified', {}, delivery.id);
    } else if (name === 'import_deliveries') {
      this.manager();
      if (route.state !== 'planned')
        throw new Error('Importe antes de iniciar a rota.');
      const rows = a.p_rows as ImportRow[];
      if (!Array.isArray(rows) || !rows.length || rows.length > 1000)
        throw new Error('Lote inválido.');
      const seen = new Set(this.state.deliveries.flatMap(duplicateKeys));
      for (const row of rows) {
        const keys = duplicateKeys(row);
        if (keys.some((k) => seen.has(k)))
          throw new Error('Registro duplicado na demonstração.');
        keys.forEach((k) => seen.add(k));
        this.state.deliveries.push({
          ...row,
          id: crypto.randomUUID(),
          route_id: route.id,
          position:
            this.state.deliveries.filter((d) => d.route_id === route.id)
              .length + 1,
          status: 'pending',
          notes: '',
          address_verified: false,
          updated_at: new Date().toISOString(),
        });
      }
      this.event(route.id, 'deliveries_imported', { count: rows.length });
    } else throw new Error('Operação indisponível na demonstração.');
    route.version++;
    return route.version;
  }
  private demoNextWorkdayPreview(a: Record<string, unknown>) {
    const source = this.state.routes.find((r) => r.id === a.p_source);
    if (!source || source.version !== a.p_source_version)
      throw new Error('Rota alterada. Recarregue antes de continuar.');
    if (source.state !== 'planned' || source.released)
      throw new Error('Rota de origem precisa estar planejada e não liberada.');
    const ids = a.p_ids as string[];
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      new Set(ids).size !== ids.length ||
      this.state.deliveries.filter((d) =>
        ids.includes(d.id) && d.route_id === source.id && d.status === 'pending').length !== ids.length)
      throw new Error('Selecione somente entregas pendentes da rota.');
    const destination_date = nextDriverWorkday(
      source.planned_date, this.state.calendars?.[source.driver_id] ?? null);
    if (!destination_date) throw new Error('Configure a agenda de trabalho do motorista.');
    const all = this.state.routes.filter((r) =>
      r.driver_id === source.driver_id && r.planned_date === destination_date);
    const targets = all.filter((r) => r.state === 'planned' && !r.released);
    if (a.p_target && !targets.some((r) => r.id === a.p_target))
      throw new Error('Destino não está disponível.');
    const selected = this.state.deliveries.filter((d) => ids.includes(d.id));
    const existing = this.state.deliveries.filter((d) =>
      targets.some((r) => r.id === d.route_id));
    const invoiceValue = (rows: Delivery[]) => {
      const invoices = new Map<string, number>();
      for (const d of rows) {
        if (d.invoice_amount == null) continue;
        const key = /^[0-9]{44}$/.test(d.nfe_key.trim()) ? d.nfe_key.trim() : d.id;
        invoices.set(key, Math.max(invoices.get(key) ?? 0, d.invoice_amount));
      }
      return Math.round([...invoices.values()].reduce((sum, n) => sum + n, 0) * 100);
    };
    return {
      source: source.id, source_version: source.version, driver: source.driver_id,
      source_date: source.planned_date, destination_date,
      targets: targets.map((r) => ({ id: r.id, name: r.name, version: r.version })),
      target: null, target_version: null, can_create: all.length === 0,
      count: selected.length,
      selected_cents: String(invoiceValue(selected)),
      existing_cents: String(invoiceValue(existing)),
      projected_cents: String(invoiceValue([...existing, ...selected])),
      limit_cents: null, balance_cents: null, capacity_ok: true,
    };
  }

  private event(
    route_id: string,
    kind: string,
    data: Record<string, unknown> = {},
    delivery_id: string | null = null,
  ) {
    this.state.events.push({
      id: crypto.randomUUID(),
      route_id,
      delivery_id,
      actor_id: this.state.actor!,
      kind,
      data: { ...data, demo: true },
      created_at: new Date().toISOString(),
    });
  }
}

// Adaptador apenas para reutilizar a UI existente; não simula garantias do servidor/RLS.
class DemoQuery implements PromiseLike<{
  data: Row[] | Row | null;
  error: Error | null;
}> {
  private filters: ((row: Row) => boolean)[] = [];
  private orders: { key: string; ascending: boolean }[] = [];
  private start = 0;
  private end = Infinity;
  private one = false;
  private insertion: Row | null = null;
  constructor(
    private store: DemoStore,
    private table: keyof Tables,
  ) {}
  select(_columns = '*') {
    return this;
  }
  eq(key: string, value: unknown) {
    this.filters.push((row) => row[key] === value);
    return this;
  }
  range(start: number, end: number) {
    this.start = start;
    this.end = end;
    return this;
  }
  order(key: string, options?: { ascending?: boolean }) {
    this.orders.push({ key, ascending: options?.ascending !== false });
    return this;
  }
  limit(n: number) {
    this.end = this.start + n - 1;
    return this;
  }
  single() {
    this.one = true;
    return this;
  }
  insertRow(row: Row) {
    this.insertion = row;
    return this;
  }
  then<
    TResult1 = { data: Row[] | Row | null; error: Error | null },
    TResult2 = never,
  >(
    resolve?:
      | ((value: {
          data: Row[] | Row | null;
          error: Error | null;
        }) => TResult1 | PromiseLike<TResult1>)
      | null,
    reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    let result: { data: Row[] | Row | null; error: Error | null };
    try {
      if (this.insertion) {
        if (this.table !== 'vehicles')
          throw new Error('Gravação indisponível.');
        this.store.insertVehicle(this.insertion);
        result = { data: null, error: null };
      } else {
        const rows = this.store
          .select(this.table)
          .filter((r) => this.filters.every((fn) => fn(r)));
        rows.sort((a, b) => {
          for (const o of this.orders) {
            const comparison = String(a[o.key] ?? '').localeCompare(
              String(b[o.key] ?? ''),
              undefined,
              { numeric: true },
            );
            if (comparison) return o.ascending ? comparison : -comparison;
          }
          return 0;
        });
        const selected = rows.slice(this.start, this.end + 1);
        result = {
          data: this.one ? (selected[0] ?? null) : selected,
          error:
            this.one && !selected.length
              ? new Error('Perfil demonstrativo indisponível.')
              : null,
        };
      }
    } catch (e) {
      result = { data: null, error: e as Error };
    }
    return Promise.resolve(result).then(resolve, reject);
  }
}
let singleton: DemoStore | undefined;
export function demoStore() {
  if (!isDemo()) throw new Error('Demonstração disponível somente em /demo.');
  return (singleton ??= new DemoStore(window.localStorage));
}
let client: SupabaseClient | undefined;
export function demoClient(): SupabaseClient {
  const store = demoStore();
  return (client ??= {
    from: (table: keyof Tables) => {
      const q = new DemoQuery(store, table);
      return Object.assign(q, { insert: (row: Row) => q.insertRow(row) });
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      try {
        return { data: store.rpc(name, args), error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
    auth: {
      getSession: async () => ({
        data: { session: store.session() },
        error: null,
      }),
      onAuthStateChange: (
        callback: (event: string, session: Session | null) => void,
      ) => ({
        data: {
          subscription: {
            unsubscribe: store.subscribe((session) =>
              callback(session ? 'SIGNED_IN' : 'SIGNED_OUT', session),
            ),
          },
        },
      }),
      signOut: async () => {
        store.choose(null);
        return { error: null };
      },
      updateUser: async () => ({
        data: { user: null },
        error: new Error(
          'Troca de senha exige Supabase real; não está disponível na demonstração.',
        ),
      }),
      signInWithPassword: async () => ({
        data: { session: null, user: null },
        error: new Error(
          'Use os seletores de perfil da demonstração; não há login real.',
        ),
      }),
    },
  } as unknown as SupabaseClient);
}
