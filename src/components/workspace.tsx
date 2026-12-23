'use client';
import { isGuarulhosPilot, pilotGuide } from '@/lib/guarulhos-pilot';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import {
  LayoutDashboard,
  Route as RouteIcon,
  Upload,
  Users,
  Truck,
  Settings,
  LogOut,
  Search,
  Plus,
  ArrowUpRight,
  ChevronRight,
  Package,
  CheckCircle2,
  AlertTriangle,
  Download,
  Menu,
  X,
  ShieldCheck,
  CalendarDays,

  ChevronDown,
  User,
  WifiOff,
  ArrowLeft,
} from 'lucide-react';
import type { User as AuthUser } from '@supabase/supabase-js';
import { allRows, configured, db, rpc } from '@/lib/supabase';
import { demoStore, DEMO_MANAGER } from '@/lib/demo';
import type { Profile, Route, Delivery, DeliveryDeparture, DepartureOrder, Vehicle } from '@/lib/types';
import { statusLabel, routeLabel } from '@/lib/types';
import { downloadDeliveries, exportRows } from '@/lib/delivery-export';
import { displayPlannedDate } from '@/lib/delivery-display';
import { operationDrivers } from '@/lib/driver-operation';
import { buildDepartureGroups, departureLabel, departureMapItems, routeOriginLabels } from '@/lib/delivery-departures';
import Auth from './auth';
import RoutePanel from './route-panel';
import DeliveryOperations from './delivery-operations';
import AccountAdministration from './account-administration';
import SecurityCenter, { MfaChallenge } from './security-center';
import DriverDepartureSummary from './first-departure-summary';
import DeliveryDepartures from './delivery-departures';
import DriverEasyRoutes from './driver-easy-routes';
import DriverOperation, { DriverCards } from './driver-operation';
import PresetRoutes from './preset-routes';
import { Logo, Modal, ModalClose, Field, Empty, Busy, DeliveryStatus } from './ui';
import StatusMark from './react-bits-status-mark/StatusMark';
const DeliveryMap = dynamic(() => import('./delivery-map'), { ssr: false });
type Page =
  'overview' | 'routes' | 'departures' | 'import' | 'drivers' | 'vehicles' | 'settings';
const navItems: {
  id: Page;
  label: string;
  icon: typeof RouteIcon;
  manager?: boolean;
}[] = [
  {
    id: 'overview',
    label: 'Visão geral',
    icon: LayoutDashboard,
    manager: true,
  },
  { id: 'routes', label: 'Minhas entregas', icon: RouteIcon },
  { id: 'import', label: 'Importar e Exportar', icon: Upload, manager: true },
  { id: 'drivers', label: 'Motoristas e Gestores', icon: Users, manager: true },
  { id: 'departures', label: 'Saída dos motoristas', icon: Package, manager: true },
];
function subscribeOnline(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}
export default function Workspace({ demo = false }: { demo?: boolean }) {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null),
    [authReady, setAuthReady] = useState(!configured() && !demo),
    [profile, setProfile] = useState<Profile | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]),
    [deliveries, setDeliveries] = useState<Delivery[]>([]),
    [drivers, setDrivers] = useState<Profile[]>([]),
    [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [page, setPage] = useState<Page>('routes'),
    [routeId, setRouteId] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [loadError, setLoadError] = useState(''),
    [busy, setBusy] = useState(false),
    [menu, setMenu] = useState(false);
  const [desktopMenu, setDesktopMenu] = useState(true);
  const [updatingData, setUpdatingData] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [toast, setToast] = useState<{
    message: string;
    error: boolean;
  } | null>(null),
    [modal, setModal] = useState<'route' | 'driver' | 'vehicle' | null>(null),
    [modalError, setModalError] = useState('');
  const [search, setSearch] = useState(''),
    [date, setDate] = useState(''),
    [endDate, setEndDate] = useState(''),
    [filter, setFilter] = useState('all'),
    [reportStatus, setReportStatus] = useState('all');
  const [dirty, setDirty] = useState(false);
  const [discardRevision, setDiscardRevision] = useState(0);
  const [driverDeliveryId, setDriverDeliveryId] = useState<string>();
  const [operationDriverId, setOperationDriverId] = useState<string | null>(null);
  const [driverMapKey, setDriverMapKey] = useState<string | null>(null);
  const [driverDepartures, setDriverDepartures] = useState<DeliveryDeparture[]>([]);
  const [departureOrders, setDepartureOrders] = useState<DepartureOrder[] | null>(null);
  const cardScroll = useRef(0);
  const returnScroll = useRef<number | null>(null);
  const currentAuthId = useRef<string | null>(null);
  const initialPageAuthId = useRef<string | null>(null);
  const clearOperation = useCallback(() => {
    setMfaRequired(false);
    setProfile(null);
    setRoutes([]);
    setDeliveries([]);
    setDrivers([]);
    setVehicles([]);
    setRouteId(null);
    setOperationDriverId(null);
    setDriverDeliveryId(undefined);
    setDriverMapKey(null);
    setDriverDepartures([]);
    setDepartureOrders(null);
    setModal(null);
    setDirty(false);
  }, []);
  const updateDriverDepartures = useCallback((waves: DeliveryDeparture[], driverId: string) => {
    if (currentAuthId.current === driverId) setDriverDepartures(waves);
  }, []);
  function discardAllowed() {
    if (!dirty) return true;
    if (
      !window.confirm(
        'Há uma sequência não salva. Deseja descartá-la e continuar?',
      )
    )
      return false;
    setDirty(false);
    setDiscardRevision((v) => v + 1);
    return true;
  }
  const notify = useCallback(
    (message: string, error = false) => setToast({ message, error }),
    [],
  );
  useEffect(() => {
    if (!configured() && !demo) return;
    let active = true;
    const accept = (user: AuthUser | null) => {
      if (!active) return;
      if (currentAuthId.current !== (user?.id ?? null)) {
        initialPageAuthId.current = null;
        clearOperation();
        setLoadError('');
        setLoading(!!user);
        if (user) setPage(demo && user.id === DEMO_MANAGER ? 'overview' : 'routes');
      }
      currentAuthId.current = user?.id ?? null;
      setAuthUser((current) => (current?.id === user?.id ? current : user));
      setAuthReady(true);
    };
    db()
      .auth.getSession()
      .then(({ data: { session } }) => {
        if (active) accept(session?.user ?? null);
      });
    const {
      data: { subscription },
    } = db().auth.onAuthStateChange((_event, session) => {
      accept(session?.user ?? null);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [demo, clearOperation]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6500);
    return () => clearTimeout(t);
  }, [toast]);
  const refresh = useCallback(async () => {
    if (!authUser) return;
    setLoadError('');
    try {
      const { data: p, error } = await db()
        .from('profiles')
        .select('*')
        .eq('id', authUser.id)
        .single();
      if (error) {
        if (error.code === 'PGRST301' || error.code === 'PGRST303')
          throw new Error('Sessão inválida ou expirada. Entre novamente.');
        throw new Error('Não foi possível carregar seu perfil.');
      }
      if (!p.active)
        throw new Error(
          'Seu acesso foi desativado. Entre em contato com o gestor.',
        );
      // Verify the assurance level before loading operational data for a manager.
      if (!demo && p.role === 'manager') {
        const aal = await db().auth.mfa.getAuthenticatorAssuranceLevel();
        if (currentAuthId.current !== authUser.id) return;
        if (aal.error || !aal.data) throw new Error('Não foi possível confirmar o nível de segurança da sessão.');
        if (aal.data.nextLevel === 'aal2' && aal.data.currentLevel !== 'aal2') {
          clearOperation();
          setMfaRequired(true);
          return;
        }
      }
      if (currentAuthId.current !== authUser.id) return;
      setMfaRequired(false);
      const [r, d, v, people, orders, waves] = await Promise.all([
        allRows<Route>('routes', 'planned_date'),
        allRows<Delivery>('deliveries', 'id'),
        allRows<Vehicle>('vehicles'),
        p.role === 'manager' ? allRows<Profile>('profiles') : Promise.resolve([p]),
        p.role === 'driver' ? db().rpc('get_departure_orders') : Promise.resolve(null),
        p.role === 'manager' ? allRows<DeliveryDeparture>('delivery_departures') : Promise.resolve(null),
      ]);
      if (currentAuthId.current !== authUser.id) return;
      if (initialPageAuthId.current !== authUser.id) {
        setPage(p.role === 'manager' ? 'overview' : 'routes');
        initialPageAuthId.current = authUser.id;
      }
      setProfile(p);
      setRoutes(r);
      setDeliveries(d);
      if (waves) setDriverDepartures(waves);
      setVehicles(v);
      setDrivers(people);
      setDepartureOrders(orders && !orders.error ? orders.data ?? [] : null);
      setRouteId((current) => r.some((route) => route.id === current) ? current : null);
    } catch (e) {
      if (currentAuthId.current === authUser.id) {
        clearOperation();
        setLoadError((e as Error).message);
      }
    } finally {
      if (currentAuthId.current === authUser.id) setLoading(false);
    }
  }, [authUser, clearOperation, demo]);
  async function refreshData() {
    if (updatingData) return;
    setUpdatingData(true);
    try {
      await refresh();
    } finally {
      setUpdatingData(false);
    }
  }
  useEffect(() => {
    if (!authUser) return;
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [authUser, refresh]);
  const selected = routes.find((r) => r.id === routeId);
  const driverGroups = useMemo(
    () => driverMapKey !== null && profile?.role === 'driver'
      ? buildDepartureGroups(routes, deliveries, driverDepartures, profile.id, departureOrders ?? [])
      : [],
    [routes, deliveries, driverMapKey, driverDepartures, departureOrders, profile],
  );
  const driverGroup = driverGroups.find((group) => group.key === driverMapKey) ?? driverGroups[0];
  const driverRoute = driverGroup && (
    driverGroup.entries.find(({ route }) => route.id === routeId) ??
    driverGroup.entries.find(({ route }) => route.state === 'in_progress' && route.released) ??
    driverGroup.entries.find(({ route }) => route.released) ??
    driverGroup.entries[0]
  ).route;
  const originLabels = useMemo(() => routeOriginLabels(routes), [routes]);
  const driverMapItems = useMemo(() => driverGroup ? departureMapItems(driverGroup) : [], [driverGroup]);
  const driverRouteItems = useMemo(() => driverGroup?.entries.filter(({ route }) => route.id === driverRoute?.id)
    .map(({ delivery }) => delivery).sort((a, b) => a.position - b.position) ?? [], [driverGroup, driverRoute]);
  useEffect(() => {
    if (driverMapKey !== null || page !== 'routes' || returnScroll.current === null) return;
    const top = returnScroll.current;
    const frame = requestAnimationFrame(() => {
      window.scrollTo(0, top);
      returnScroll.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [driverMapKey, page]);
  const routeDeliveries = useMemo(
    () =>
      deliveries
        .filter((d) => d.route_id === routeId)
        .sort((a, b) => a.position - b.position),
    [deliveries, routeId],
  );
  const visibleRoutes = useMemo(
    () =>
      routes.filter((r) => {
        const q = search.trim().toLocaleLowerCase('pt-BR');
        return (
          (page === 'overview' ? ((!date || r.planned_date >= date) && (!endDate || r.planned_date <= endDate)) : (!date || r.planned_date === date)) &&
          (filter === 'all' || r.state === filter) &&
          (!q ||
            `${r.name} ${r.region} ${drivers.find((d) => d.id === r.driver_id)?.name ?? ''}`
              .toLowerCase()
              .includes(q) ||
            deliveries.some(
              (d) =>
                d.route_id === r.id &&
                `${d.customer} ${d.order_number} ${d.invoice_number}`
                  .toLowerCase()
                  .includes(q),
            ))
        );
      }),
    [routes, search, date, endDate, page, filter, drivers, deliveries],
  );
  const visibleDeliveries = deliveries.filter(
    (d) =>
      visibleRoutes.some((r) => r.id === d.route_id) &&
      (reportStatus === 'all' || d.status === reportStatus),
  );
  const driverSummaries = useMemo(() => {
    if (profile?.role !== 'manager' || page !== 'routes' || operationDriverId || selected) return [];
    const visibleDriverIds = new Set(visibleRoutes.map((route) => route.driver_id));
    const query = search.trim().toLocaleLowerCase('pt-BR');
    const summaries = operationDrivers(drivers, routes, deliveries, date);
    if (!query && !date && filter === 'all') return summaries;
    return summaries.filter(({ person }) => visibleDriverIds.has(person.id) ||
      (query && !date && filter === 'all' && person.name.toLocaleLowerCase('pt-BR').includes(query)));
  }, [profile?.role, page, operationDriverId, selected, visibleRoutes, search, drivers, routes, deliveries, date, filter]);
  const operationDriver = drivers.find((driver) => driver.id === operationDriverId && driver.active && driver.role === 'driver');
  async function logout() {
    if (!discardAllowed()) return;
    await db().auth.signOut();
    setRouteId(null);
  }
  function openModal(value: typeof modal) {
    setModalError('');
    setModal(value);
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setModalError('');
    const form = new FormData(e.currentTarget);
    try {
      if (modal === 'route')
        await rpc('create_route', {
          p_name: form.get('name'),
          p_region: form.get('region'),
          p_date: form.get('date'),
          p_driver: form.get('driver'),
          p_vehicle: form.get('vehicle') || null,
        });
      if (modal === 'vehicle') {
        const { error } = await db()
          .from('vehicles')
          .insert({
            name: form.get('name'),
            plate: String(form.get('plate'))
              .toUpperCase()
              .replace(/[^A-Z0-9]/g, ''),
          });
        if (error) throw new Error(error.code === '23505'
          ? 'Esta placa já está cadastrada.'
          : 'Não foi possível cadastrar o veículo. Confira os dados.');
      }
      if (modal === 'driver' && demo)
        demoStore().createDriver(String(form.get('name')));
      if (modal === 'driver' && !demo) {
        const {
          data: { session },
        } = await db().auth.getSession();
        if (!session) throw new Error('Sessão expirada. Entre novamente.');
        const response = await fetch('/api/drivers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            name: form.get('name'),
            email: form.get('email'),
            password: form.get('password'),
          }),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error ?? 'Não foi possível cadastrar o motorista.');
        }
      }
      setModal(null);
      await refresh();
      notify('Cadastro realizado.');
    } catch (e) {
      setModalError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleDriver(driver: Profile) {
    setBusy(true);
    try {
      if (demo) {
        demoStore().activate(driver.id, !driver.active);
        await refresh();
        notify('Acesso demonstrativo atualizado somente neste navegador.');
        return;
      }
      const {
        data: { session },
      } = await db().auth.getSession();
      if (!session) throw new Error('Sessão expirada. Entre novamente.');
      const res = await fetch('/api/drivers', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ id: driver.id, active: !driver.active }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? 'Não foi possível atualizar o acesso.');
      }
      await refresh();
      notify('Acesso atualizado.');
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  async function exportReport() {
    setBusy(true);
    try {
      await downloadDeliveries(exportRows(visibleDeliveries, routes, drivers), 'xlsx', demo);
      notify('Relatório Excel exportado.');
    } catch {
      notify('Não foi possível exportar o relatório.', true);
    } finally {
      setBusy(false);
    }
  }
  if (!authReady)
    return (
      <div className="full-loading">
        <Logo />
        <Busy />
      </div>
    );
  if (!authUser) return <Auth demo={demo} />;
  if (mfaRequired && !demo) return <MfaChallenge onVerified={()=>{setLoading(true);setMfaRequired(false);void refresh();}} onLogout={()=>void logout()}/>;
  if (
    loading ||
    (profile && profile.id !== authUser.id) ||
    (!profile && !loadError)
  )
    return (
      <div className="full-loading">
        <Logo />
        <Busy />
      </div>
    );
  if (!profile || loadError)
    return (
      <div className="error-screen">
        <Logo />
        <h2>Não foi possível carregar sua operação</h2>
        <p role="alert">
          {loadError || 'Perfil indisponível. Confira as migrations do banco.'}
        </p>
        <div className="actions">
          <button className="btn secondary" onClick={logout}>
            Sair
          </button>
          <button
            className="btn primary"
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  const manager = profile.role === 'manager',
    driverCount = drivers.filter((d) => d.role === 'driver' && d.active).length;
  const demoNextWorkdaySource = demo && manager
    ? (routes.find((r) =>
        r.id === (isGuarulhosPilot() ? 'demo-guarulhos-route-2' : 'demo-route-draft')
        && r.state === 'planned' && !r.released)
      ?? routes.find((r) => r.state === 'planned' && !r.released) ?? routes[0])
    : undefined;
  const names: Record<Page, string> = {
    overview: 'Visão geral',
    routes: manager ? 'Rotas de entrega' : 'Minhas entregas',
    departures: 'Saída dos motoristas',
    import: 'Importar rotas e exportar entregas',
    drivers: 'Motoristas e Seus Gestores',
    vehicles: 'Veículos',
    settings: 'Minha conta',
  };
  const title =
    page === 'overview'
      ? 'Visão geral das entregas'
      : page === 'routes'
        ? manager
          ? 'Rotas dos motoristas'
          : 'Minhas entregas'
        : names[page];
  function changePage(p: Page, originalRouteId?: string) {
    if (!discardAllowed()) return;
    setPage(p);
    setEndDate('');
    setMenu(false);
    setSearch('');
    setFilter('all');
    setDate('');
    if (manager || p === 'routes') {
      if (!manager && driverMapKey !== null) returnScroll.current = cardScroll.current;
      setRouteId(originalRouteId ?? null);
      setOperationDriverId(null);
      setDriverMapKey(null);
      setDriverDeliveryId(undefined);
    }
    if (originalRouteId) window.scrollTo(0, 0);
  }
  function openOperationDriver(id: string) {
    if (!discardAllowed()) return;
    setRouteId(null);
    setOperationDriverId(id);
    window.scrollTo(0, 0);
  }
  function openOperationRoute(route: Route) {
    if (!discardAllowed()) return;
    setRouteId(route.id);
    void refresh();
    window.scrollTo(0, 0);
  }
  function closeOperationDetail() {
    if (!discardAllowed()) return;
    if (selected) setRouteId(null);
    else setOperationDriverId(null);
    window.scrollTo(0, 0);
  }
  function openDriverMap(groupKey: string) {
    if (!discardAllowed()) return;
    cardScroll.current = window.scrollY;
    setDriverMapKey(groupKey);
    setDriverDeliveryId(undefined);
    setRouteId(null);
    window.scrollTo(0, 0);
  }
  function changeDriverMapGroup(groupKey: string) {
    if (!driverGroups.some((group) => group.key === groupKey) || !discardAllowed()) return;
    setDriverMapKey(groupKey);
    setDriverDeliveryId(undefined);
    setRouteId(null);
  }
  function focusDriverMapStop(id: string) {
    const item = driverMapItems.find((delivery) => delivery.id === id);
    if (!item || !discardAllowed()) return;
    setDriverDeliveryId(id);
    setRouteId(item.route_id);
  }
  function closeDriverRoute() {
    if (!discardAllowed()) return;
    returnScroll.current = cardScroll.current;
    setRouteId(null);
    setDriverMapKey(null);
    setDriverDeliveryId(undefined);
  }
  const reviewingDriverRoute = page === 'routes' && !manager && driverMapKey !== null;
  const reviewingOperation = page === 'routes' && manager && !!(operationDriver || selected);
  return (
    <div className={'app-shell ' + (demo ? 'demo-shell ' : '') + (!desktopMenu ? 'desktop-collapsed' : '')}>
      {demo && (
        <div
          className="demo-toolbar"
          role="region"
          aria-label="Controles da demonstração"
        >
          <div>
            <strong>DEMONSTRAÇÃO ISOLADA</strong>
            <span>
              Dados fictícios · salvos só neste navegador · sem Supabase
            </span>
          </div>
          <div className="demo-controls">
            <label>
              <span>Testar como</span>
              <select
                aria-label="Alternar perfil demonstrativo"
                value={profile.id}
                onChange={(e) => {
                  if (discardAllowed()) demoStore().choose(e.target.value);
                }}
              >
                {demoStore()
                  .actors()
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.role === 'manager' ? 'Gestora' : 'Motorista'}:{' '}
                      {p.name.replace(' · demonstração', '')}
                    </option>
                  ))}
              </select>
            </label>
            <button
              className="btn secondary"
              onClick={() => {
                if (
                  discardAllowed() &&
                  window.confirm(
                    'Reiniciar apenas os dados fictícios desta demonstração?',
                  )
                ) {
                  demoStore().reset();
                  void refresh();
                }
              }}
            >
              Reiniciar demo
            </button>
            <a
              className="btn secondary"
              href={pilotGuide}
              target="_blank"
              rel="noreferrer"
            >
              Demo × banco real
            </a>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- O acesso real precisa carregar um documento com a CSP da sessão real. */}
            <a className="demo-exit" href="/">
              Acesso real
            </a>
          </div>
        </div>
      )}
      <aside id="main-sidebar" className={'sidebar ' + (menu ? 'is-open' : '')}>
        <Logo light full />
        <span className="sidebar-caption">{manager ? 'PAINEL DO GESTOR' : 'PAINEL DO MOTORISTA'}</span>
        <nav aria-label="Navegação principal">
          {navItems
            .filter((n) => !n.manager || manager)
            .map((n) => (
              <button
                key={n.id}
                className={page === n.id ? 'nav-item active' : 'nav-item'}
                onClick={() => changePage(n.id)}
              >
                <n.icon size={20} />
                {n.id === 'routes' && manager ? 'Rotas de entrega' : n.label}
                {n.id === 'routes' && (
                  <span className="nav-count">{manager ? routes.length : deliveries.length}</span>
                )}
              </button>
            ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            className={'nav-item ' + (page === 'settings' ? 'active' : '')}
            onClick={() => changePage('settings')}
          >
            <Settings size={19} /> Editar
          </button>

        </div>
      </aside>
      <button type="button" className="icon-btn desktop-menu"
        aria-label={desktopMenu ? 'Fechar menu' : 'Abrir menu'}
        aria-expanded={desktopMenu} aria-controls="main-sidebar"
        onClick={() => setDesktopMenu((open) => !open)}>
        <span className="t-icon-swap" data-state={desktopMenu ? 'b' : 'a'} aria-hidden="true">
          <span className="t-icon" data-icon="a"><Menu size={22} /></span>
          <span className="t-icon" data-icon="b"><X size={22} /></span>
        </span>
      </button>
      {menu && (
        <button
          className="sidebar-backdrop"
          aria-label="Fechar menu"
          onClick={() => setMenu(false)}
        />
      )}
      <div className="app-main">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-btn mobile-menu"
              type="button"
              aria-label={menu ? 'Fechar menu' : 'Abrir menu'}
              aria-expanded={menu}
              aria-controls="main-sidebar"
              onClick={() => setMenu((open) => !open)}
            >
              <span className="t-icon-swap" data-state={menu ? 'b' : 'a'} aria-hidden="true">
                <span className="t-icon" data-icon="a"><Menu size={22} /></span>
                <span className="t-icon" data-icon="b"><X size={22} /></span>
              </span>
            </button>
            <span>Rotas</span>
            <ChevronRight size={14} />
            <strong>{names[page]}</strong>
          </div>
          <div className="topbar-right">
            <span className="secure-badge">
              <ShieldCheck size={15} /> Acesso{' '}
              {demo ? 'simulado' : manager ? 'gestor' : 'motorista'}
            </span>
            <span className="topbar-divider" />
            <button
              className="profile-btn"
              onClick={() => changePage('settings')}
            >
              <span className="avatar">
                {profile.name
                  .split(' ')
                  .map((n) => n[0])
                  .slice(0, 2)
                  .join('')
                  .toUpperCase()}
              </span>
              <span>
                <strong>{profile.name}</strong>
                <small>{manager ? 'Gestor da operação' : 'Motorista'}</small>
              </span>
              <ChevronDown size={16} />
            </button>
          </div>
        </header>
        <main className="main-content" data-page={page}>
          {demo && manager && (
            <section className="panel demo-feature-access" aria-label="Acessar funcionalidades novas">
              <div className="demo-feature-heading">
                <div>
                  <strong>Novidades para testar</strong>
                  <p>
                    Demonstração de Guarulhos com dados fictícios. Crie a primeira saída
                    do próximo dia, transfira entregas e importe CEP + motorista aqui mesmo.
                  </p>
                </div>
                <div className="actions">
                    <button type="button" className="btn secondary"
                      disabled={!demoNextWorkdaySource}
                      onClick={() => {
                        if (demoNextWorkdaySource) changePage('routes', demoNextWorkdaySource.id);
                      }}>
                      Abrir rota do motorista
                    </button>
                    <button type="button" className="btn secondary"
                      onClick={() => changePage('import')}>
                      Testar importação CEP + motorista
                    </button>
                </div>
              </div>
              <p className="muted">
                As operações desta demonstração ficam apenas neste navegador,
                sem criar entregas reais ou modificar o Supabase.
              </p>
            </section>
          )}
          {!online && (
            <div className="notice warning" role="alert">
              <WifiOff size={18} />
              Sem conexão. Os dados visíveis são da última leitura; novas
              alterações precisam de conexão para serem salvas.
            </div>
          )}
          {page !== 'overview' && !reviewingDriverRoute && !reviewingOperation && <div className="page-heading">
            <div>

              <h1>{title}</h1>
              {page === 'routes' && <p>{manager ? 'Organize as entregas e acompanhe sua equipe.' : 'Confira suas entregas e organize as saídas.'}</p>}
            </div>
            <div className="heading-actions">
              <button
                className="icon-btn refresh-btn"
                aria-label={updatingData ? 'Atualizando dados' : 'Atualizar dados'}
                title={updatingData ? 'Atualizando dados' : 'Atualizar dados'}
                aria-busy={updatingData}
                disabled={busy || updatingData}
                onClick={() => {
                  if (discardAllowed()) void refreshData();
                }}
              >
                <span aria-hidden="true"><StatusMark status={updatingData ? 'running' : 'pending'} size={18} /></span>
              </button>
              {manager && page === 'routes' && (
                <button className="btn secondary" onClick={() => changePage('departures')}>Saída dos motoristas</button>
              )}
              {manager && ['routes', 'overview'].includes(page) && (
                <button
                  className="btn primary"
                  onClick={() => openModal('route')}
                >
                  <Plus size={18} />
                  Nova rota
                </button>
              )}
            </div>
          </div>}
          {manager && page === 'routes' && !reviewingOperation && (
            <div className="filterbar">
              <label className="search-field">
                <Search size={18} />
                <input
                  aria-label="Buscar rotas, motorista, pedido, cliente ou nota fiscal"
                  placeholder="Buscar rota, cliente, pedido ou nota fiscal…"
                  value={search}
                  onChange={(e) => {
                    if (discardAllowed()) setSearch(e.target.value);
                  }}
                />
              </label>
              <label className="filter-control">
                <CalendarDays size={17} />
                <input
                  type="date"
                  aria-label="Filtrar por data da rota"
                  value={date}
                  onChange={(e) => {
                    if (discardAllowed()) setDate(e.target.value);
                  }}
                />
              </label>
              <select
                aria-label="Filtrar por status da rota"
                value={filter}
                onChange={(e) => {
                  if (discardAllowed()) setFilter(e.target.value);
                }}
              >
                <option value="all">Todas as situações</option>
                <option value="planned">Planejadas</option>
                <option value="in_progress">Em andamento</option>
                <option value="completed">Finalizadas</option>
              </select>
              {(date || search || filter !== 'all') && (
                <button
                  className="icon-btn"
                  aria-label="Limpar filtros"
                  onClick={() => {
                    setDate('');
                    setSearch('');
                    setFilter('all');
                  }}
                >
                  <X size={18} />
                </button>
              )}
            </div>
          )}
          {page === 'overview' && manager && (
            <>
              <header className="overview-heading">
                <h1>{title}</h1>
                <div className="overview-filters">
                  <div className="overview-control"><span>Período</span>
                    <details className="overview-popover"><summary><CalendarDays size={16}/>{date || endDate
                      ? [date ? displayPlannedDate(date) : 'Início', endDate ? displayPlannedDate(endDate) : 'Sem data final'].join(' – ')
                      : 'Todas as datas'}<ChevronDown size={14}/></summary>
                      <div className="overview-options">
                        <label>De<input type="date" value={date} max={endDate || undefined} onChange={e => setDate(e.target.value)}/></label>
                        <label>Até<input type="date" value={endDate} min={date || undefined} onChange={e => setEndDate(e.target.value)}/></label>
                        <button className="text-btn" onClick={() => {setDate(''); setEndDate('');}}>Limpar período</button>
                      </div>
                    </details>
                  </div>
                  <label className="overview-control"><span>Situação</span>
                    <select value={filter} onChange={e => setFilter(e.target.value)}>
                      <option value="all">Todas as situações</option><option value="planned">Planejadas</option>
                      <option value="in_progress">Em andamento</option><option value="completed">Finalizadas</option>
                    </select>
                  </label>
                  <details className="overview-popover overview-actions"><summary aria-label="Busca e ações da visão geral"><Search size={17}/></summary>
                    <div className="overview-options">
                      <label>Buscar entregas<input type="search" value={search} placeholder="Rota, cliente, pedido ou NF" onChange={e => setSearch(e.target.value)}/></label>
                      <button className="btn secondary" onClick={() => void refreshData()} disabled={busy || updatingData} aria-busy={updatingData}><span aria-hidden="true"><StatusMark status={updatingData ? 'running' : 'pending'} size={15} /></span> {updatingData ? 'Atualizando dados…' : 'Atualizar dados'}</button>
                      <button className="btn primary" onClick={() => openModal('route')}><Plus size={15}/> Nova rota</button>
                    </div>
                  </details>
                </div>
              </header>
              <DriverDepartureSummary routes={visibleRoutes} deliveries={visibleDeliveries} departures={driverDepartures} people={drivers} />
              <div className="dashboard-grid">
                <div className="panel routes-overview" style={{ display: 'none' }}>
                  <div className="panel-heading">
                    <h2>Rotas em foco</h2>
                    <span className="muted">{visibleRoutes.length} rotas</span>
                  </div>
                  {!visibleRoutes.length ? (
                    <Empty
                      title="Sua operação começa com uma rota"
                      text="Cadastre a equipe, crie uma rota e importe suas entregas."
                      action={
                        <button
                          className="btn primary"
                          onClick={() => openModal('route')}
                        >
                          Criar primeira rota
                          <Plus size={17} />
                        </button>
                      }
                    />
                  ) : (
                    visibleRoutes.map((r) => {
                      const stops = deliveries.filter(
                        (d) => d.route_id === r.id,
                      ),
                        complete = stops.filter(
                          (d) => d.status === 'delivered',
                        ).length;
                      return (
                        <button
                          key={r.id}
                          className="overview-route"
                          onClick={() => changePage('routes', r.id)}
                        >
                          <span className="route-icon">
                            <RouteIcon size={22} />
                          </span>
                          <span>
                            <strong>{r.name}</strong>
                            <small>
                              {drivers.find((d) => d.id === r.driver_id)?.name}{' '}
                              · {r.region || 'Região não informada'}
                            </small>
                            <progress
                              value={complete}
                              max={stops.length || 1}
                            />
                            <small>
                              {complete} de {stops.length} entregas concluídas
                            </small>
                          </span>
                          <span className={'badge ' + r.state}>
                            {routeLabel[r.state]}
                          </span>
                          <ArrowUpRight size={19} />
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="dashboard-map">
                  <DeliveryMap
                    items={visibleDeliveries}
                    selected={null}
                    onSelect={(id) => {
                      const d = deliveries.find((x) => x.id === id);
                      if (d) changePage('routes', d.route_id);
                    }}
                  />
                </div>
              </div>
            <div className="panel reports" style={{ display: 'none' }}>
                <div className="panel-heading">
                  <div>
                    <h2>Relatório de entregas</h2>
                    <p className="muted">
                      {driverCount} motorista(s) ativo(s) · dados conforme
                      filtros de rota e entrega
                    </p>
                  </div>
                  <div className="actions">
                    <select
                      aria-label="Filtrar status de entrega no relatório"
                      value={reportStatus}
                      onChange={(e) => setReportStatus(e.target.value)}
                    >
                      <option value="all">Todos os status</option>
                      {Object.entries(statusLabel).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn secondary"
                      disabled={busy || !visibleDeliveries.length}
                      onClick={exportReport}
                    >
                      <Download size={17} />
                      Excel
                    </button>
                  </div>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Cliente / pedido</th>
                        <th>Nota fiscal</th>
                        <th>Rota / motorista</th>
                        <th>Status</th>
                        <th>Previsão</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleDeliveries.map((d) => {
                        const r = routes.find((r) => r.id === d.route_id)!;
                        return (
                          <tr key={d.id}>
                            <td>
                              <strong>{d.customer}</strong>
                              <small>{d.order_number || 'Sem pedido'}</small>
                            </td>
                            <td>{d.invoice_number || '—'}</td>
                            <td>
                              {r.name}
                              <small>
                                {
                                  drivers.find((p) => p.id === r.driver_id)
                                    ?.name
                                }
                              </small>
                            </td>
                            <td>
                              <DeliveryStatus status={d.status} />
                            </td>
                            <td>{d.scheduled_date || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {!visibleDeliveries.length && (
                    <p className="table-empty">
                      Nenhuma entrega para estes filtros.
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
          {page === 'routes' && !manager && (
            <>
              <div hidden={reviewingDriverRoute}>
                <DriverEasyRoutes profile={profile} routes={routes} deliveries={deliveries} departures={driverDepartures} onRefresh={refresh} onOpenMap={openDriverMap} />
                <DeliveryDepartures profile={profile} people={drivers} routes={routes} deliveries={deliveries}
                  onRefresh={refresh} onOpenMap={openDriverMap} onDeparturesChange={updateDriverDepartures} active={!reviewingDriverRoute}
                  orders={departureOrders} onDirtyChange={setDirty} discardRevision={discardRevision} />
              </div>
              {reviewingDriverRoute && (
                <section className="driver-route-review" aria-label="Mapa das minhas entregas">
                  <div className="page-heading"><div><h1>Minhas entregas</h1><p>Segue as rotas</p></div></div>
                  {driverGroup && <DriverDepartureSummary routes={routes} deliveries={deliveries} departures={driverDepartures} driverId={profile.id} selectedDate={driverGroup.date} selectedNumber={driverGroup.number} />}
                  {driverGroup && driverRoute ? <RoutePanel
                    key={`${driverGroup.key}:${driverRoute.id}`}
                    route={driverRoute}
                    items={driverRouteItems}
                    displayLabel={originLabels.get(driverRoute.id) ?? driverRoute.name}
                    initialDeliveryId={driverDeliveryId}
                    startBlocked={routes.some((route) => route.driver_id === profile.id && route.id !== driverRoute.id && route.state === 'in_progress')}
                    departureMap={{
                      items: driverMapItems, label: departureLabel(driverGroup.number), routeLabels: originLabels,
                      releasedRoutes: new Set(driverGroup.entries.filter(({ route }) => route.released).map(({ route }) => route.id)),
                      select: focusDriverMapStop, back: closeDriverRoute, groupKey: driverGroup.key, changeGroup: changeDriverMapGroup,
                      groups: driverGroups.map((group) => ({ key: group.key, label: `${departureLabel(group.number)} · ${displayPlannedDate(group.date)}` })),
                    }}
                    profile={profile}
                    drivers={drivers}
                    vehicles={vehicles}
                    onRefresh={refresh}
                    notify={notify}
                    onDirtyChange={setDirty}
                  /> : <>
                    <button type="button" className="btn secondary driver-route-back" onClick={closeDriverRoute}>
                      <ArrowLeft size={17} aria-hidden="true" /> Voltar às minhas entregas
                    </button>
                    <Empty title="Nenhuma entrega para mostrar no mapa" text="As suas paradas aparecerão aqui quando houver entregas atribuídas." />
                  </>}
                </section>
              )}
            </>
          )}
          {page === 'departures' && manager && (
            <DeliveryDepartures profile={profile} people={drivers} routes={routes} deliveries={deliveries} onRefresh={refresh} />
          )}
          {page === 'routes' && manager && (
            <>
              {!selected && !operationDriver && <DriverCards summaries={driverSummaries} open={openOperationDriver} />}
              {operationDriver && !selected && <PresetRoutes driver={operationDriver} routes={routes} deliveries={deliveries} editable={!demo} onOpenRoute={openOperationRoute} onRefresh={refresh} />}
              {operationDriver &&
                <DriverOperation key={operationDriver.id} driver={operationDriver} routes={routes} deliveries={deliveries}
                  date={date} active={!selected} back={closeOperationDetail} openRoute={openOperationRoute} refresh={refresh} />}
              {selected && <section aria-label="Consulta da rota vinculada">
                <button type="button" className="btn secondary driver-route-back" onClick={closeOperationDetail}>
                  <ArrowLeft size={17} aria-hidden="true" /> {operationDriver ? 'Voltar ao mapa do motorista' : 'Voltar aos motoristas'}
                </button>
                <RoutePanel key={`${selected.id}-${discardRevision}`} route={selected} items={routeDeliveries}
                  profile={profile} drivers={drivers} vehicles={vehicles} planning={{ routes, deliveries }}
                  onRefresh={refresh} notify={notify} onDirtyChange={setDirty} />
              </section>}
            </>
          )}
          {page === 'import' && manager && (
            <DeliveryOperations routes={routes} deliveries={deliveries} people={drivers} onRefresh={refresh} />
          )}
          {page === 'drivers' && manager && !demo && <AccountAdministration people={drivers} routes={routes} deliveries={deliveries} actorId={profile.id} busy={busy} onRefresh={refresh} onToggle={toggleDriver} notify={notify}/>}
          {page === 'drivers' && manager && demo && (
            <div className="panel">
              <div className="panel-heading">
                <div>
             
                  <p className="muted">
                    {driverCount} motorista(s) com acesso ativo
                  </p>
                </div>
                <button
                  className="btn primary"
                  onClick={() => openModal('driver')}
                >
                  <Plus size={17} />
                  Cadastrar motorista
                </button>
              </div>
              {!drivers.some((d) => d.role === 'driver') ? (
                <Empty
                  title="Sua equipe começa aqui"
                  text="Cada motorista terá uma conta individual e acesso apenas às próprias rotas."
                />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Motorista</th>
                        <th>Rotas</th>
                        <th>Entregas / concluídas</th>
                        <th>Acesso</th>
                        <th>Ação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {drivers
                        .filter((d) => d.role === 'driver')
                        .map((d) => {
                          const owned = routes.filter(
                            (r) => r.driver_id === d.id,
                          ),
                            stops = deliveries.filter((s) =>
                              owned.some((r) => r.id === s.route_id),
                            );
                          return (
                            <tr key={d.id}>
                              <td>
                                <span className="driver-name">
                                  <span className="avatar">{d.name[0]}</span>
                                  <strong>{d.name}</strong>
                                </span>
                              </td>
                              <td>{owned.length}</td>
                              <td>
                                {stops.length} /{' '}
                                {
                                  stops.filter((s) => s.status === 'delivered')
                                    .length
                                }
                              </td>
                              <td>
                                <span
                                  className={
                                    'status-pill ' +
                                    (d.active ? 'delivered' : 'failed')
                                  }
                                >
                                  {d.active ? 'Ativo' : 'Desativado'}
                                </span>
                              </td>
                              <td>
                                <button
                                  className="text-btn"
                                  disabled={busy}
                                  onClick={() => toggleDriver(d)}
                                >
                                  {d.active
                                    ? 'Desativar acesso'
                                    : 'Reativar acesso'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          {page === 'vehicles' && manager && (
            <div className="panel">
              <div className="panel-heading">
                <div>
                  <h2>Sua frota, organizada</h2>
                  <p className="muted">
                    Veículos disponíveis para atribuição às rotas
                  </p>
                </div>
                <button
                  className="btn primary"
                  onClick={() => openModal('vehicle')}
                >
                  <Plus size={17} />
                  Cadastrar veículo
                </button>
              </div>
              {!vehicles.length ? (
                <Empty
                  title="Cadastre seu primeiro veículo"
                  text="Identifique os veículos por nome e placa para acompanhar cada rota."
                />
              ) : (
                <div className="vehicle-grid">
                  {vehicles.map((v) => (
                    <div className="vehicle-card" key={v.id}>
                      <Truck size={30} />
                      <h3>{v.name}</h3>
                      <span className="plate">{v.plate}</span>
                      <small>
                        {routes.filter((r) => r.vehicle_id === v.id).length}{' '}
                        rota(s) atribuída(s)
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {page === 'settings' && (
            <div className="settings-grid">
              {manager && !demo && <SecurityCenter key={profile.id} onRefresh={refresh}/>}
              <div className="panel settings-card">
                <span className="avatar large-avatar">{profile.name[0]}</span>
                <h2>{profile.name}</h2>
                <p>{authUser.email}</p>
                <span className="badge in_progress">
                  {manager ? 'Gestor' : 'Motorista'}
                </span>
                <div className="notice info">
                  <ShieldCheck size={18} />
                  Sua conta é individual. Não compartilhe sua senha.
                </div>
                <button className="btn secondary" onClick={logout}>
                  <LogOut size={17} />
                  Sair da conta
                </button>
              </div>
              <div className="panel settings-card">
                <h2>Alterar minha senha</h2>
                {demo ? (
                  <div className="notice warning">
                    Login e troca de senha reais exigem Supabase. Os seletores
                    da demonstração apenas simulam perfis; não são autenticação
                    nem segurança de produção.
                  </div>
                ) : (
                  <PasswordForm notify={notify} />
                )}
                <div className="settings-privacy">
                  <h3>Mapas e privacidade</h3>
                  <p>
                    {process.env.NEXT_PUBLIC_MAP_TILES_URL
                      ? 'Base cartográfica configurada pelo responsável.'
                      : 'Sem provedor externo de mapas. Nenhum endereço é enviado para geocodificação.'}{' '}
                    O GPS só abre após sua confirmação. O desempate por percurso
                    depende de um serviço de roteamento aprovado e de coordenadas conferidas.
                  </p>
                </div>
              </div>
            </div>
          )}
          <footer className="content-footer">
            <span>
              Rotas <span>•</span> Grupo Petra
            </span>
            <span>Horários do histórico em Brasília</span>
          </footer>
        </main>
      </div>
      <nav className="mobile-bottom-nav" aria-label="Acesso rápido">
        {navItems
          .filter((n) => !n.manager || manager)
          .slice(0, 4)
          .map((n) => (
            <button
              className={page === n.id ? 'active' : ''}
              key={n.id}
              onClick={() => changePage(n.id)}
            >
              <n.icon size={21} />
              <span>
                {n.id === 'routes'
                  ? manager ? 'Rotas' : 'Entregas'
                  : n.id === 'overview'
                    ? 'Painel'
                    : n.id === 'import'
                      ? 'Importar'
                      : n.label}
              </span>
            </button>
          ))}
        {!manager && (
          <button
            onClick={() => changePage('settings')}
            className={page === 'settings' ? 'active' : ''}
          >
            <User size={21} />
            <span>Minha conta</span>
          </button>
        )}
      </nav>
      {toast && (
        <div
          role={toast.error ? 'alert' : 'status'}
          className={'toast ' + (toast.error ? 'toast-error' : '')}
        >
          <span>
            {toast.error ? (
              <AlertTriangle size={20} />
            ) : (
              <CheckCircle2 size={20} />
            )}
          </span>
          {toast.message}
          <button
            className="icon-btn"
            aria-label="Fechar aviso"
            onClick={() => setToast(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {modal && (
        <Modal
          title={
            {
              route: 'Criar nova rota',
              driver: 'Cadastrar motorista',
              vehicle: 'Cadastrar veículo',
            }[modal]
          }
          onClose={() => {
            if (!busy) setModal(null);
          }}
        >
          <form onSubmit={submit}>
            {modalError && (
              <div role="alert" className="notice error">
                {modalError}
              </div>
            )}
            <Field
              label={
                modal === 'route'
                  ? 'Nome da rota'
                  : modal === 'vehicle'
                    ? 'Nome / modelo do veículo'
                    : 'Nome do motorista'
              }
            >
              <input
                name="name"
                autoComplete="off"
                required
                minLength={2}
                maxLength={150}
                placeholder={
                  modal === 'route'
                    ? 'Ex.: Zona Sul — manhã'
                    : modal === 'vehicle'
                      ? 'Ex.: Van de entregas'
                      : 'Nome completo'
                }
              />
            </Field>
            {modal === 'route' && (
              <>
                <Field label="Regiões atendidas">
                  <input
                    name="region"
                    maxLength={200}
                    placeholder="Ex.: Centro, Vila Mariana e Saúde"
                  />
                </Field>
                <Field label="Data prevista">
                  <input name="date" type="date" required />
                </Field>
                <Field label="Motorista responsável">
                  <select name="driver" required>
                    <option value="">Selecione</option>
                    {drivers
                      .filter((d) => d.role === 'driver' && d.active)
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="Veículo (opcional)">
                  <select name="vehicle">
                    <option value="">Sem veículo</option>
                    {vehicles.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.plate} · {v.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <p className="muted">
                  A rota nasce não liberada. Importe as entregas e libere pela
                  opção “Atribuição / liberar”.
                </p>
                {!driverCount && (
                  <div className="notice warning">
                    Cadastre um motorista antes de criar a rota.
                  </div>
                )}
              </>
            )}
            {modal === 'driver' && (
              <>
                <Field label="E-mail de acesso">
                  <input
                    name="email"
                    type="email"
                    autoComplete="off"
                    required
                    maxLength={254}
                  />
                </Field>
                {!demo && (
                  <Field label="Senha inicial (mínimo 12 caracteres)">
                    <input
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={12}
                      maxLength={128}
                    />
                  </Field>
                )}
                <p className="muted">
                  {demo
                    ? 'Cadastro fictício, sem conta, senha ou e-mail real. Use apenas dados de teste.'
                    : 'Entregue a senha por um canal seguro. O motorista pode alterá-la em Minha conta. O cadastro não envia e-mail automaticamente.'}
                </p>
              </>
            )}
            {modal === 'vehicle' && (
              <Field label="Placa">
                <input
                  name="plate"
                  required
                  minLength={7}
                  maxLength={8}
                  pattern="[A-Za-z]{3}-?[0-9][A-Za-z0-9][0-9]{2}"
                  placeholder="ABC1D23"
                />
              </Field>
            )}
            <div className="actions">
              <ModalClose disabled={busy}>Cancelar</ModalClose>
              <button
                className="btn primary"
                disabled={busy || (modal === 'route' && !driverCount)}
              >
                {busy ? <Busy /> : 'Salvar cadastro'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
function PasswordForm({
  notify,
}: {
  notify: (message: string, error?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function update(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const element = e.currentTarget,
      form = new FormData(element);
    if (form.get('password') !== form.get('confirmation')) {
      notify('As senhas não conferem.', true);
      return;
    }
    setBusy(true);
    try {
      const { error } = await db().auth.updateUser({
        password: String(form.get('password')),
      });
      if (error) throw new Error('Não foi possível trocar a senha. Confira a sessão e a política de senha.');
      element.reset();
      notify('Senha atualizada.');
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={update}>
      <Field label="Nova senha">
        <input
          type="password"
          name="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
        />
      </Field>
      <Field label="Confirme a senha">
        <input
          type="password"
          name="confirmation"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
        />
      </Field>
      <button className="btn primary" disabled={busy}>
        {busy ? <Busy /> : 'Atualizar senha'}
      </button>
    </form>
  );
}
