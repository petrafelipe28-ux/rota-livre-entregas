export type Role = 'manager' | 'driver';
export type Status =
  'pending' | 'in_progress' | 'delivered' | 'failed' | 'rescheduled';
export type Profile = { id: string; name: string; role: Role; active: boolean };
export type Vehicle = { id: string; name: string; plate: string };
export type Route = {
  id: string;
  name: string;
  region: string;
  planned_date: string;
  driver_id: string;
  vehicle_id: string | null;
  released: boolean;
  state: 'planned' | 'in_progress' | 'completed';
  version: number;
};
export type Delivery = {
  id: string;
  route_id: string;
  position: number;
  customer: string;
  address: string;
  district?: string | null;
  postal_code: string;
  city: string;
  state: string;
  order_number: string;
  invoice_number: string;
  invoice_series: string;
  invoice_amount?: number | null;
  order_amount?: number | null;
  nfe_key: string;
  delivery_reference?: string;
  volumes: number | null;
  weight: number | null;
  phone: string;
  lat: number | null;
  lng: number | null;
  address_verified: boolean;
  address_note: string;
  status: Status;
  notes: string;
  scheduled_date: string | null;
  updated_at: string;
};
export type Event = {
  id: string;
  route_id: string;
  delivery_id: string | null;
  actor_id: string;
  kind: string;
  data: Record<string, unknown>;
  created_at: string;
};
export const statusLabel: Record<Status, string> = {
  pending: 'Pendente',
  in_progress: 'Em andamento',
  delivered: 'Entregue',
  failed: 'Não entregue',
  rescheduled: 'Reagendada',
};
export const routeLabel = {
  planned: 'Planejada',
  in_progress: 'Em andamento',
  completed: 'Finalizada',
};
export const eventLabel: Record<string, string> = {
  route_created: 'Rota criada',
  route_configured: 'Atribuição/liberação alterada',
  deliveries_imported: 'Entregas importadas',
  sequence_changed: 'Sequência reorganizada',
  route_started: 'Rota iniciada',
  status_changed: 'Status atualizado',
  address_verified: 'Endereço conferido',
  delivery_moved_out: 'Entrega transferida para outra rota',
  delivery_moved_in: 'Entrega recebida de outra rota',
  driver_calendar_saved: 'Agenda de trabalho atualizada',
  next_workday_moved_out: 'Entrega enviada ao próximo dia de trabalho',
  next_workday_moved_in: 'Entrega recebida no próximo dia de trabalho',
};
