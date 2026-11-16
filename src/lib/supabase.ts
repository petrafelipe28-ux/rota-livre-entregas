import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isDemo, demoClient } from './demo';
let client: SupabaseClient | undefined;
export function configured() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}
export function db() {
  if (isDemo()) return demoClient();
  if (!configured())
    throw new Error('Configure as variáveis do Supabase em .env.local.');
  return (client ??= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    },
  ));
}
export async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await db().rpc(name, args);
  if (error)
    throw new Error(
      error.code === '23505'
        ? 'Registro duplicado ou motorista com outra rota em andamento. Confira antes de tentar novamente.'
        : error.message,
    );
  return data;
}
