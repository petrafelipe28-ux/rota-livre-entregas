'use client';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import { configured, db, publicKey } from '@/lib/supabase';
import { Busy, Field } from './ui';
import { CheckCircle2, Eye, EyeOff, KeyRound, LockKeyhole, MailCheck } from 'lucide-react';

// The recovery session stays in memory and cannot replace a signed-in user's session.
let recoveryAttempt: Promise<SupabaseClient | null> | undefined;
function openRecoveryLink() {
  if (recoveryAttempt) return recoveryAttempt;
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
  window.history.replaceState(null, '', window.location.pathname);
  recoveryAttempt = (async () => {
    const accessToken = fragment.get('access_token');
    const refreshToken = fragment.get('refresh_token');
    if (!configured() || query.has('error') || fragment.has('error') ||
        fragment.get('type') !== 'recovery' || !accessToken || !refreshToken) return null;
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, publicKey()!, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { error } = await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    if (error) return null;
    const { data, error: userError } = await client.auth.getUser();
    return !userError && data.user ? client : null;
  })().catch(() => null);
  return recoveryAttempt;
}

export function RecoveryForm({ reset }: { reset: boolean }) {
  const [state, setState] = useState<'checking' | 'ready' | 'invalid' | 'done'>(reset ? 'checking' : 'ready');
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    // Do not submit the server-rendered form until React has attached its handler.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHydrated(true);
    if (reset) return;
    const saved = sessionStorage.getItem('rotas-recovery-email');
    sessionStorage.removeItem('rotas-recovery-email');
    // The value is read only after hydration, because sessionStorage is browser-only.
    if (saved) setEmail(saved);
  }, [reset]);

  useEffect(() => {
    if (!deadline) return;
    const tick = () => setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);

  useEffect(() => {
    if (!reset) return;
    let active = true;
    void openRecoveryLink().then((result) => {
      if (!active) return;
      setClient(result);
      setState(result ? 'ready' : 'invalid');
    });
    return () => { active = false; };
  }, [reset]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (!reset && state === 'done' && remaining > 0)) return;
    const form = new FormData(event.currentTarget);
    setError('');
    if (reset) {
      const password = String(form.get('password') ?? '');
      if (password.length < 12) { setError('Use uma senha com pelo menos 12 caracteres.'); return; }
      if (password !== String(form.get('confirmation') ?? '')) { setError('As senhas não coincidem. Confira e tente novamente.'); return; }
      if (!client) { setState('invalid'); return; }
      setBusy(true);
      try {
        const { error: updateError } = await client.auth.updateUser({ password });
        if (updateError) throw updateError;
        await client.auth.signOut({ scope: 'local' }).catch(() => undefined);
        setClient(null);
        recoveryAttempt = undefined;
        setState('done');
      } catch {
        setError('Não foi possível alterar a senha. Verifique a política de senhas ou solicite um novo link.');
      } finally { setBusy(false); }
      return;
    }
    setBusy(true);
    try {
      if (!configured()) throw new Error();
      const address = (state === 'done' ? email : String(form.get('email') ?? '')).trim();
      setEmail(address);
      const { error: sendError } = await db().auth.resetPasswordForEmail(address, {
        redirectTo: 'https://petra-cd-rotas.vercel.app/redefinir-senha',
      });
      if (sendError) throw sendError;
      setDeadline(Date.now() + 60000);
      setRemaining(60);
      setState('done');
    } catch {
      setError('Não foi possível solicitar a recuperação agora. Aguarde um instante e tente novamente.');
    } finally { setBusy(false); }
  }

  const score = Number(password.length >= 12) + Number(/[a-z]/.test(password) && /[A-Z]/.test(password)) + Number(/\d/.test(password)) + Number(/[^a-zA-Z0-9]/.test(password));
  return <>
    <div className="recovery-icon" aria-hidden="true">{state === 'done' ? (reset ? <CheckCircle2 /> : <MailCheck />) : reset ? <LockKeyhole /> : <KeyRound />}</div>
    <h2>{state === 'done' ? (reset ? 'Senha alterada com sucesso' : 'Confira sua caixa de entrada') : reset ? 'Crie sua nova senha' : 'Recupere seu acesso'}</h2>
    {state === 'checking' && <p role="status">Verificando o link de recuperação...</p>}
    {state === 'invalid' && <p className="notice error" role="alert">Este link é inválido, já foi usado ou expirou. Solicite outro link na tela de acesso.</p>}
    {state === 'done' && <><p className="notice info" role="status">{reset ? 'Seu acesso foi atualizado. Entre utilizando sua nova senha.' : 'Se o e-mail informado estiver cadastrado, você receberá um link para redefinir sua senha. Confira também spam e lixo eletrônico.'}</p>
      {!reset && <form method="post" onSubmit={submit}><button className="btn secondary large" disabled={busy || remaining > 0} type="submit">{busy ? <Busy /> : remaining > 0 ? `Reenviar link em ${remaining}s` : 'Reenviar link'}</button>{error && <p className="notice error" role="alert">{error}</p>}</form>}</>}
    {state === 'ready' && <>
      <p className="muted">{reset ? 'Escolha uma senha com pelo menos 12 caracteres.' : 'Informe seu e-mail cadastrado para receber as instruções de recuperação.'}</p>
      <form method="post" onSubmit={submit}>
        {reset ? <>
          <Field label="Nova senha"><span className="password-wrap"><input name="password" type={showPassword ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required /><button type="button" className="icon-btn" aria-label={showPassword ? 'Ocultar nova senha' : 'Mostrar nova senha'} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></span></Field>
          <div className="recovery-strength" aria-live="polite">{password && `Força da senha: ${password.length < 12 || score < 2 ? 'fraca' : score < 4 ? 'moderada' : 'forte'}`}</div>
          <Field label="Confirmar nova senha"><span className="password-wrap"><input name="confirmation" type={showConfirmation ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={128} required /><button type="button" className="icon-btn" aria-label={showConfirmation ? 'Ocultar confirmação de senha' : 'Mostrar confirmação de senha'} onClick={() => setShowConfirmation(!showConfirmation)}>{showConfirmation ? <EyeOff size={19} /> : <Eye size={19} />}</button></span></Field>
        </> : <Field label="E-mail"><input name="email" type="email" value={email} onChange={event => setEmail(event.target.value)} disabled={!hydrated} autoComplete="email" maxLength={254} required /></Field>}
        {error && <p className="notice error" role="alert">{error}</p>}
        <button className="btn primary large" disabled={!hydrated || busy} type="submit">{busy ? <Busy /> : reset ? 'Redefinir senha' : 'Enviar link de recuperação'}</button>
      </form>
    </>}
    <div className="recovery-back">{/* eslint-disable-next-line @next/next/no-html-link-for-pages -- fresh CSP nonce */}
      <a href="/">{reset && state === 'done' ? 'Entrar no Rotas' : 'Voltar para o login'}</a>
    </div>
  </>;
}
