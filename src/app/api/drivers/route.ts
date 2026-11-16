import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { z } from 'zod';
export const runtime = 'nodejs';
async function manager(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL,
    key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !service)
    throw new Error(
      'Cadastro indisponível: configure a chave de serviço somente no servidor.',
    );
  const authorization = request.headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return null;
  const userClient = createClient(url, key, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  });
  const {
    data: { user },
    error,
  } = await userClient.auth.getUser();
  if (error || !user) return null;
  const { data: profile } = await userClient
    .from('profiles')
    .select('role,active')
    .eq('id', user.id)
    .single();
  if (profile?.role !== 'manager' || !profile.active) return null;
  return createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
const createSchema = z.object({
  name: z.string().trim().min(2).max(150),
  email: z.email().max(254),
  password: z.string().min(12).max(128),
});
export async function POST(request: Request) {
  try {
    const admin = await manager(request);
    if (!admin)
      return NextResponse.json(
        { error: 'Acesso exclusivo do gestor.' },
        { status: 403 },
      );
    if (Number(request.headers.get('content-length') ?? 0) > 4096)
      return NextResponse.json(
        { error: 'Requisição excede o limite.' },
        { status: 413 },
      );
    const parsed = createSchema.safeParse(await request.json());
    if (!parsed.success)
      return NextResponse.json(
        { error: 'Confira nome, e-mail e senha (mínimo de 12 caracteres).' },
        { status: 400 },
      );
    const { data, error } = await admin.auth.admin.createUser({
      email: parsed.data.email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { name: parsed.data.name },
    });
    if (error)
      return NextResponse.json(
        {
          error:
            'Não foi possível cadastrar. Confira se o e-mail já está em uso e a política de senhas.',
        },
        { status: 400 },
      );
    return NextResponse.json({ id: data.user.id }, { status: 201 });
  } catch {
    return NextResponse.json(
      { error: 'Cadastro indisponível. Confira a configuração de servidor.' },
      { status: 503 },
    );
  }
}
export async function PATCH(request: Request) {
  try {
    const admin = await manager(request);
    if (!admin)
      return NextResponse.json(
        { error: 'Acesso exclusivo do gestor.' },
        { status: 403 },
      );
    const parsed = z
      .object({ id: z.uuid(), active: z.boolean() })
      .safeParse(await request.json());
    if (!parsed.success)
      return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
    const { error } = await admin
      .from('profiles')
      .update({ active: parsed.data.active })
      .eq('id', parsed.data.id)
      .eq('role', 'driver');
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: 'Não foi possível alterar o cadastro.' },
      { status: 503 },
    );
  }
}
