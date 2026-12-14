'use client';
import { useState } from 'react';
import { Plus, Pencil, Search, ShieldCheck, Users, Eye, EyeOff, Lock, CheckCircle2, Circle } from 'lucide-react';
import { db } from '@/lib/supabase';
import type { Profile, Role, Route, Delivery } from '@/lib/types';
import { Busy, Empty, Field, Modal, ModalClose } from './ui';

type Account = { id:string; name:string; email:string; role:Role };
type Props = { people:Profile[]; routes:Route[]; deliveries:Delivery[]; actorId:string; busy:boolean; onRefresh:()=>Promise<void>; onToggle:(driver:Profile)=>Promise<void>; notify:(message:string,error?:boolean)=>void };
async function requestAccount(method:'GET'|'POST'|'PUT',body?:object,id?:string) {
  const {data:{session}}=await db().auth.getSession();
  if(!session) throw new Error('Sessão expirada. Entre novamente.');
  const response=await fetch('/api/accounts'+(id?'?id='+encodeURIComponent(id):''),{
    method,cache:'no-store',headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})
  });
  const data=await response.json().catch(()=>null);
  if(!response.ok || !data) throw new Error(data?.error??'Não foi possível consultar ou salvar a conta.');
  return data;
}

export default function AccountAdministration({people,routes,deliveries,actorId,busy,onRefresh,onToggle,notify}:Props) {
  const [filter,setFilter]=useState<'all'|Role>('all');
  const [search,setSearch]=useState('');
  const [editor,setEditor]=useState<{kind:'create';role:Role}|{kind:'edit';account:Account}|null>(null);
  const [loadingId,setLoadingId]=useState<string|null>(null);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [password,setPassword]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [showPassword,setShowPassword]=useState(false);
  const editingDriver=editor?.kind==='edit' && editor.account.role==='driver';
  const locked=busy||saving||!!loadingId;
  const team=people.filter(p=>p.role==='driver'||p.role==='manager');
  const rows=team.filter(p=>(filter==='all'||p.role===filter)&&p.name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR'))).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
  const startCreate=(role:Role)=>{setError('');setPassword('');setConfirmation('');setShowPassword(false);setEditor({kind:'create',role});};
  async function startEdit(person:Profile) {
    setLoadingId(person.id);setError('');setPassword('');setConfirmation('');setShowPassword(false);
    try { const account:Account=await requestAccount('GET',undefined,person.id);
      if(account.id!==person.id || !['driver','manager'].includes(account.role) || !account.email) throw new Error('Não foi possível carregar o e-mail desta conta.');
      setEditor({kind:'edit',account});
    } catch(e){notify((e as Error).message,true);} finally{setLoadingId(null);}
  }
  async function submit(e:React.FormEvent<HTMLFormElement>) {
    e.preventDefault();if(!editor||saving)return;
    setError('');
    const form=new FormData(e.currentTarget);
    const name=String(form.get('name')??'').trim(),email=String(form.get('email')??'').trim().toLowerCase();
    if(password!==confirmation){setError('As senhas não coincidem.');return;}
    if((editor.kind==='create'||password)&&password.length<12){setError('Use uma senha de pelo menos 12 caracteres.');return;}
    const payload=editor.kind==='create'?{name,email,password,role:editor.role}:{
      id:editor.account.id,
      ...(name!==editor.account.name?{name}:{}),
      ...(email!==editor.account.email.toLowerCase()?{email}:{}),
      ...(password?{password}:{})
    };
    if(editor.kind==='edit'&&Object.keys(payload).length===1){setError('Nenhuma alteração para salvar.');return;}
    if((editor.kind==='create'&&editor.role==='manager')||(editor.kind==='edit'&&editor.account.role==='manager'&&(password||email!==editor.account.email.toLowerCase()))) {
      if(!window.confirm('Esta conta terá acesso administrativo à operação. Confirma a alteração?')) return;
    }
    if(editor.kind==='edit'&&email!==editor.account.email.toLowerCase()&&!window.confirm('Confirma que o novo e-mail pertence ao titular da conta? Ele será usado para login e recuperação de senha.'))return;
    setSaving(true);
    try{
      const result=await requestAccount(editor.kind==='create'?'POST':'PUT',payload);
      setPassword('');setConfirmation('');setShowPassword(false);setEditor(null);
      if(result.reauthenticate){await db().auth.signOut({scope:'local'});return;}
      await onRefresh();
      notify(editor.kind==='create'?'Conta cadastrada com sucesso.':'Conta atualizada com sucesso.');
    }catch(e){setError((e as Error).message);}finally{setSaving(false);}
  }
  return <section className="panel account-admin">
    <header className="account-admin-header"><div><h2>Gerenciamento de contas</h2><p className="muted">Administre os cadastros e as credenciais de acesso da equipe.</p></div><div className="actions"><button className="btn secondary" disabled={locked} onClick={()=>startCreate('driver')}><Plus size={16}/> Cadastrar motorista</button><button className="btn primary" disabled={locked} onClick={()=>startCreate('manager')}><Plus size={16}/> Cadastrar gestor</button></div></header>
    <div className="account-admin-stats"><div><Users size={19}/><span>Motoristas ativos<strong>{team.filter(p=>p.role==='driver'&&p.active).length}</strong></span></div><div><ShieldCheck size={19}/><span>Gestores ativos<strong>{team.filter(p=>p.role==='manager'&&p.active).length}</strong></span></div><div><span>Total de contas<strong>{team.length}</strong></span></div></div>
    <div className="account-admin-filters"><div className="account-role-tabs" role="group" aria-label="Filtrar por perfil">{([['all','Todos'],['driver','Motoristas'],['manager','Gestores']] as const).map(([id,label])=><button key={id} type="button" aria-pressed={filter===id} className={'btn '+(filter===id?'primary':'secondary')} onClick={()=>setFilter(id)}>{label}</button>)}</div><label className="account-search"><Search size={16}/><input type="search" aria-label="Buscar conta pelo nome" placeholder="Buscar pelo nome" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
    {!rows.length?<Empty title="Nenhuma conta encontrada" text="Altere a busca ou cadastre um integrante da equipe."/>:<div className="table-wrap"><table><thead><tr><th>Nome</th><th>Perfil</th><th>Rotas</th><th>Entregas / concluídas</th><th>Acesso</th><th>Ações</th></tr></thead><tbody>{rows.map(person=>{
      const owned=routes.filter(r=>r.driver_id===person.id),stops=deliveries.filter(d=>owned.some(r=>r.id===d.route_id));
      return <tr key={person.id}><td><span className="driver-name"><span className="avatar">{person.name[0]}</span><strong>{person.name}{person.id===actorId?' (você)':''}</strong></span></td><td>{person.role==='manager'?'Gestor':'Motorista'}</td><td>{person.role==='driver'?owned.length:'—'}</td><td>{person.role==='driver'?stops.length+' / '+stops.filter(d=>d.status==='delivered').length:'—'}</td><td><span className={'status-pill '+(person.active?'delivered':'failed')}>{person.active?'Ativo':'Desativado'}</span></td><td><div className="account-row-actions"><button className="btn secondary small" disabled={locked} onClick={()=>void startEdit(person)}><Pencil size={14}/>{loadingId===person.id?'Carregando…':'Editar conta'}</button>{person.role==='driver'&&<button className="text-btn" disabled={locked} onClick={()=>void onToggle(person)}>{person.active?'Desativar acesso':'Reativar acesso'}</button>}</div></td></tr>;
    })}</tbody></table></div>}
    {editor&&<Modal title={editor.kind==='create'?(editor.role==='manager'?'Cadastrar gestor':'Cadastrar motorista'):'Editar conta'} onClose={()=>{if(!saving){setEditor(null);setPassword('');setConfirmation('');setShowPassword(false);}}}>
      <form onSubmit={submit}>
        {error&&<p role="alert" className="notice error">{error}</p>}
        <Field label="Perfil"><input readOnly value={(editor.kind==='create'?editor.role:editor.account.role)==='manager'?'Gestor':'Motorista'}/></Field>
        <Field label="Nome completo"><input name="name" required minLength={2} maxLength={150} defaultValue={editor.kind==='edit'?editor.account.name:''}/></Field>
        <Field label="E-mail de acesso"><input name="email" type="email" required maxLength={254} defaultValue={editor.kind==='edit'?editor.account.email:''}/></Field>
        {editingDriver && <div className="account-password-current">
          <span className="account-password-label">Senha atual</span>
          <div className="account-password-protected"><span aria-hidden="true">••••••••</span><Lock size={16} aria-hidden="true"/></div>
          <small>Protegida pelo sistema. A senha original e seu comprimento não são consultáveis.</small>
        </div>}
        <div className="account-password-fields">
          <Field label={editor.kind==='edit'?'Nova senha (opcional)':'Senha inicial'}><input name="password" type={editingDriver && showPassword?'text':'password'} autoComplete="new-password" required={editor.kind==='create'} minLength={12} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></Field>
          {editingDriver && <button type="button" className="icon-btn account-password-toggle" aria-label={showPassword?'Ocultar nova senha':'Mostrar nova senha'} aria-pressed={showPassword} disabled={saving} onClick={()=>setShowPassword(value=>!value)}>{showPassword?<EyeOff size={18} aria-hidden="true"/>:<Eye size={18} aria-hidden="true"/>}</button>}
        </div>
        <Field label="Confirmar senha"><input name="confirmation" type={editingDriver && showPassword?'text':'password'} autoComplete="new-password" required={editor.kind==='create'||!!password} minLength={12} maxLength={128} value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></Field>
        {editingDriver && (password || confirmation) && <div className="account-password-checks" aria-live="polite">
          <span data-valid={password.length>=12}>{password.length>=12?<CheckCircle2 size={15} aria-hidden="true"/>:<Circle size={15} aria-hidden="true"/>}Mínimo de 12 caracteres {password.length>=12?'— atendido':'— pendente'}</span>
          <span data-valid={!!password && password===confirmation}>{password && password===confirmation?<CheckCircle2 size={15} aria-hidden="true"/>:<Circle size={15} aria-hidden="true"/>}{password && password===confirmation?'As senhas coincidem':'As senhas ainda não coincidem'}</span>
        </div>}
        <p className="muted">{editor.kind==='edit'?'Deixe a nova senha em branco para manter a atual. A senha existente não pode ser consultada.':'Use pelo menos 12 caracteres e entregue a senha por um canal seguro.'} {(editor.kind==='create'?editor.role:editor.account.role)==='manager'?' Gestores têm acesso administrativo à operação.':''}</p>
        <div className="actions"><ModalClose disabled={saving}>Cancelar</ModalClose><button className="btn primary" disabled={saving}>{saving?<Busy/>:'Salvar conta'}</button></div>
      </form>
    </Modal>}
  </section>;
}
