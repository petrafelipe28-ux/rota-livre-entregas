'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MapPin,
  Package,
  CheckCircle2,
  AlertTriangle,
  Download,
  RefreshCw,
  Menu,
  X,
  ShieldCheck,
  CalendarDays,
  Navigation,
  ChevronDown,
  User,
  WifiOff,
  ArrowLeft,
} from 'lucide-react';
import type { User as AuthUser } from '@supabase/supabase-js';
import { configured, db, rpc } from '@/lib/supabase';
import { demoStore, DEMO_MANAGER } from '@/lib/demo';
import type { Profile, Route, Delivery, Vehicle, Status } from '@/lib/types';
import { statusLabel, routeLabel } from '@/lib/types';
import { spreadsheetValues } from '@/lib/spreadsheet-values';
import { driverRoutes } from '@/lib/driver-routes';
import Auth from './auth';
import RoutePanel from './route-panel';
import ImportPanel from './import-panel';
import DriverRoutes from './driver-routes';
import { Logo, Modal, Field, Empty, Busy, DeliveryStatus } from './ui';
const DeliveryMap = dynamic(() => import('./delivery-map'), { ssr: false });
type Page =
  'overview' | 'routes' | 'import' | 'drivers' | 'vehicles' | 'settings';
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
  { id: 'routes', label: 'Minhas rotas', icon: RouteIcon },
  { id: 'import', label: 'Importar entregas', icon: Upload, manager: true },
  { id: 'drivers', label: 'Motoristas', icon: Users, manager: true },
  { id: 'vehicles', label: 'Veículos', icon: Truck, manager: true },
];
async function all<T>(table: string, order?: string): Promise<T[]> {
  const result: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = db()
      .from(table)
      .select('*')
      .range(offset, offset + 999);
    if (order) query = query.order(order, { ascending: true });
    query = query.order('id');
    const { data, error } = await query;
    if (error) throw new Error('Não foi possível carregar os dados da operação.');
    result.push(...(data as T[]));
    if (data.length < 1000) break;
  }
  return result;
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
    [menu, setMenu] = useState(false),
    [online, setOnline] = useState(true);
  const [toast, setToast] = useState<{
      message: string;
      error: boolean;
    } | null>(null),
    [modal, setModal] = useState<'route' | 'driver' | 'vehicle' | null>(null),
    [modalError, setModalError] = useState('');
  const [search, setSearch] = useState(''),
    [date, setDate] = useState(''),
    [filter, setFilter] = useState('all'),
    [reportStatus, setReportStatus] = useState('all');
  const [dirty, setDirty] = useState(false);
  const [discardRevision, setDiscardRevision] = useState(0);
  const [driverView, setDriverView] = useState<'cards' | 'list'>('cards');
  const [driverGroup, setDriverGroup] = useState(1);
  const [driverOpening, setDriverOpening] = useState<{ map?: boolean; deliveryId?: string }>({});
  const currentAuthId = useRef<string | null>(null);
  const clearOperation = useCallback(() => {
    setProfile(null);
    setRoutes([]);
    setDeliveries([]);
    setDrivers([]);
    setVehicles([]);
    setRouteId(null);
    setDriverView('cards');
    setDriverGroup(1);
    setDriverOpening({});
    setModal(null);
    setDirty(false);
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
  function chooseRoute(id: string) {
    if (id !== routeId && discardAllowed()) setRouteId(id);
  }
  const notify = useCallback(
    (message: string, error = false) => setToast({ message, error }),
    [],
  );
  useEffect(() => {
    if (!configured() && !demo) return;
    let active = true;
    const accept = (user: AuthUser | null) => {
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
  }, [demo]);
  useEffect(() => {
    setOnline(navigator.onLine);
    const yes = () => setOnline(true),
      no = () => setOnline(false);
    window.addEventListener('online', yes);
    window.addEventListener('offline', no);
    return () => {
      window.removeEventListener('online', yes);
      window.removeEventListener('offline', no);
    };
  }, []);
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
      const [r, d, v, people] = await Promise.all([
        all<Route>('routes', 'planned_date'),
        all<Delivery>('deliveries', 'id'),
        all<Vehicle>('vehicles'),
        p.role === 'manager' ? all<Profile>('profiles') : Promise.resolve([p]),
      ]);
      if (currentAuthId.current !== authUser.id) return;
      setProfile(p);
      setRoutes(r);
      setDeliveries(d);
      setVehicles(v);
      setDrivers(people);
      setRouteId((current) =>
        r.some((x) => x.id === current)
          ? current
          : p.role === 'manager'
            ? (r.find((x) => x.state === 'in_progress')?.id ?? r[0]?.id ?? null)
            : null,
      );
    } catch (e) {
      if (currentAuthId.current === authUser.id) {
        clearOperation();
        setLoadError((e as Error).message);
      }
    } finally {
      if (currentAuthId.current === authUser.id) setLoading(false);
    }
  }, [authUser, clearOperation]);
  useEffect(() => {
    clearOperation();
    if (authUser) {
      setPage(demo && authUser.id === DEMO_MANAGER ? 'overview' : 'routes');
      setLoading(true);
      void refresh();
    } else {
      setLoadError('');
      setLoading(false);
    }
  }, [authUser, refresh, demo, clearOperation]);
  const selected = routes.find((r) => r.id === routeId);
  const driverEntries = useMemo(
    () => profile?.role === 'driver' ? driverRoutes(routes, deliveries, profile.id) : [],
    [routes, deliveries, profile],
  );
  const openedDriverRoute = driverEntries.find((entry) => entry.route.id === routeId);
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
          (!date || r.planned_date === date) &&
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
    [routes, search, date, filter, drivers, deliveries],
  );
  const visibleDeliveries = deliveries.filter(
    (d) =>
      visibleRoutes.some((r) => r.id === d.route_id) &&
      (reportStatus === 'all' || d.status === reportStatus),
  );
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
      const { default: Excel } = await import('exceljs');
      const book = new Excel.Workbook();
      book.creator = 'Rota Livre';
      const sheet = book.addWorksheet('Entregas');
      sheet.columns = [
        { header: 'Rota', key: 'route', width: 25 },
        { header: 'Data da rota', key: 'date', width: 16 },
        { header: 'Motorista', key: 'driver', width: 25 },
        { header: 'Ordem', key: 'position', width: 10 },
        { header: 'Referência da entrega', key: 'delivery_reference', width: 24 },
        { header: 'Pedido', key: 'order_number', width: 18 },
        { header: 'Nota fiscal', key: 'invoice_number', width: 18 },
        { header: 'Valor da NF', key: 'invoice_amount', width: 18, style: { numFmt: '"R$" #,##0.00' } },
        { header: 'Valor do pedido', key: 'order_amount', width: 18, style: { numFmt: '"R$" #,##0.00' } },
        { header: 'Série', key: 'invoice_series', width: 10 },
        { header: 'Chave NF-e', key: 'nfe_key', width: 46 },
        { header: 'Cliente', key: 'customer', width: 30 },
        { header: 'Endereço', key: 'address', width: 50 },
        { header: 'Bairro', key: 'district', width: 25 },
        { header: 'CEP', key: 'postal_code', width: 12 },
        { header: 'Cidade', key: 'city', width: 25 },
        { header: 'UF', key: 'state', width: 8 },
        { header: 'Volumes', key: 'volumes', width: 12 },
        { header: 'Peso', key: 'weight', width: 12 },
        { header: 'Status', key: 'status', width: 20 },
        { header: 'Observações', key: 'notes', width: 50 },
        { header: 'Previsão', key: 'scheduled_date', width: 16 },
        { header: 'Atualizado (Brasília)', key: 'updated_at', width: 25 },
      ];
      visibleDeliveries.forEach((d) => {
        const r = routes.find((r) => r.id === d.route_id)!;
        sheet.addRow(spreadsheetValues({
          ...d,
          route: r.name,
          date: r.planned_date,
          driver: drivers.find((p) => p.id === r.driver_id)?.name ?? '',
          status: statusLabel[d.status],
          updated_at: new Date(d.updated_at).toLocaleString('pt-BR', {
            timeZone: 'America/Sao_Paulo',
          }),
        }));
      });
      sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF532032' },
      };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: sheet.columnCount },
      };
      const buffer = await book.xlsx.writeBuffer();
      const url = URL.createObjectURL(
        new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = demo
        ? 'rota-livre-DEMONSTRACAO.xlsx'
        : 'rota-livre-relatorio.xlsx';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const names: Record<Page, string> = {
    overview: 'Visão geral',
    routes: manager ? 'Rotas de entrega' : 'Minhas rotas',
    import: 'Importar entregas',
    drivers: 'Motoristas',
    vehicles: 'Veículos',
    settings: 'Minha conta',
  };
  const title =
    page === 'overview'
      ? 'Toda a operação. Um só lugar.'
      : page === 'routes'
        ? manager
          ? 'Cada rota, uma nova possibilidade.'
          : 'Seu caminho.'
        : names[page];
  function changePage(p: Page) {
    if (!discardAllowed()) return;
    setPage(p);
    setMenu(false);
    setSearch('');
    setFilter('all');
    setDate('');
    if (!manager && p === 'routes') setRouteId(null);
  }
  function openDriverRoute(id: string, map?: boolean, deliveryId?: string) {
    setDriverOpening({ map, deliveryId });
    setRouteId(id);
  }
  function closeDriverRoute(showList = false) {
    if (!discardAllowed()) return;
    if (showList) {
      setDriverView('list');
      setSearch('');
      setDate('');
      setFilter('all');
    }
    setRouteId(null);
  }
  const reviewingDriverRoute = page === 'routes' && !manager && !!openedDriverRoute;
  const driverQuery = search.trim().toLocaleLowerCase('pt-BR');
  const filteredDriverRoutes = driverEntries.filter(({ route, label, deliveries }) => {
    return (!date || route.planned_date === date) &&
      (filter === 'all' || route.state === filter) &&
      (!driverQuery || `${label} ${route.name} ${route.region}`.toLocaleLowerCase('pt-BR').includes(driverQuery) ||
        deliveries.some((delivery) => `${delivery.customer} ${delivery.order_number} ${delivery.invoice_number} ${delivery.district ?? ''}`.toLocaleLowerCase('pt-BR').includes(driverQuery)));
  });
  return (
    <div className={'app-shell ' + (demo ? 'demo-shell' : '')}>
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
              href="/demo/funcionalidades"
              target="_blank"
              rel="noreferrer"
            >
              Demo × banco real
            </a>
            <a className="demo-exit" href="/">
              Acesso real
            </a>
          </div>
        </div>
      )}
      <aside className={'sidebar ' + (menu ? 'is-open' : '')}>
        <Logo light />
        <span className="sidebar-caption">ESPAÇO DE TRABALHO</span>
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
                  <span className="nav-count">{routes.length}</span>
                )}
              </button>
            ))}
        </nav>
        <div className="sidebar-note">
          <span className="sidebar-note-icon">
            <Navigation size={21} />
          </span>
          <h3>
            A próxima parada
            <br />é você quem escolhe.
          </h3>
          <p>
            Liberdade para planejar.
            <br />
            Controle para entregar.
          </p>
        </div>
        <div className="sidebar-bottom">
          <button
            className={'nav-item ' + (page === 'settings' ? 'active' : '')}
            onClick={() => changePage('settings')}
          >
            <Settings size={19} />
            Minha conta
          </button>
          <div className="sidebar-version">
            <i className="dot lime" /> OPERAÇÃO INDEPENDENTE <span>v1.0</span>
          </div>
        </div>
      </aside>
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
              aria-label="Abrir menu"
              onClick={() => setMenu(!menu)}
            >
              <Menu size={22} />
            </button>
            <span>Operação</span>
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
        <main className="main-content">
          {!online && (
            <div className="notice warning" role="alert">
              <WifiOff size={18} />
              Sem conexão. Os dados visíveis são da última leitura; novas
              alterações precisam de conexão para serem salvas.
            </div>
          )}
          {!reviewingDriverRoute && <div className="page-heading">
            <div>
              {manager && <span className="eyebrow">CONTROLE COM CLAREZA</span>}
              <h1>{title}</h1>
              <p>
                {page === 'routes'
                  ? `Olá, ${profile.name.split(' ')[0]}. ${manager ? 'Organize as entregas e acompanhe sua equipe.' : 'Confira suas rotas e organize suas entregas.'}`
                  : page === 'overview'
                    ? 'Acompanhe o que importa e mantenha as entregas em movimento.'
                    : 'Tudo o que sua operação precisa, organizado e acessível.'}
              </p>
            </div>
            <div className="heading-actions">
              <button
                className="icon-btn refresh-btn"
                aria-label="Atualizar dados"
                title="Atualizar dados"
                disabled={busy}
                onClick={() => {
                  if (discardAllowed()) void refresh();
                }}
              >
                <RefreshCw size={18} />
              </button>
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
          {['overview', 'routes'].includes(page) && !reviewingDriverRoute && (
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
              <div className="dashboard-stats">
                {[
                  {
                    label: 'Rotas planejadas',
                    value: visibleRoutes.filter((r) => r.state === 'planned')
                      .length,
                    icon: RouteIcon,
                    color: 'navy-bg',
                  },
                  {
                    label: 'Rotas em andamento',
                    value: visibleRoutes.filter(
                      (r) => r.state === 'in_progress',
                    ).length,
                    icon: Truck,
                    color: 'teal-bg',
                  },
                  {
                    label: 'Entregas concluídas',
                    value: visibleDeliveries.filter(
                      (d) => d.status === 'delivered',
                    ).length,
                    icon: CheckCircle2,
                    color: 'teal-bg',
                  },
                  {
                    label: 'Entregas pendentes',
                    value: visibleDeliveries.filter((d) =>
                      ['pending', 'in_progress'].includes(d.status),
                    ).length,
                    icon: Package,
                    color: 'amber-bg',
                  },
                  {
                    label: 'Com ocorrências',
                    value: visibleDeliveries.filter((d) =>
                      ['failed', 'rescheduled'].includes(d.status),
                    ).length,
                    icon: AlertTriangle,
                    color: 'rose-bg',
                  },
                ].map((stat) => (
                  <div className="panel dashboard-stat" key={stat.label}>
                    <span className={'stat-icon ' + stat.color}>
                      <stat.icon size={20} />
                    </span>
                    <small>{stat.label}</small>
                    <strong>{stat.value}</strong>
                  </div>
                ))}
              </div>
              <div className="dashboard-grid">
                <div className="panel routes-overview">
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
                          onClick={() => {
                            setRouteId(r.id);
                            changePage('routes');
                          }}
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
                      if (d) {
                        setRouteId(d.route_id);
                        changePage('routes');
                      }
                    }}
                  />
                </div>
              </div>
              <div className="panel reports">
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
            openedDriverRoute ? (
              <section className="driver-route-review" aria-label={`Conferência da ${openedDriverRoute.label}`}>
                <button type="button" className="btn secondary driver-route-back" onClick={() => closeDriverRoute()}>
                  <ArrowLeft size={17} aria-hidden="true" /> Voltar às rotas
                </button>
                <RoutePanel
                  key={openedDriverRoute.route.id}
                  route={openedDriverRoute.route}
                  items={openedDriverRoute.deliveries}
                  displayLabel={openedDriverRoute.label}
                  initialMap={driverOpening.map ?? false}
                  initialDeliveryId={driverOpening.deliveryId}
                  startBlocked={driverEntries.some(({ route }) => route.id !== routeId && route.state === 'in_progress')}
                  onShowAllRoutes={() => closeDriverRoute(true)}
                  profile={profile}
                  drivers={drivers}
                  vehicles={vehicles}
                  onRefresh={refresh}
                  notify={notify}
                  onDirtyChange={setDirty}
                />
              </section>
            ) : (
              <DriverRoutes
                entries={filteredDriverRoutes}
                view={driverView}
                onView={setDriverView}
                onOpen={openDriverRoute}
                filtered={!!(search || date || filter !== 'all')}
                activeGroup={driverGroup}
                onGroup={setDriverGroup}
              />
            )
          )}
          {page === 'routes' && manager && (
            <>
              {visibleRoutes.length > 0 ? (
                <>
                  <div className="section-label">
                    <h2>Rotas da operação</h2>
                    <span>{visibleRoutes.length} disponível(is)</span>
                  </div>
                  <div className="route-picker">
                    {visibleRoutes.map((r) => {
                      const count = deliveries.filter(
                        (d) => d.route_id === r.id,
                      ).length;
                      return (
                        <button
                          key={r.id}
                          className={
                            'route-option ' +
                            (r.id === routeId ? 'selected' : '')
                          }
                          onClick={() => chooseRoute(r.id)}
                        >
                          <span className="route-option-head">
                            <span className="route-icon">
                              <RouteIcon size={20} />
                            </span>
                            <span className={'badge ' + r.state}>
                              {r.released
                                ? routeLabel[r.state]
                                : 'Não liberada'}
                            </span>
                            {r.id === routeId && <CheckCircle2 size={18} />}
                          </span>
                          <strong>{r.name}</strong>
                          <small>
                            <MapPin size={13} />
                            {r.region || 'Região não informada'}
                          </small>
                          <div>
                            <span>{count} entregas</span>
                            <span>
                              {drivers.find((d) => d.id === r.driver_id)?.name}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {selected &&
                    visibleRoutes.some((r) => r.id === selected.id) && (
                      <RoutePanel
                        key={`${selected.id}-${discardRevision}`}
                        route={selected}
                        items={routeDeliveries}
                        profile={profile}
                        drivers={drivers}
                        vehicles={vehicles}
                        planning={{ routes, deliveries }}
                        onRefresh={refresh}
                        notify={notify}
                        onDirtyChange={setDirty}
                      />
                    )}
                </>
              ) : (
                <Empty
                  title={
                    routes.length
                      ? 'Nenhuma rota para estes filtros'
                      : 'Vamos criar sua primeira rota?'
                  }
                  text={
                    routes.length
                      ? 'Ajuste a busca ou os filtros para visualizar outras rotas.'
                      : 'Cadastre um motorista, crie a rota e importe as entregas. O motorista escolhe a sequência.'
                  }
                  action={
                    !routes.length ? (
                      <button
                        className="btn primary"
                        onClick={() => openModal('route')}
                      >
                        <Plus size={18} />
                        Nova rota
                      </button>
                    ) : undefined
                  }
                />
              )}
            </>
          )}
          {page === 'import' && manager && (
            <ImportPanel routes={routes} drivers={drivers} onDone={refresh} />
          )}
          {page === 'drivers' && manager && (
            <div className="panel">
              <div className="panel-heading">
                <div>
                  <h2>Gente que faz a operação acontecer</h2>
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
                    O GPS só abre após sua confirmação. Sugestão automática
                    depende de integração futura com um serviço de roteamento
                    aprovado.
                  </p>
                </div>
              </div>
            </div>
          )}
          <footer className="content-footer">
            <span>
              Rota Livre <span>•</span> Cada parada importa.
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
                  ? 'Rotas'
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
              <button
                type="button"
                className="btn secondary"
                onClick={() => setModal(null)}
                disabled={busy}
              >
                Cancelar
              </button>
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
