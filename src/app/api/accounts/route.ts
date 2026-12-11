import { createClient, type AdminUserAttributes } from '@supabase/supabase-js';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 15;
const maxBodyBytes = 4096;
const authOptions = {persistSession:false,autoRefreshToken:false,detectSessionInUrl:false};
const nameSchema=z.string().trim().min(2).max(150);
const emailSchema=z.email().max(254).transform(email=>email.toLowerCase());
const passwordSchema=z.string().min(12).max(128);
const createSchema=z.strictObject({name:nameSchema,email:emailSchema,password:passwordSchema,role:z.enum(['driver','manager'])});
const editSchema=z.strictObject({id:z.uuid(),name:nameSchema.optional(),email:emailSchema.optional(),password:passwordSchema.optional()}).refine(v=>v.name!==undefined || v.email!==undefined || v.password!==undefined);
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


async function handle(request:Request,action:'read'|'create'|'edit') {
  try {
    const authorization=request.headers.get('authorization')??'';
    if(authorization.length>8192 || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization))
      return failure(401,'Sessão inválida ou expirada. Entre novamente.');
    const url=process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key=process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if(!url || !key) return failure(503,'Administração de contas indisponível.');
    const client=createClient(url,key,{global:{headers:{Authorization:authorization}},auth:authOptions});
    const {data:{user},error:authError}=await client.auth.getUser(authorization.slice(7));
    if(authError || !user) return failure(401,'Sessão inválida ou expirada. Entre novamente.');
    const allowed=await client.rpc('account_admin_allowed');
    if(allowed.error) throw allowed.error;
    if(allowed.data!==true) return failure(403,'Acesso exclusivo do gestor ativo. Entre novamente com sua senha.');
    const secret=process.env.SUPABASE_SERVICE_ROLE_KEY;
    if(!secret) return failure(503,'Administração de contas indisponível.');
    const admin=createClient(url,secret,{auth:authOptions});

    if(action==='create') {
      const parsed=createSchema.safeParse(await readJson(request));
      if(!parsed.success) return failure(400,'Confira nome, e-mail, perfil e senha de pelo menos 12 caracteres.');
      const quota=await client.rpc('reserve_driver_admin_action');
      if(quota.error) throw quota.error;
      if(!quota.data) return failure(429,'Aguarde um minuto e tente novamente.');
      const {name,email,password,role}=parsed.data;
      const created=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{name},
        app_metadata:{rotas_admin_action:{actor:user.id,nonce:crypto.randomUUID(),action:'create',role,name}}});
      if(created.error) return authFailure(created.error.status);
      if(!created.data.user) throw new Error('Resposta inválida');
      return json({id:created.data.user.id},201);
    }

    const parsed=action==='read'
      ? z.strictObject({id:z.uuid()}).safeParse({id:new URL(request.url).searchParams.get('id')})
      : editSchema.safeParse(await readJson(request));
    if(!parsed.success) return failure(400,'Confira os dados da conta e a senha de pelo menos 12 caracteres.');
    const id=parsed.data.id;
    // Restrito a perfis operacionais visíveis ao gestor, não a qualquer usuário Auth.
    const target=await client.from('profiles').select('id,name,role,active').eq('id',id).maybeSingle();
    if(target.error) throw target.error;
    if(!target.data || !['driver','manager'].includes(target.data.role)) return failure(404,'Conta não encontrada.');
    if(action==='read') {
      const account=await admin.auth.admin.getUserById(id);
      if(account.error) return authFailure(account.error.status);
      return json({id,name:target.data.name,role:target.data.role,email:account.data.user?.email??''},200);
    }
    const edit=editSchema.parse(parsed.data);
    const quota=await client.rpc('reserve_driver_admin_action');
    if(quota.error) throw quota.error;
    if(!quota.data) return failure(429,'Aguarde um minuto e tente novamente.');
    const attrs:AdminUserAttributes={
      app_metadata:{rotas_admin_action:{actor:user.id,nonce:crypto.randomUUID(),action:'edit',...(edit.name!==undefined?{name:edit.name}:{})}},
      ...(edit.name!==undefined?{user_metadata:{name:edit.name}}:{}),
      ...(edit.email!==undefined?{email:edit.email,email_confirm:true}:{}),
      ...(edit.password!==undefined?{password:edit.password}:{}),
    };
    const updated=await admin.auth.admin.updateUserById(id,attrs);
    if(updated.error) return authFailure(updated.error.status);
    return json({ok:true,reauthenticate:id===user.id && (edit.email!==undefined || edit.password!==undefined)},200);
  } catch(error) {
    if(error instanceof Response) return error;
    if((error as {code?:string})?.code==='42501') return failure(403,'Acesso exclusivo do gestor ativo.');
    return failure(503,'Não foi possível concluir a operação. Confira os dados antes de tentar novamente.');
  }
}
function authFailure(status?:number) {
  if(status===429) return failure(429,'Aguarde um minuto e tente novamente.');
  if(status===404) return failure(404,'Conta não encontrada.');
  if(status && status<500) return failure(400,'Não foi possível salvar. Confira se o e-mail já existe e a política de senhas.');
  return failure(503,'Administração de contas indisponível. Confira os dados antes de repetir.');
}
export function GET(request:Request){return handle(request,'read');}
export function POST(request:Request){return handle(request,'create');}
export function PUT(request:Request){return handle(request,'edit');}
