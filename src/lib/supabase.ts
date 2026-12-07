import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isDemo, demoClient } from './demo';
let client: SupabaseClient | undefined;
export function publicKey() {
  return process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
}
export function configured() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    publicKey(),
  );
}
export function db() {
  if (isDemo()) return demoClient();
  if (!configured())
    throw new Error('Configure as variáveis do Supabase em .env.local.');
  return (client ??= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    publicKey()!,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    },
  ));
}
export async function allRows<T>(table: string, order?: string): Promise<T[]> {
  const result: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = db().from(table).select('*').range(offset, offset + 999);
    if (order) query = query.order(order, { ascending: true });
    const { data, error } = await query.order('id');
    if (error) throw new Error('Não foi possível carregar os dados da operação.');
    result.push(...(data as T[]));
    if (data.length < 1000) return result;
  }
}
export async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await db().rpc(name, args);
  if (error) {
    if (isDemo() || error.code === 'P0001') throw new Error(error.message);
    if (error.code === '23505')
      throw new Error(
        ['import_deliveries', 'import_delivery_file', 'approve_distribution'].includes(name)
          ? 'Entrega duplicada. Confira a referência, o pedido e a nota fiscal.'
          : 'Registro duplicado ou motorista com outra rota em andamento.',
      );
    if (error.code === '40001') throw new Error('Os dados foram alterados. Atualize antes de continuar.');
    if (error.code === '42501') throw new Error('Seu perfil não tem acesso a esta operação.');
    if (error.code === 'PGRST301' || error.code === 'PGRST303')
      throw new Error('Sessão inválida ou expirada. Entre novamente.');
    if (/^(22|23)/.test(error.code)) throw new Error('Confira os dados informados.');
    throw new Error('Não foi possível concluir a operação. Tente novamente.');
  }
  return data;
}
