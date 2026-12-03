import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import type { Delivery, DeliveryDeparture, DepartureOrder, DepartureRequest, DriverOperationData, Event, Profile, Route, Vehicle, Status } from './types';
import { duplicateKeys, type ImportRow } from './imports';
import { samePlanningDay } from './driver-routes';
import { nextDriverWorkday, type DriverWorkCalendar } from './driver-work-calendar';
import { nextCalendarDay } from './next-calendar-day';
import { buildDepartureGroups, departureRouteVersions, editableDepartureDeliveries } from './delivery-departures';
import { invoiceCents, summarizeDepartures } from './first-departure-summary';
import { guarulhosOnline, isGuarulhosPilot, offlineDepartureMessage, pilotOperations, pilotProfile, pilotSnapshot } from './guarulhos-pilot';

// Exclusivo de /demo. Não cria conexão HTTP, sessão Supabase ou usuários reais.
export const DEMO_KEY = 'rota-livre:demo:v1';
export const DEMO_MANAGER = 'demo-manager';
// Pedidos fictícios de um lote aprovado. Mantêm leitura se a rota Centro for retida.
const approvedDemoDeliveries = new Set(Array.from({ length: 6 }, (_, index) => `demo-stop-0-${index}`));
type Tables = {
  profiles: Profile[];
  routes: Route[];
  deliveries: Delivery[];
  vehicles: Vehicle[];
  events: Event[];
  delivery_departures: DeliveryDeparture[];
  delivery_departure_requests: DepartureRequest[];
};
type DemoState = Tables & {
  schema: 1;
  actor: string | null;
  departureOrders: (DepartureOrder & { driver_id: string })[];
  cargoLimits: Record<string, { cents: number | null; version: number }>;
  calendars?: Record<string, DriverWorkCalendar>;
};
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
  routes.forEach((route, index) => { route.origin_number = index + 1; });
  const deliveries: Delivery[] = routes.flatMap((r, routeIndex) =>
    samples
      .slice(0, routeIndex === 0 ? 6 : routeIndex === 3 ? 1 : 3)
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
        nfe_key: index === 3 ? '' : String((routeIndex + 1) * 100 + index + 1).padStart(44, '0'),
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
    profiles,
    routes,
    deliveries,
    vehicles,
    delivery_departures: [],
    delivery_departure_requests: [],
    departureOrders: [],
    cargoLimits: {},
    calendars: {
      'demo-driver-ana': { weekdays: [1, 2, 3, 4, 5], exceptions: [] },
      'demo-driver-bruno': { weekdays: [1, 2, 3, 4, 5], exceptions: [] },
    },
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
export function seedGuarulhosDemo(): DemoState {
  const state = seedDemo();
  const [first, , bruno] = state.routes;
  const wave = { id: 'demo-guarulhos-wave-2', driver_id: first.driver_id, planned_date: first.planned_date,
    number: 2, released_at: null, released_by: null, version: 1 };
  const second = { ...first, id: 'demo-guarulhos-route-2', origin_route_id: first.id, departure_id: wave.id, released: false };
  const thirdWave = { ...wave, id:'demo-guarulhos-wave-3', number:3 };
  const third = { ...first, id:'demo-guarulhos-route-3', origin_route_id:first.id, departure_id:thirdWave.id, released:false };
  state.routes = [first, second, third, bruno];
  state.delivery_departures = [wave, thirdWave];
  state.events = state.events.filter((event) => event.route_id === first.id || event.route_id === bruno.id);
  const stops = [
    'Centro', 'Vila Galvão', 'Taboão', 'Centro', 'Cumbica', 'Bonsucesso',
    'Jardim Presidente Dutra', 'Cumbica', 'Taboão',
  ] as const;
  state.deliveries = state.deliveries.filter((delivery) => delivery.route_id === first.id || delivery.route_id === bruno.id)
    .map((delivery, index) => {
      const future = index === 4, thirdStop=index===5;
      return { ...delivery, route_id: future ? second.id : thirdStop ? third.id : delivery.route_id,
        position: future || thirdStop ? 1 : delivery.position, district: stops[index], lat: null, lng: null,
        address_verified: false, address_note: 'Pedido fictício sem ponto de entrega georreferenciado.',
        address: `Endereço fictício ${index + 1}, somente para consulta`, city: 'Guarulhos' };
    });
  const id = (position: number) => `demo-stop-0-${position}`;
  const saved = [id(2), id(0), id(1), id(3)];
  for (const delivery of state.deliveries) {
    const index = saved.indexOf(delivery.id);
    if (index >= 0) delivery.position = index + 1;
  }
  state.departureOrders = [
    { driver_id: first.driver_id, planned_date: first.planned_date, departure_id: null, delivery_ids: saved, source: 'manual' },
    { driver_id: first.driver_id, planned_date: first.planned_date, departure_id: wave.id, delivery_ids: [id(4)], source: 'manual' },
    { driver_id: first.driver_id, planned_date: first.planned_date, departure_id: thirdWave.id, delivery_ids: [id(5)], source: 'manual' },
  ];
  state.actor = first.driver_id;
  return state;
}

export class DemoStore {
  private state: DemoState;
  private listeners = new Set<(session: Session | null) => void>();
  constructor(private storage?: Storage, private pilot = false) {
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
          saved = {
            ...parsed,
            delivery_departures: Array.isArray(parsed.delivery_departures) ? parsed.delivery_departures : [],
            delivery_departure_requests: Array.isArray(parsed.delivery_departure_requests) ? parsed.delivery_departure_requests : [],
            departureOrders: Array.isArray(parsed.departureOrders) ? parsed.departureOrders : [],
            cargoLimits: parsed.cargoLimits ?? {},
          };
      }
    } catch {
      /* Dados locais inválidos não impedem reiniciar o cenário. */
    }
    this.state = saved ?? (pilot ? seedGuarulhosDemo() : seedDemo());
    if (pilot) {
      this.state.deliveries = this.state.deliveries.map((delivery) => ({
        ...delivery, lat: null, lng: null, address_verified: false,
        address_note: 'Pedido fictício sem ponto de entrega georreferenciado.',
      }));
    }
    const draft = pilot ? undefined : saved?.routes.find((route) => route.id === 'demo-route-draft');
    if (draft?.state === 'planned' && !draft.released && !this.state.deliveries.some((item) => item.id === 'demo-stop-3-0')) {
      const sample = seedDemo().deliveries.find((item) => item.id === 'demo-stop-3-0')!;
      const position = 1 + this.state.deliveries.reduce((last, item) => item.route_id === draft.id ? Math.max(last, item.position) : last, 0);
      this.state.deliveries.push({ ...sample, position, scheduled_date: draft.planned_date });
    }
    let number = Math.max(0, ...this.state.routes.map((route) => route.origin_number ?? 0));
    for (const route of this.state.routes.filter((route) => !route.origin_route_id))
      route.origin_number ??= ++number;
    for (const route of this.state.routes.filter((route) => route.origin_route_id))
      route.origin_number ??= this.state.routes.find((origin) => origin.id === route.origin_route_id)?.origin_number;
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
    if (this.pilot && typeof window !== 'undefined' && !navigator.onLine && id !== this.state.actor) {
      this.state = { ...this.state, routes: [], deliveries: [], events: [], vehicles: [],
        delivery_departures: [], delivery_departure_requests: [], departureOrders: [] };
    }
    this.state.actor = id;
    this.persist();
    this.listeners.forEach((fn) => fn(this.session()));
  }
  reset() {
    if (this.pilot && navigator.onLine === false) return;
    this.state = this.pilot ? seedGuarulhosDemo() : seedDemo();
    if (this.pilot) this.storage?.setItem(pilotOperations, JSON.stringify(this.state));
    this.persist();
    this.listeners.forEach((fn) => fn(this.session()));
  }
  offlineSnapshot() {
    if (!this.pilot) throw new Error('Pacote disponível apenas no piloto fictício.');
    const { actor } = this.state;
    if (!this.session()) throw new Error('Selecione um perfil demonstrativo ativo.');
    return JSON.stringify({
      ...this.state,
      routes: this.select('routes'), deliveries: this.select('deliveries'),
      vehicles: this.select('vehicles'), events: this.select('events'),
      delivery_departures: this.select('delivery_departures'),
      delivery_departure_requests: this.select('delivery_departure_requests'),
      departureOrders: this.state.departureOrders.filter((order) => order.driver_id === actor),
      cargoLimits: {},
    });
  }
  refreshGuarulhos() {
    if (!this.pilot) return;
    const actor = this.state.actor;
    this.state = { ...this.readGuarulhosOperations(), actor };
    this.listeners.forEach((fn) => fn(this.session()));
  }
  private readGuarulhosOperations() {
    const raw = this.storage?.getItem(pilotOperations);
    return raw ? JSON.parse(raw) as DemoState : seedGuarulhosDemo();
  }
  private ensureDemoWritable() {
    if (this.pilot) throw new Error('O piloto de Guarulhos é somente para consulta.');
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
    const actor = this.state.profiles.find((p) => p.id === this.state.actor && p.active);
    const manager = actor?.role === 'manager';
    const ids = new Set(
      this.state.routes.filter((r) => this.allowed(r)).map((r) => r.id),
    );
    if (table === 'delivery_departures' || table === 'delivery_departure_requests') {
      return structuredClone(this.state[table].filter((item) => manager || actor?.id === item.driver_id)) as Row[];
    }
    const ownRoutes = new Set(this.state.routes.filter((route) => route.driver_id === actor?.id).map((route) => route.id));
    const futureRoutes = new Set(this.state.routes.filter((route) => route.departure_id && ownRoutes.has(route.id)).map((route) => route.id));
    const approvedRoutes = new Set(this.state.deliveries.filter((item) =>
      approvedDemoDeliveries.has(item.id) && ownRoutes.has(item.route_id),
    ).map((item) => item.route_id));
    const rows = this.state[table].filter((item) =>
      table === 'profiles'
        ? manager || item.id === this.state.actor
        : table === 'routes'
          ? ids.has(item.id) || futureRoutes.has(item.id) || approvedRoutes.has(item.id)
          : table === 'vehicles'
            ? manager ||
              this.state.routes.some(
                (r) => ids.has(r.id) && r.vehicle_id === item.id,
              )
            : ids.has((item as Delivery | Event).route_id) ||
              (table === 'events' && (item as Event).kind === 'departure_moved' &&
                this.state.deliveries.some((delivery) => delivery.id === (item as Event).delivery_id &&
                  (ids.has(delivery.route_id) || futureRoutes.has(delivery.route_id) ||
                    (ownRoutes.has(delivery.route_id) && approvedDemoDeliveries.has(delivery.id))))) ||
              (table === 'deliveries' && (futureRoutes.has((item as Delivery).route_id) ||
                (approvedDemoDeliveries.has(item.id) && ownRoutes.has((item as Delivery).route_id)))),
    );
    return structuredClone(rows) as unknown as Row[];
  }
  createDriver(name: string) {
    this.ensureDemoWritable();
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
    this.ensureDemoWritable();
    this.manager();
    const driver = this.state.profiles.find(
      (p) => p.id === id && p.role === 'driver',
    );
    if (!driver) throw new Error('Motorista inexistente.');
    driver.active = active;
    this.persist();
  }
  insertVehicle(value: Row) {
    this.ensureDemoWritable();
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
    // Guarulhos uses a separate, strictly fictitious localStorage sandbox.
    // Only the next-workday planning operations may write to it; legacy
    // operational editing remains read-only and never reaches Supabase.
    const pilotPlanning = this.pilot && [
      'save_driver_work_calendar',
      'create_next_workday_first_departure',
      'transfer_deliveries_next_workday',
      'create_next_day_selected_routes',
    ].includes(name);
    const pilotMove = this.pilot && name === 'move_delivery_to_next_departure';
    if ((pilotMove || (this.pilot && name === 'create_next_day_selected_routes')) && navigator.onLine === false) throw new Error(offlineDepartureMessage);
    const savedOperations = (pilotMove || pilotPlanning) && this.storage?.getItem(pilotOperations);
    if (savedOperations) this.state = { ...this.readGuarulhosOperations(), actor: this.state.actor };
    const previous = structuredClone(this.state);
    try {
      const result = this.mutate(name, a);
      if (pilotMove || pilotPlanning) {
        this.storage?.setItem(pilotOperations, JSON.stringify(this.state));
        this.persist();
      } else if (!this.pilot) this.persist();
      return result;
    } catch (error) {
      this.state = previous;
      throw error;
    }
  }
  private mutate(name: string, a: Record<string, unknown>): unknown {
    if (name === 'get_next_day_route_units') {
      this.manager();
      const ids=Array.isArray(a.p_routes)?a.p_routes:[];
      return this.state.routes.filter(r=>ids.includes(r.id)).map(r=>({route_id:r.id,unit_id:'demo-unit',unit_name:'Unidade fictícia'}));
    }
    if (name === 'list_operational_units') { this.manager(); return [{id:'demo-unit',name:'Unidade fictícia'}]; }
    if (name === 'create_next_day_selected_routes') {
      this.manager();
      const ids=Array.isArray(a.p_ids)?a.p_ids as string[]:[];
      if (!ids.length || new Set(ids).size!==ids.length || a.p_unit!=='demo-unit') throw new Error('Seleção inválida.');
      const versions=a.p_versions as Record<string,number>,driver=String(a.p_driver),day=String(a.p_source_date),destination=nextCalendarDay(day);
      const selected=ids.map(id=>this.state.deliveries.find(d=>d.id===id));
      if(selected.some(d=>!d || d.status!=='pending'))throw new Error('Entrega indisponível.');
      const routes=selected.map(d=>this.state.routes.find(r=>r.id===d!.route_id));
      if(routes.some(r=>!r||r.driver_id!==driver||r.planned_date!==day||r.state!=='planned'||r.released||r.version!==versions?.[r.id]))throw new Error('Rotas ou versões inválidas.');
      if(routes.some(r=>r?.departure_id && !this.state.delivery_departures.some(w=>w.id===r.departure_id&&[2,3].includes(w.number)&&!w.released_at)))throw new Error('Saída de origem indisponível.');
      const third=this.state.routes.filter(r=>r.driver_id===driver&&r.planned_date===day&&this.state.delivery_departures.some(w=>w.id===r.departure_id&&w.number===3));
      if(this.state.deliveries.some(d=>third.some(r=>r.id===d.route_id)&&d.status==='pending'&&!ids.includes(d.id)))throw new Error('Inclua todas as pendências da terceira saída.');
      if(this.state.routes.some(r=>r.driver_id===driver&&r.planned_date===destination&&!r.departure_id))throw new Error('Já existe primeira saída para este dia.');
      const cap=this.state.cargoLimits[driver]?.cents;
      if(cap!=null&&invoiceCents(selected as Delivery[])>BigInt(cap))throw new Error('Saldo financeiro insuficiente.');
      const source=routes[0]!, target:Route={id:crypto.randomUUID(),name:source.name+' · próximo dia',region:source.region,planned_date:destination,driver_id:driver,vehicle_id:source.vehicle_id,state:'planned',released:false,version:1,origin_number:Math.max(0,...this.state.routes.map(r=>r.origin_number??0))+1,departure_id:null,origin_route_id:null};
      this.state.routes.push(target);
      const operation=crypto.randomUUID();
      selected.forEach((d,index)=>{const stop=d!,previous=stop.route_id;stop.route_id=target.id;stop.position=index+1;stop.scheduled_date=destination;this.event(previous,'next_workday_moved_out',{operation,target:target.id},stop.id);this.event(target.id,'next_workday_moved_in',{operation,source:previous},stop.id);});
      for(const route of new Set(routes as Route[])){route.version++;this.state.deliveries.filter(d=>d.route_id===route.id).sort((x,y)=>x.position-y.position).forEach((d,i)=>{d.position=i+1;});}
      target.version++;
      return {operation,target:target.id,date:destination,count:ids.length};
    }
    if (name === 'get_driver_work_calendar') {
      this.manager();
      const calendar = this.state.calendars?.[String(a.p_driver)];
      return structuredClone({ version: calendar?.version ?? 0,
        weekdays: calendar?.weekdays ?? [], exceptions: calendar?.exceptions ?? [] });
    }
    if (name === 'preview_next_workday_first_departure') {
      this.manager();
      const source = this.state.routes.find((r) => r.id === a.p_source);
      if (!source || source.version !== a.p_source_version)
        throw new Error('Rota alterada. Recarregue antes de continuar.');
      const day = nextDriverWorkday(
        source.planned_date, this.state.calendars?.[source.driver_id] ?? null);
      if (!day) throw new Error('Configure a agenda do motorista antes de criar a saída.');
      const existing = this.state.routes.filter((r) => r.driver_id === source.driver_id &&
        r.planned_date === day && !r.departure_id);
      return {
        source: source.id, driver: source.driver_id, source_date: source.planned_date,
        destination_date: day, can_create: existing.length === 0,
        existing: existing.map((r) => ({
          id: r.id, name: r.name, state: r.state, released: r.released,
        })),
      };
    }
    if (name === 'preview_next_workday_transfer') {
      this.manager();
      return this.demoNextWorkdayPreview(a);
    }
    if (name === 'get_departure_financial_summaries') {
      const actor = this.state.profiles.find((person) => person.id === this.state.actor && person.active);
      const driver = String(a.p_driver);
      if (!actor || (actor.role !== 'manager' && actor.id !== driver))
        throw new Error('Consulta exclusiva do gestor ou motorista responsável.');
      return summarizeDepartures(this.state.routes, this.state.deliveries, this.state.delivery_departures,
        driver, String(a.p_date), this.state.cargoLimits[driver]?.cents ?? null, this.state.events);
    }
    if (name === 'get_departure_orders') return this.getDepartureOrders();
    if (name === 'get_driver_operation') return this.getDriverOperation(String(a.p_driver));
    if (name === 'move_delivery_to_next_departure') {
      const id = this.requestDeparture(a, true);
      this.reviewDeparture({ p_request: id, p_version: 1, p_approve: true }, true);
      return id;
    }
    if (!(this.pilot && [
      'save_driver_work_calendar',
      'create_next_workday_first_departure',
      'transfer_deliveries_next_workday',
    ].includes(name))) this.ensureDemoWritable();
    if (name === 'save_departure_order') return this.saveDepartureOrder(a);
    if (name === 'set_driver_cargo_limit') return this.setDriverCargoLimit(a);
    if (name === 'request_delivery_departure') return this.requestDeparture(a);
    if (name === 'review_delivery_departure') return this.reviewDeparture(a);
    if (name === 'release_delivery_departure') return this.releaseDeparture(a);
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
        origin_number: Math.max(0, ...this.state.routes.map((route) => route.origin_number ?? 0)) + 1,
      });
      this.event(id, 'route_created');
      return id;
    }
    if (name === 'create_next_workday_first_departure') this.manager();
    const delivery = this.state.deliveries.find((d) => d.id === a.p_delivery);
    const route = this.state.routes.find(
      (r) => r.id === (a.p_route ?? a.p_source ?? delivery?.route_id),
    );
    if (!route || !this.allowed(route))
      throw new Error('Rota indisponível para este perfil demonstrativo.');
    if (name !== 'save_driver_work_calendar' &&
        (a.p_version ?? a.p_source_version) !== route.version)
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
        new Set(exceptions.map((x) => x.date)).size !== exceptions.length ||
        exceptions.some((entry) => entry.kind !== undefined &&
          (!['off', 'holiday', 'working'].includes(entry.kind) ||
            entry.working !== (entry.kind === 'working')))) {
        throw new Error('Agenda inválida.');
      }
      this.state.calendars ??= {};
      const previousVersion = this.state.calendars[route.driver_id]?.version ?? 0;
      if (a.p_expected_version !== undefined && a.p_expected_version !== null &&
        a.p_expected_version !== previousVersion) {
        throw new Error('Agenda alterada por outro gestor. Recarregue antes de salvar.');
      }
      this.state.calendars[route.driver_id] = {
        version: previousVersion + 1,
        weekdays: [...weekdays],
        exceptions: structuredClone(exceptions),
      };
      this.event(route.id, 'driver_calendar_saved', { driver: route.driver_id,
        version: previousVersion + 1 });
      return null;
    }
    if (name === 'create_next_workday_first_departure') {
      this.manager();
      const day = nextDriverWorkday(
        route.planned_date, this.state.calendars?.[route.driver_id] ?? null);
      if (!day || day !== a.p_expected_date)
        throw new Error('A agenda foi alterada. Consulte novamente a data de destino.');
      if (this.state.routes.some((r) => r.driver_id === route.driver_id &&
        r.planned_date === day && !r.departure_id))
        throw new Error('A 1ª saída deste motorista já existe nessa data.');
      const target: Route = {
        id: crypto.randomUUID(),
        name: route.name.slice(0, 115) + ' · próximo dia',
        region: route.region, planned_date: day,
        driver_id: route.driver_id, vehicle_id: route.vehicle_id,
        state: 'planned', released: false, version: 1,
        origin_number: Math.max(0, ...this.state.routes.map((r) => r.origin_number ?? 0)) + 1,
        departure_id: null, origin_route_id: null,
      };
      this.state.routes.push(target);
      this.event(target.id, 'next_workday_first_departure_created', {
        source: route.id, source_date: route.planned_date,
        destination_date: day, driver: route.driver_id,
      });
      return { source: route.id, target: target.id, destination_date: day };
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
          id: crypto.randomUUID(), name: route.name + ' · próximo dia',
          region: route.region, planned_date: preview.destination_date,
          driver_id: route.driver_id, vehicle_id: route.vehicle_id,
          state: 'planned', released: false, version: 1,
          origin_number: Math.max(0, ...this.state.routes.map((r) => r.origin_number ?? 0)) + 1,
          departure_id: null, origin_route_id: null,
        };
        this.state.routes.push(target);
        this.event(target.id, 'route_created', { next_workday: true });
      }
      if (!target || (!create && target.version !== a.p_target_version) ||
          (!create && !preview.targets.some((r) => r.id === target!.id)))
        throw new Error('Destino alterado ou inválido. Recarregue.');
      const ids = a.p_ids as string[];
      const selected = stops.filter((d) => ids.includes(d.id));
      let position = Math.max(0, ...this.state.deliveries
        .filter((d) => d.route_id === target.id).map((d) => d.position));
      const operation = crypto.randomUUID();
      for (const stop of selected) {
        const previousScheduledDate = stop.scheduled_date;
        stop.route_id = target.id;
        stop.scheduled_date = preview.destination_date;
        stop.position = ++position;
        stop.updated_at = new Date().toISOString();
        this.event(route.id, 'next_workday_moved_out', {
          operation, destination_date: preview.destination_date,
          previous_scheduled_date: previousScheduledDate,
          target: target.id, reason: a.p_reason,
        }, stop.id);
        this.event(target.id, 'next_workday_moved_in', {
          operation, destination_date: preview.destination_date,
          previous_scheduled_date: previousScheduledDate,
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
      if (route.departure_id) throw new Error('Libere a saída na área Saída dos motoristas.');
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
      if (route.state !== 'planned' || route.departure_id)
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
        const id = crypto.randomUUID();
        const destination = this.chooseImportDeparture(route, { ...row, id });
        this.state.deliveries.push({
          ...row,
          id,
          route_id: destination.id,
          position:
            this.state.deliveries.filter((d) => d.route_id === destination.id)
              .length + 1,
          status: 'pending',
          notes: row.notes ?? '',
          address_verified: false,
          updated_at: new Date().toISOString(),
        });
        if (destination.id !== route.id) {
          destination.version++;
          const wave = this.state.delivery_departures.find((entry) => entry.id === destination.departure_id)!;
          wave.version++;
          this.event(destination.id, 'departure_limit_redirected', { source_route: route.id }, id);
        }
      }
      this.event(route.id, 'deliveries_imported', { count: rows.length });
    } else throw new Error('Operação indisponível na demonstração.');
    route.version++;
    return route.version;
  }
  private departureHasCapacity(source: Route, departureId: string | null, incoming: Pick<Delivery, 'id' | 'invoice_amount' | 'nfe_key'>) {
    const limit = this.state.cargoLimits[source.driver_id]?.cents;
    if (limit == null) return true;
    const routes = new Set(this.state.routes.filter((route) => route.driver_id === source.driver_id
      && route.planned_date === source.planned_date && (route.departure_id ?? null) === departureId).map((route) => route.id));
    return invoiceCents([...this.state.deliveries.filter((delivery) => routes.has(delivery.route_id)), incoming]) <= BigInt(limit);
  }
  private chooseImportDeparture(source: Route, incoming: Pick<Delivery, 'id' | 'invoice_amount' | 'nfe_key'>): Route {
    if (this.departureHasCapacity(source, null, incoming)) return source;
    if (invoiceCents([incoming]) > BigInt(this.state.cargoLimits[source.driver_id].cents!)) {
      throw new Error('O valor da NF excede o limite financeiro de uma saída.');
    }
    for (let number = 2; number <= 99; number++) {
      let wave = this.state.delivery_departures.find((entry) => entry.driver_id === source.driver_id
        && entry.planned_date === source.planned_date && entry.number === number);
      if (wave && (wave.released_at || !this.departureHasCapacity(source, wave.id, incoming)
        || this.state.routes.some((route) => route.departure_id === wave?.id && (route.released || route.state !== 'planned')))) continue;
      if (!wave) {
        wave = { id: crypto.randomUUID(), driver_id: source.driver_id, planned_date: source.planned_date,
          number, released_at: null, released_by: null, version: 1 };
        this.state.delivery_departures.push(wave);
      }
      const existing = this.state.routes.find((route) => route.departure_id === wave?.id && route.origin_route_id === source.id);
      if (existing) return existing;
      const destination = { ...source, id: crypto.randomUUID(), origin_route_id: source.id, departure_id: wave.id, released: false, version: 1 };
      this.state.routes.push(destination);
      return destination;
    }
    throw new Error('Nenhuma próxima saída tem capacidade financeira e está disponível.');
  }
  private requestDeparture(args: Row, direct = false) {
    const actor = this.state.profiles.find((p) => p.id === this.state.actor && p.active);
    const delivery = this.state.deliveries.find((item) => item.id === args.p_delivery);
    const route = this.state.routes.find((item) => item.id === delivery?.route_id);
    if (!actor || !delivery || !route) throw new Error('Entrega não autorizada.');
    const visibleDraft = route.driver_id === actor.id && (route.departure_id
      ? direct
      : approvedDemoDeliveries.has(delivery.id));
    if (!this.allowed(route) && !visibleDraft)
      throw new Error('Entrega não autorizada.');
    const current = this.state.delivery_departures.find((wave) => wave.id === route.departure_id);
    const number = direct ? (current?.number ?? 1) + 1 : Number(args.p_number);
    const reason = String(args.p_reason ?? '').trim();
    if (direct && route.id !== args.p_source) throw new Error('Rota alterada. Atualize antes de continuar.');
    if (delivery.status !== 'pending' || route.state !== 'planned' || (!direct && route.released) || route.version !== args.p_version)
      throw new Error(direct
        ? 'Somente entregas pendentes de rotas planejadas que ainda não foram iniciadas podem mudar de saída.'
        : 'Somente entregas pendentes de rotas planejadas que aguardam liberação podem mudar de saída.');
    if (!Number.isInteger(number) || number <= (current?.number ?? 1) || number > 99 || (!direct && current?.released_at)
        || (!direct && actor.role === 'driver' && (number !== 2 || route.departure_id)))
      throw new Error('Escolha uma saída futura disponível.');
    if (reason.length > 1000) throw new Error('O motivo pode ter no máximo 1000 caracteres.');
    if (!direct && reason.length < 5) throw new Error('Informe o motivo da mudança de saída.');
    if (this.state.delivery_departures.some((wave) => wave.driver_id === route.driver_id
      && wave.planned_date === route.planned_date && wave.number === number && wave.released_at))
      throw new Error('A saída de destino já foi liberada.');
    if (this.state.delivery_departure_requests.some((request) => request.delivery_id === delivery.id && request.status === 'pending'))
      throw new Error('Já existe uma solicitação pendente para esta entrega.');
    const id = crypto.randomUUID();
    this.state.delivery_departure_requests.push({
      id, delivery_id: delivery.id, driver_id: route.driver_id, source_route_id: route.id, target_departure_id: null,
      target_number: number, planned_date: route.planned_date, reason, status: 'pending', version: 1,
      requested_by: actor.id, created_at: new Date().toISOString(), reviewed_by: null, reviewed_at: null, review_note: null,
    });
    if (!direct) this.event(route.id, 'departure_requested', { request: id, number }, delivery.id);
    return id;
  }
  private reviewDeparture(args: Row, direct = false) {
    if (!direct) this.manager();
    const request = this.state.delivery_departure_requests.find((entry) => entry.id === args.p_request);
    if (!request || request.status !== 'pending' || request.version !== args.p_version)
      throw new Error('Solicitação alterada. Atualize antes de continuar.');
    const approve = args.p_approve === true;
    const note = String(args.p_note ?? '').trim();
    if (typeof args.p_approve !== 'boolean' || note.length > 1000 || (!approve && note.length < 5))
      throw new Error('Informe o motivo da rejeição.');
    const data = { request: request.id, number: request.target_number };
    if (approve) {
      const source = this.state.routes.find((route) => route.id === request.source_route_id);
      const delivery = this.state.deliveries.find((item) => item.id === request.delivery_id && item.route_id === source?.id);
      if (!source || !delivery || source.state !== 'planned' || (!direct && source.released) || delivery.status !== 'pending'
        || source.driver_id !== request.driver_id || source.planned_date !== request.planned_date)
        throw new Error('A entrega ou a rota foi alterada.');
      const previousWave = this.state.delivery_departures.find((entry) => entry.id === source.departure_id);
      if (request.target_number <= (previousWave?.number ?? 1)) throw new Error('Escolha uma saída futura disponível.');
      if (!this.state.profiles.some((p) => p.id === source.driver_id && p.active)) throw new Error('Motorista inativo.');
      let wave = this.state.delivery_departures.find((entry) => entry.driver_id === request.driver_id
        && entry.planned_date === request.planned_date && entry.number === request.target_number);
      if (wave?.released_at) throw new Error('A saída de destino já foi liberada.');
      if (!wave) {
        wave = { id: crypto.randomUUID(), driver_id: request.driver_id, planned_date: request.planned_date,
          number: request.target_number, released_at: null, released_by: null, version: 1 };
        this.state.delivery_departures.push(wave);
      }
      const root = source.origin_route_id ?? source.id;
      let target = this.state.routes.find((entry) => entry.departure_id === wave.id && entry.origin_route_id === root);
      if (!target) {
        target = { ...source, id: crypto.randomUUID(), origin_route_id: root, departure_id: wave.id, released: false, version: 1 };
        this.state.routes.push(target);
      }
      if (target.released || target.state !== 'planned') throw new Error('A rota de destino já foi liberada ou iniciada.');
      if (!this.departureHasCapacity(source, wave.id, delivery)) throw new Error('A saída de destino não tem saldo financeiro para esta entrega.');
      const previous = delivery.position;
      delivery.position = 1 + this.state.deliveries.reduce((last, item) => item.route_id === target.id ? Math.max(last, item.position) : last, 0);
      delivery.route_id = target.id;
      delivery.updated_at = new Date().toISOString();
      for (const item of this.state.deliveries)
        if (item.route_id === source.id && item.position > previous) item.position--;
      source.version++;
      target.version++;
      wave.version++;
      if (previousWave) previousWave.version++;
      request.target_departure_id = wave.id;
      if (direct) {
        this.event(target.id, 'departure_moved', {
          request: request.id, source_route: source.id, destination_route: target.id,
          source_number: previousWave?.number ?? 1, destination_number: wave.number, reason: request.reason,
          actor_role: this.state.profiles.find((person) => person.id === this.state.actor)?.role,
        }, delivery.id);
      } else {
        this.event(target.id, 'departure_received', { ...data, source_route: source.id }, delivery.id);
      }
    }
    request.status = approve ? 'approved' : 'rejected';
    request.reviewed_by = this.state.actor;
    request.reviewed_at = new Date().toISOString();
    request.review_note = note || null;
    request.version++;
    if (!direct) this.event(request.source_route_id, approve ? 'departure_approved' : 'departure_rejected', data, request.delivery_id);
  }
  private releaseDeparture(args: Row) {
    this.manager();
    const wave = this.state.delivery_departures.find((entry) => entry.id === args.p_departure);
    if (!wave || wave.released_at || wave.version !== args.p_version) throw new Error('Saída alterada. Atualize antes de continuar.');
    if (!this.state.profiles.some((p) => p.id === wave.driver_id && p.active)) throw new Error('Motorista inativo.');
    const routes = this.state.routes.filter((route) => route.departure_id === wave.id);
    if (!routes.some((route) => this.state.deliveries.some((delivery) => delivery.route_id === route.id)))
      throw new Error('A saída está sem entregas.');
    wave.released_at = new Date().toISOString();
    wave.released_by = this.state.actor;
    wave.version++;
    for (const route of routes) {
      route.released = true;
      route.version++;
      this.event(route.id, 'departure_released', { departure: wave.id, number: wave.number });
    }
  }
  private getDepartureOrders(): DepartureOrder[] {
    const actor = this.state.profiles.find((person) => person.id === this.state.actor && person.active && person.role === 'driver');
    if (!actor) return [];
    return this.departureOrdersFor(actor.id);
  }
  private departureOrdersFor(driver: string): DepartureOrder[] {
    const routes = new Map(this.state.routes.filter((route) => route.driver_id === driver).map((route) => [route.id, route]));
    const deliveries = new Map(this.select('deliveries').map((delivery) => [delivery.id, routes.get(String(delivery.route_id))]));
    return this.state.departureOrders.filter((order) => order.driver_id === driver).map((order) => ({
      planned_date: order.planned_date,
      departure_id: order.departure_id,
      delivery_ids: order.delivery_ids.filter((id) => {
        const route = deliveries.get(id);
        return route && route.planned_date === order.planned_date && (route.departure_id ?? null) === order.departure_id;
      }),
    }));
  }
  private getDriverOperation(driver: string): DriverOperationData {
    this.manager();
    if (!this.state.profiles.some((profile) => profile.id === driver && profile.role === 'driver'))
      throw new Error('Motorista não encontrado.');
    const limit = this.state.cargoLimits[driver];
    const routes = this.state.routes.filter((route) => route.driver_id === driver);
    const byRoute = new Map(routes.map((route) => [route.id, route]));
    const deliveries = this.state.deliveries.filter((delivery) => byRoute.has(delivery.route_id));
    return {
      routes: structuredClone(routes),
      deliveries: structuredClone(deliveries),
      visible_delivery_ids: deliveries.filter((item) => {
        const route = byRoute.get(item.route_id)!;
        return route.released || route.departure_id || approvedDemoDeliveries.has(item.id);
      }).map((item) => item.id),
      departures: structuredClone(this.state.delivery_departures.filter((departure) => departure.driver_id === driver)),
      orders: this.departureOrdersFor(driver).map((order) => ({ ...order, source: 'manual' })),
      limit_cents: limit?.cents ?? null,
      limit_version: limit?.version ?? 0,
    };
  }
  private setDriverCargoLimit(args: Row) {
    const driver = String(args.p_driver);
    const current = this.getDriverOperation(driver);
    if (args.p_version !== current.limit_version) throw new Error('O limite foi alterado. Atualize antes de salvar.');
    const cents = args.p_limit_cents === null ? null : Number(args.p_limit_cents);
    if (cents !== null && (!Number.isSafeInteger(cents) || cents < 0 || cents > 999999999999999))
      throw new Error('Confira o limite financeiro.');
    this.state.cargoLimits[driver] = { cents, version: current.limit_version + 1 };
  }
  private saveDepartureOrder(args: Row) {
    const actor = this.state.profiles.find((person) => person.id === this.state.actor && person.active && person.role === 'driver');
    if (!actor) throw new Error('Operação exclusiva do motorista responsável.');
    const routes = this.select('routes') as unknown as Route[];
    const deliveries = this.select('deliveries') as unknown as Delivery[];
    const waves = this.select('delivery_departures') as unknown as DeliveryDeparture[];
    const group = buildDepartureGroups(routes, deliveries, waves, actor.id, this.getDepartureOrders())
      .find((value) => value.date === args.p_date && (value.plan?.id ?? null) === args.p_departure);
    if (!group) throw new Error('Saída não autorizada ou sem entregas.');
    const versions = departureRouteVersions(group.entries);
    const expected = args.p_versions as Record<string, unknown> | undefined;
    if (!expected || Object.keys(versions).length !== Object.keys(expected).length ||
      Object.entries(versions).some(([route, version]) => expected[route] !== version))
      throw new Error('A saída foi alterada. Atualize antes de salvar a ordem.');
    const current = group.entries.map(({ delivery }) => delivery.id);
    const ids = args.p_ids as string[];
    if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== current.length ||
      current.some((id) => !ids.includes(id))) throw new Error('Envie a sequência completa da saída.');
    const editable = editableDepartureDeliveries(group.entries);
    if (current.some((id, index) => !editable.has(id) && ids[index] !== id))
      throw new Error('Entregas de rotas iniciadas, retidas ou encerradas mantêm a posição.');
    if (current.every((id, index) => id === ids[index])) return;
    const byId = new Map(this.state.deliveries.map((delivery) => [delivery.id, delivery]));
    const local = new Map<string, string[]>();
    for (const id of ids) {
      if (!editable.has(id)) continue;
      const stop = byId.get(id)!;
      const sequence = local.get(stop.route_id) ?? [];
      sequence.push(id);
      stop.position = sequence.length;
      local.set(stop.route_id, sequence);
    }
    for (const route of this.state.routes) {
      const sequence = local.get(route.id);
      if (!sequence) continue;
      route.version++;
      this.event(route.id, 'departure_sequence_saved', { sequence, departure_id: args.p_departure });
    }
    const order = { driver_id: actor.id, planned_date: group.date, departure_id: group.plan?.id ?? null, delivery_ids: ids };
    this.state.departureOrders = this.state.departureOrders.filter((value) => value.driver_id !== actor.id ||
      value.planned_date !== group.date || value.departure_id !== order.departure_id);
    this.state.departureOrders.push(order);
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
      r.driver_id === source.driver_id && r.planned_date === destination_date &&
      !r.departure_id);
    const targets = all.filter((r) => r.state === 'planned' && !r.released);
    if (a.p_target && !targets.some((r) => r.id === a.p_target))
      throw new Error('Destino não está disponível.');
    const selected = this.state.deliveries.filter((d) => ids.includes(d.id));
    const existing = this.state.deliveries.filter((d) =>
      all.some((r) => r.id === d.route_id));
    const invoiceValue = (rows: Delivery[]) => {
      const invoices = new Map<string, number>();
      for (const d of rows) {
        if (d.invoice_amount == null) continue;
        const key = /^[0-9]{44}$/.test(d.nfe_key.trim()) ? d.nfe_key.trim() : d.id;
        invoices.set(key, Math.max(invoices.get(key) ?? 0, d.invoice_amount));
      }
      return Math.round([...invoices.values()].reduce((sum, n) => sum + n, 0) * 100);
    };
    const projected = invoiceValue([...existing, ...selected]);
    const limit = this.state.cargoLimits[source.driver_id]?.cents ?? null;
    return {
      source: source.id, source_version: source.version, driver: source.driver_id,
      source_date: source.planned_date, destination_date,
      targets: targets.map((r) => ({ id: r.id, name: r.name, version: r.version })),
      target: null, target_version: null, can_create: all.length === 0,
      count: selected.length,
      selected_cents: String(invoiceValue(selected)),
      existing_cents: String(invoiceValue(existing)),
      projected_cents: String(projected),
      limit_cents: limit === null ? null : String(limit),
      balance_cents: limit === null ? null : String(limit - projected),
      capacity_ok: limit === null || projected <= limit,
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
  select() {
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
let guarulhosStore: DemoStore | undefined;
export function demoStore() {
  if (!isDemo()) throw new Error('Demonstração disponível somente em /demo.');
  if (!isGuarulhosPilot()) return (singleton ??= new DemoStore(window.localStorage));
  return (guarulhosStore ??= new DemoStore({
    getItem(key) {
      if (key === pilotOperations) return window.localStorage.getItem(key);
      window.localStorage.removeItem('rota-livre:guarulhos:v1:saidas');
      const pilot = seedGuarulhosDemo();
      const actor = window.localStorage.getItem(pilotProfile) ?? pilot.actor;
      const snapshot = window.localStorage.getItem(pilotSnapshot);
      if (!navigator.onLine && snapshot) {
        const saved = JSON.parse(snapshot) as { actor: string; state: DemoState };
        if (saved.actor === actor) return JSON.stringify(saved.state);
      }
      const operations = window.localStorage.getItem(pilotOperations);
      const state: DemoState = navigator.onLine ? (operations ? JSON.parse(operations) : pilot) : { ...pilot, routes: [], deliveries: [], events: [],
        delivery_departures: [], departureOrders: [] };
      state.actor = actor || null;
      return JSON.stringify(state);
    },
    setItem(key, value) {
      if (key === pilotOperations) {
        window.localStorage.setItem(key, value);
        return;
      }
      const actor = JSON.parse(value).actor ?? '';
      const previous = window.localStorage.getItem(pilotProfile) ?? 'demo-driver-ana';
      if (!actor || actor !== previous) window.localStorage.removeItem(pilotSnapshot);
      window.localStorage.setItem(pilotProfile, actor);
    },
  }, true));
}

export function saveGuarulhosDeliveries(actor: string) {
  if (!isGuarulhosPilot() || !navigator.onLine || demoStore().session()?.user.id !== actor
    || (window.localStorage.getItem(pilotProfile) ?? 'demo-driver-ana') !== actor) return;
  window.localStorage.setItem(pilotSnapshot, JSON.stringify({
    actor, syncedAt: new Date().toISOString(), state: JSON.parse(demoStore().offlineSnapshot()),
  }));
  window.dispatchEvent(new Event('guarulhos-deliveries-synced'));
}

export function guarulhosDeliveriesSyncTime() {
  const raw = window.localStorage.getItem(pilotSnapshot);
  if (!raw) return undefined;
  try {
    const saved = JSON.parse(raw) as { actor: string; syncedAt?: string };
    return saved.actor === demoStore().session()?.user.id ? saved.syncedAt : undefined;
  } catch {
    return undefined;
  }
}
const demoClients = new WeakMap<DemoStore, SupabaseClient>();
export function demoClient(): SupabaseClient {
  const store = demoStore();
  const existing = demoClients.get(store);
  if (existing) return existing;
  const client = {
    from: (table: keyof Tables) => {
      const q = new DemoQuery(store, table);
      return Object.assign(q, { insert: (row: Row) => q.insertRow(row) });
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      try {
        if (isGuarulhosPilot() && name === 'move_delivery_to_next_departure') {
          const move = async () => {
            const actor = store.session()?.user.id;
            if (!await guarulhosOnline()) throw new Error(offlineDepartureMessage);
            if (!actor || store.session()?.user.id !== actor
              || (window.localStorage.getItem(pilotProfile) ?? 'demo-driver-ana') !== actor)
              throw new Error('O perfil mudou. Atualize a lista antes de continuar.');
            const data = store.rpc(name, args);
            if (guarulhosDeliveriesSyncTime()) {
              try { saveGuarulhosDeliveries(actor); }
              catch { /* A movimentação fictícia já foi gravada. O retrato offline será atualizado na próxima consulta. */ }
            }
            return { data, error: null };
          };
          return await (navigator.locks ? navigator.locks.request(pilotOperations, move) : move());
        }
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
  } as unknown as SupabaseClient;
  demoClients.set(store, client);
  return client;
}
