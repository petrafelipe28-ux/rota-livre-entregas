import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 15;

const maxBodyBytes = 4096;
const authOptions = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
};
const createSchema = z.strictObject({
  name: z.string().trim().min(2).max(150),
  email: z.email().max(254),
  password: z.string().min(12).max(128),
});
const activationSchema = z.strictObject({ id: z.uuid(), active: z.boolean() });

function json(data: object, status: number, headers?: Record<string, string>) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
}

function failure(status: number, error: string) {
  return json({ error }, status, status === 429 ? { 'Retry-After': '60' } : undefined);
}

async function readJson(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw failure(415, 'Envie os dados em JSON.');
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBodyBytes))
    throw failure(413, 'Requisição excede o limite.');

  const reader = request.body?.getReader();
  if (!reader) throw failure(400, 'Dados inválidos.');
  const bytes = new Uint8Array(maxBodyBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        throw failure(413, 'Requisição excede o limite.');
      }
      bytes.set(value, size);
      size += value.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
  } catch (error) {
    if (error instanceof Response) throw error;
    throw failure(400, 'Dados inválidos.');
  } finally {
    reader.releaseLock();
  }
}

async function updateDriver(request: Request, action: 'create' | 'activate') {
  try {
    const authorization = request.headers.get('authorization') ?? '';
    if (authorization.length > 8192 || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization))
      return failure(401, 'Sessão inválida ou expirada. Entre novamente.');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return failure(503, 'Cadastro de motoristas indisponível.');

    const client = createClient(url, key, {
      global: { headers: { Authorization: authorization } },
      auth: authOptions,
    });
    const { data: { user }, error: authError } = await client.auth.getUser(authorization.slice(7));
    if (authError || !user) {
      if (authError?.status && authError.status >= 500) throw authError;
      return failure(401, 'Sessão inválida ou expirada. Entre novamente.');
    }
    const { data: allowed, error: roleError } = await client.rpc('account_admin_allowed');
    if (roleError) throw roleError;
    if (!allowed) return failure(403, 'Acesso exclusivo do gestor ativo.');

    const input = await readJson(request);
    if (action === 'activate') {
      const parsed = activationSchema.safeParse(input);
      if (!parsed.success) return failure(400, 'Dados inválidos.');
      const { data, error } = await client.rpc('set_driver_active', {
        p_driver: parsed.data.id,
        p_active: parsed.data.active,
      });
      if (error) throw error;
      if (data === 'rate_limited') return failure(429, 'Aguarde um minuto e tente novamente.');
      if (data === 'not_found') return failure(404, 'Motorista não encontrado.');
      if (data !== 'ok') throw new Error('Resultado inválido na ativação.');
      return json({ ok: true }, 200);
    }

    const parsed = createSchema.safeParse(input);
    if (!parsed.success)
      return failure(400, 'Confira nome, e-mail e senha (mínimo de 12 caracteres).');
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!secret) return failure(503, 'Cadastro de motoristas indisponível.');
    const quota = await client.rpc('reserve_driver_admin_action');
    if (quota.error) throw quota.error;
    if (!quota.data) return failure(429, 'Aguarde um minuto e tente novamente.');

    const admin = createClient(url, secret, { auth: authOptions });
    const { data, error } = await admin.auth.admin.createUser({
      email: parsed.data.email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { name: parsed.data.name },
      app_metadata: { rotas_admin_action: { actor: user.id, nonce: crypto.randomUUID(), action: 'create', role: 'driver', name: parsed.data.name } },
    });
    if (error) {
      if (error.status === 429) return failure(429, 'Aguarde um minuto e tente novamente.');
      if (!error.status || error.status >= 500) throw error;
      return failure(400, 'Não foi possível cadastrar. Confira o e-mail e a política de senhas.');
    }
    return json({ id: data.user.id }, 201);
  } catch (error) {
    if (error instanceof Response) return error;
    if ((error as { code?: string })?.code === '42501')
      return failure(403, 'Acesso exclusivo do gestor ativo.');
    return failure(503, 'Serviço de cadastro indisponível. Tente novamente.');
  }
}

export function POST(request: Request) {
  return updateDriver(request, 'create');
}

export function PATCH(request: Request) {
  return updateDriver(request, 'activate');
}
