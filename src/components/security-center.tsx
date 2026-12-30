'use client';
import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, Lock } from 'lucide-react';
import { db, rpc } from '@/lib/supabase';
import { securityHealthSchema, type SecurityHealth } from '@/lib/security-health';
import { Busy, Field, Logo } from './ui';

type Factor = { id:string; friendly_name?:string; status:string };
type Enrollment = { id:string; qr:string; secret:string };
type Summary = { managers:number; managers_mfa:number; drivers:number; inactive:number; audit_events:number; required:boolean };
type AuditEvent = { id:string; happened_at:string; action:'create'|'edit'; actor_name:string; target_name:string; changed_fields:string[] };
type AuditPage = { items:AuditEvent[]; next_before:string|null };
const auditLabels:Record<string,string>={name:'Nome',email:'E-mail',password:'Senha redefinida',role:'Perfil',active:'Acesso'};

function CodeField({value,onChange}:{value:string;onChange:(v:string)=>void}) {
  return <Field label="Código de seis dígitos"><input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} value={value} onChange={e=>onChange(e.target.value.replace(/\D/g,'').slice(0,6))}/></Field>;
}

export function MfaChallenge({onVerified,onLogout}:{onVerified:()=>void;onLogout:()=>void}) {
  const [factors,setFactors]=useState<Factor[]|null>(null);
  const [factor,setFactor]=useState('');
  const [code,setCode]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const pending=useRef(false);
  useEffect(()=>{
    let active=true;
    void db().auth.mfa.listFactors().then(({data,error})=>{
      if(!active)return;
      if(error||!data){setError('Não foi possível consultar seus autenticadores. Tente novamente.');return;}
      const verified=data.totp.filter(f=>f.status==='verified');
      setFactors(verified);setFactor(verified[0]?.id??'');
      if(!verified.length)setError('Nenhum autenticador TOTP disponível. Solicite recuperação ao responsável.');
    }).catch(()=>{if(active)setError('Serviço de autenticação indisponível.');});
    return ()=>{active=false;};
  },[retry]);
  async function verify(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();if(pending.current||!factor||!/^\d{6}$/.test(code))return;
    pending.current=true;setBusy(true);setError('');
    try{
      const result=await db().auth.mfa.challengeAndVerify({factorId:factor,code});
      if(result.error)throw new Error('Código inválido, expirado ou muitas tentativas. Confira o autenticador e tente novamente.');
      const aal=await db().auth.mfa.getAuthenticatorAssuranceLevel();
      if(aal.error||aal.data?.currentLevel!=='aal2')throw new Error('Não foi possível confirmar a segunda etapa.');
      setCode('');onVerified();
    }catch(e){setCode('');setError((e as Error).message);}finally{pending.current=false;setBusy(false);}
  }
  return <main className="full-loading"><section className="panel security-mfa-panel"><Logo/><ShieldCheck size={36}/><h2>Verificação de segurança</h2><p>Confirme o código do seu aplicativo autenticador para continuar.</p>
    <form onSubmit={verify}>{factors&&factors.length>1&&<Field label="Autenticador"><select value={factor} onChange={e=>setFactor(e.target.value)}>{factors.map((f,i)=><option key={f.id} value={f.id}>{f.friendly_name||'Autenticador '+(i+1)}</option>)}</select></Field>}<CodeField value={code} onChange={setCode}/>
      {error&&<p className="notice error" role="alert">{error}</p>}
      <div className="actions"><button className="btn primary" disabled={busy||!factor||code.length!==6}>{busy?<Busy/>:'Verificar identidade'}</button><button type="button" className="btn secondary" disabled={busy} onClick={()=>{setError('');setRetry(n=>n+1);}}>Consultar novamente</button><button type="button" className="btn secondary" onClick={onLogout} disabled={busy}>Sair</button></div>
    </form><small>Perdeu o autenticador? Procure o responsável pela segurança. Não compartilhe códigos.</small></section></main>;
}

export default function SecurityCenter({onRefresh}:{onRefresh:()=>Promise<void>}) {
  const [summary,setSummary]=useState<Summary|null>(null);
  const [summaryError,setSummaryError]=useState(false);
  const [audit,setAudit]=useState<AuditPage|null>(null);
  const [auditError,setAuditError]=useState(false);
  const [health,setHealth]=useState<SecurityHealth|null>(null);
  const [healthError,setHealthError]=useState(false);
  const [factors,setFactors]=useState<Factor[]|null>(null);
  const [enrollment,setEnrollment]=useState<Enrollment|null>(null);
  const [code,setCode]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const pending=useRef(false);
  const mounted=useRef(false);
  async function load(){
    const result=await db().auth.mfa.listFactors();
    if(result.error||!result.data)throw new Error('Não foi possível consultar os autenticadores.');
    if(mounted.current)setFactors(result.data.all.filter(f=>f.factor_type==='totp'));
    try{const data=await rpc('security_center_summary',{}) as Summary;if(mounted.current){setSummary(data);setSummaryError(false);}}
    catch{if(mounted.current){setSummary(null);setSummaryError(true);}}
    try{const data=await rpc('security_center_events',{p_before:null,p_limit:20}) as AuditPage;
      if(!data||!Array.isArray(data.items))throw new Error('Histórico inválido');
      if(mounted.current){setAudit(data);setAuditError(false);}
    }catch{if(mounted.current){setAudit(null);setAuditError(true);}}
    try{const data=securityHealthSchema.parse(await rpc('security_center_health',{}));if(mounted.current){setHealth(data);setHealthError(false);}}
    catch{if(mounted.current){setHealth(null);setHealthError(true);}}
  }
  useEffect(()=>{
    mounted.current=true;
    const timer=window.setTimeout(()=>{void load().catch(()=>{if(mounted.current)setError('Não foi possível consultar a segurança da conta.');});},0);
    return ()=>{mounted.current=false;window.clearTimeout(timer);};
  },[]);
  async function run(action:()=>Promise<void>){
    if(pending.current)return;
    pending.current=true;setBusy(true);setError('');setMessage('');
    try{await action();}catch(e){setError((e as Error).message);}finally{pending.current=false;setBusy(false);}
  }
  function start(){if(!summary||!audit||auditError||summaryError)return;void run(async()=>{
    const result=await db().auth.mfa.enroll({factorType:'totp',friendlyName:'Rotas '+new Date().toISOString().slice(0,19)});
    if(result.error||!result.data)throw new Error('Não foi possível gerar o autenticador. Verifique sua sessão e os fatores pendentes.');
    // The SDK returns an SVG data URL; never render it as HTML or log the secret.
    const qr=result.data.totp.qr_code;
    if(!qr.startsWith('data:image/svg+xml')){await db().auth.mfa.unenroll({factorId:result.data.id});throw new Error('Formato de QR Code inesperado.');}
    setEnrollment({id:result.data.id,qr,secret:result.data.totp.secret});setCode('');
  });}
  function verify(e:React.FormEvent<HTMLFormElement>){e.preventDefault();if(!enrollment||!/^\d{6}$/.test(code))return;
    void run(async()=>{
      const result=await db().auth.mfa.challengeAndVerify({factorId:enrollment.id,code});
      if(result.error){setCode('');throw new Error('Código inválido, expirado ou muitas tentativas.');}
      setEnrollment(null);setCode('');setMessage('Autenticador verificado. Guarde seu dispositivo com segurança.');
      await load();await onRefresh();
    });
  }
  function discard(id:string){void run(async()=>{
    const listed=await db().auth.mfa.listFactors();
    const target=listed.data?.all.find(f=>f.id===id);
    if(listed.error||!target||target.status!=='unverified')throw new Error('Somente fatores pendentes podem ser descartados aqui.');
    const result=await db().auth.mfa.unenroll({factorId:id});
    if(result.error)throw new Error('Não foi possível descartar o fator pendente.');
    setEnrollment(null);setCode('');await load();
  });}
  return <section className="panel security-center"><h2><ShieldCheck size={22}/> Central de Segurança</h2>
    <p className="muted">Autenticação e indicadores reais disponíveis no banco. Nenhuma senha é exibida.</p>
    {summary?<div className="account-admin-stats"><div><span>Gestores com MFA<strong>{summary.managers_mfa}/{summary.managers}</strong></span></div><div><span>Motoristas ativos<strong>{summary.drivers}</strong></span></div><div><span>Eventos de contas<strong>{summary.audit_events}</strong></span></div></div>:summaryError?<p className="notice warning">Indicadores remotos indisponíveis. Não foi possível consultar o catálogo de segurança.</p>:<Busy/>}
    {summary&&<p className="notice info">{summary.required?'Obrigatoriedade geral configurada.':'Implantação gradual: configure os autenticadores antes de exigir MFA de todos os gestores.'}</p>}
    <h3><Lock size={18}/> Meu autenticador</h3>
    {factors===null?<p className="muted">Situação do autenticador ainda não confirmada.</p>:<p>{factors.filter(f=>f.status==='verified').length} autenticador(es) verificado(s).</p>}
    {error&&<p className="notice error" role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {!summary||!audit||auditError||summaryError?<p className="notice warning">A configuração de MFA permanece bloqueada até que os controles de segurança do banco estejam disponíveis.</p>:null}
    {!enrollment&&<><button type="button" className="btn primary" disabled={busy||factors===null||!summary||!audit||auditError||summaryError} onClick={start}>Configurar autenticador</button>{factors?.filter(f=>f.status==='unverified').map(f=><p key={f.id}>Configuração pendente <button type="button" className="btn secondary small" disabled={busy} onClick={()=>discard(f.id)}>Descartar pendência</button></p>)}</>}
    {enrollment&&<form onSubmit={verify}><p>Abra o aplicativo autenticador (por exemplo, Google Authenticator), escolha adicionar conta e ler QR Code. Não use a pesquisa do Google ou Lens. Se estiver no mesmo celular, use a configuração manual abaixo. Não compartilhe este código nem faça capturas de tela.</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- QR code local gerado pelo Supabase Auth. */}
      <img className="security-qr" src={enrollment.qr} alt="QR Code de configuração do autenticador"/>
      <details><summary>Configuração manual</summary><p>No aplicativo autenticador, escolha inserir chave de configuração e selecione o tipo baseado em tempo (TOTP). Use a chave somente no autenticador.</p><code className="security-secret">{enrollment.secret}</code></details>
      <CodeField value={code} onChange={setCode}/><div className="actions"><button className="btn primary" disabled={busy||code.length!==6}>Confirmar autenticador</button><button type="button" className="btn secondary" disabled={busy} onClick={()=>discard(enrollment.id)}>Cancelar configuração</button></div></form>}
    <p className="muted">A remoção de um fator verificado e a recuperação por perda de dispositivo exigem procedimento autorizado. Não há exclusão direta de fatores verificados nesta tela.</p>
    <h3>Monitoramento de segurança</h3>
    {healthError?<p className="notice warning" role="status">Indicadores de monitoramento indisponíveis. Não foi possível confirmar o estado dos registros.</p>:health===null?<Busy/>:<>
      <p className="muted">Consulta em {new Date(health.observed_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}. Registros agregados das últimas 24 horas e situação das sessões no banco.</p>
      <div className="account-admin-stats"><div><span>Registros de autenticação (24h)<strong>{health.auth_records_24h}</strong></span></div><div><span>Registros de login (24h)<strong>{health.login_records_24h}</strong></span></div><div><span>Verificações MFA registradas (24h)<strong>{health.mfa_verification_records_24h}</strong></span></div><div><span>Recuperações solicitadas (24h)<strong>{health.recovery_records_24h}</strong></span></div><div><span>Alterações de contas (24h)<strong>{health.account_changes_24h}</strong></span></div><div><span>Registros de sessões não expiradas<strong>{health.session_records}</strong></span></div><div><span>Sessões bloqueadas por revogação<strong>{health.cutoff_session_records}</strong></span></div><div><span>Fatores pendentes dos gestores<strong>{health.pending_manager_factors}</strong></span></div></div>
      {health.auth_records_24h===0&&<p className="notice warning">Nenhum registro Auth na fonte consultada. Isso não confirma ausência de tentativas ou ataques; consulte também os logs externos do Supabase.</p>}
      {health.recovery_records_24h>0&&<p className="notice info">Existem solicitações de recuperação registradas. Confira se eram esperadas.</p>}
      {health.pending_manager_factors>0&&<p className="notice info">Há fatores pendentes de configuração. Revise apenas os seus fatores na seção de autenticador.</p>}
    </>}
    <p className="muted">Contagens de registros não equivalem a usuários online, falhas de login ou incidentes confirmados. Não há alertas contínuos nem dados pessoais neste painel.</p>
    <h3>Histórico de alterações de contas</h3>
    {auditError?<p className="notice warning" role="status">Histórico indisponível. Nenhum evento foi presumido.</p>:audit===null?<Busy/>:audit.items.length===0?<p className="muted">Nenhum evento registrado nesta consulta.</p>:<div className="table-wrap"><table><thead><tr><th>Data e hora</th><th>Responsável atual</th><th>Conta afetada</th><th>Operação</th><th>Campos</th></tr></thead><tbody>{audit.items.map(event=><tr key={event.id}><td>{new Date(event.happened_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</td><td>{event.actor_name}</td><td>{event.target_name}</td><td>{event.action==='create'?'Cadastro':'Edição'}</td><td>{event.changed_fields.map(field=>auditLabels[field]??'Outro').join(', ')||'Sem campos alterados'}</td></tr>)}</tbody></table></div>}
    {audit?.next_before&&<button type="button" className="btn secondary" disabled={busy} onClick={()=>void run(async()=>{
      const data=await rpc('security_center_events',{p_before:audit.next_before,p_limit:20}) as AuditPage;
      if(!data||!Array.isArray(data.items))throw new Error('Histórico indisponível.');
      setAudit(data);
    })}>Eventos anteriores</button>}
    <button type="button" className="btn secondary" disabled={busy||!!enrollment} onClick={()=>void run(load)}>Atualizar indicadores e histórico</button>
    <p className="muted">O histórico mostra os nomes atuais dos perfis, nunca senhas, códigos MFA ou valores anteriores de credenciais. Eventos externos, vulnerabilidades e alertas contínuos: consulte também os painéis técnicos dos provedores.</p>
  </section>;
}
