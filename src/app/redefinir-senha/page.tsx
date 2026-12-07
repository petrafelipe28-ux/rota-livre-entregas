'use client';

import { useEffect, useState } from 'react';
import { db, configured } from '@/lib/supabase';
import { Logo, Field, Busy } from '@/components/ui';
import '@/components/auth-redesign.css';

const recoveryMarker = 'petra-password-recovery-user';

export default function ResetPasswordPage() {
  const [state, setState] = useState<'checking' | 'ready' | 'invalid' | 'done'>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!configured()) return;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const query = new URLSearchParams(window.location.search);
    if (fragment.has('error') || fragment.has('error_code') || query.has('error') || query.has('error_code')) {
      sessionStorage.removeItem(recoveryMarker);
      window.history.replaceState(null, '', window.location.pathname);
      void Promise.resolve().then(() => setState('invalid'));
      return;
    }
    let active = true;
    let recoverySeen = false;
    const auth = db().auth;
    const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'PASSWORD_RECOVERY' && session?.user) {
        recoverySeen = true;
        sessionStorage.setItem(recoveryMarker, session.user.id);
        setState('ready');
      } else if (event === 'SIGNED_OUT') {
        sessionStorage.removeItem(recoveryMarker);
      }
    });
    void auth.getSession().then(({ data, error: sessionError }) => {
      if (!active || recoverySeen) return;
      const user = data.session?.user;
      if (!sessionError && user && sessionStorage.getItem(recoveryMarker) === user.id) setState('ready');
      else setState('invalid');
    }).catch(() => { if (active && !recoverySeen) setState('invalid'); });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  async function updatePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');
    if (password !== String(form.get('confirmation') ?? '')) {
      setError('As senhas não coincidem. Confira e tente novamente.');
      return;
    }
    if (password.length < 12) {
      setError('Use uma senha com pelo menos 12 caracteres.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { error: updateError } = await db().auth.updateUser({ password });
      if (updateError) throw updateError;
      sessionStorage.removeItem(recoveryMarker);
      await db().auth.signOut({ scope: 'local' });
      setState('done');
    } catch {
      setError('Não foi possível alterar a senha. O link pode ter expirado ou a senha não atende à política de segurança. Solicite um novo link e tente novamente.');
    } finally { setBusy(false); }
  }

  const view = configured() ? state : 'invalid';
  return <main className="auth-page">
    <section className="auth-story"><div className="auth-brand"><Logo full /></div></section>
    <section className="auth-form"><div className="login-box">
      <h2>Definir nova senha</h2>
      {view === 'checking' && <p role="status">Verificando o link de recuperação...</p>}
      {view === 'invalid' && <><p className="notice error" role="alert">Este link é inválido, já foi usado ou expirou. Solicite outro link na tela de acesso.</p>
        {/* A full navigation obtains a fresh CSP nonce. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="btn secondary" href="/">Voltar ao acesso</a></>}
      {view === 'done' && <><p className="notice info" role="status">Senha alterada. Entre novamente com sua nova senha.</p>
        {/* A full navigation obtains a fresh CSP nonce. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="btn primary" href="/">Ir para o acesso</a></>}
      {view === 'ready' && <form onSubmit={updatePassword}>
        <p>Escolha uma senha com pelo menos 12 caracteres.</p>
        <Field label="Nova senha"><input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></Field>
        <Field label="Confirmar nova senha"><input name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></Field>
        {error && <p className="notice error" role="alert">{error}</p>}
        <button className="btn primary large" type="submit" disabled={busy}>{busy ? <Busy /> : 'Salvar nova senha'}</button>
      </form>}
    </div></section>
  </main>;
}
