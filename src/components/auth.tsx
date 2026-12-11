'use client';
import { pilotPage } from '@/lib/guarulhos-pilot';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import {
  ArrowRight,
  ShieldCheck,
  Truck,
  UsersRound,
  Eye,
  EyeOff,
  CheckCircle2,
  Database,
} from 'lucide-react';
import { db, configured } from '@/lib/supabase';
import { demoStore, DEMO_MANAGER } from '@/lib/demo';
import { Logo, Field, Busy } from './ui';
import './auth-redesign.css';
import { RecoveryForm } from './password-recovery';
const Topography = dynamic(() => import('./react-bits-topography/Topography'), { ssr: false });
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
function subscribeReducedMotion(callback: () => void) {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}
function prefersReducedMotion() { return window.matchMedia(reducedMotionQuery).matches; }
function serverReducedMotion() { return true; }

export default function Auth({ demo = false, reset = false, recovery = false }: { demo?: boolean; reset?: boolean; recovery?: boolean }) {
  const loginPending = useRef(false);
  const [hydrated, setHydrated] = useState(false);
  // The decorative renderer adapts to observed frame cost, not form activity.
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, serverReducedMotion);
  useEffect(() => {
    // Prevent native form submission before React attaches the handler.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHydrated(true);
  }, []);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [show, setShow] = useState(false),
    [email, setEmail] = useState('');
  async function login(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!hydrated || loginPending.current) return;
    loginPending.current = true;
    setBusy(true);
    setError('');
    const form = new FormData(e.currentTarget);
    try {
      const { error } = await db().auth.signInWithPassword({
        email: String(form.get('email')),
        password: String(form.get('password')),
      });
      if (error) {
        if (error.code === 'invalid_credentials') throw new Error('E-mail ou senha inválidos. Confira seus dados e tente novamente.');
        if (error.status === 429) throw new Error('Muitas tentativas. Aguarde um instante e tente novamente.');
        throw new Error('Não foi possível acessar o serviço de autenticação. Tente novamente ou entre em contato com o gestor.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      loginPending.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="auth-page">
      <section className="auth-story">
        {!reducedMotion && <div className="auth-topography" aria-hidden="true">
          <Topography color="#e0b16e" lineCount={20} lineWidth={1.1} speed={0.08} morph={0.05}
            glow={0.19} brightness={1.04} depthOfField={0.09} fog={0.4} mouseInteraction={false} intro={false}
            adaptiveQuality
            preferWorker={process.env.NEXT_PUBLIC_TOPOGRAPHY_WORKER === '1'}
            adaptiveBloom={process.env.NEXT_PUBLIC_TOPOGRAPHY_BLOOM === '1'}
            debugPerformance={process.env.NODE_ENV === 'development' || process.env.NEXT_PUBLIC_TOPOGRAPHY_DIAGNOSTICS === '1'}
            dpr={1} maxFps={60} maxCells={80000} />
        </div>}
        <div className="auth-brand">
          {/* A marca existente é compartilhada com o restante do sistema. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/grupo-petra-acesso.svg" alt="Grupo Petra" />
          <span className="auth-brand-rule" />
          <div className="auth-product"><Truck aria-hidden="true" /><strong>Rotas</strong></div>
          <span className="auth-product-caption">SOFTWARE LOGÍSTICO</span>
        </div>
      </section>
      <section className="auth-form">
        <div className="auth-mobile-logo">
          <Logo full />
        </div>
        <div className="login-box">
          {reset || recovery ? (
            <RecoveryForm reset={reset} />
          ) : demo ? (
            <>
              <span className="eyebrow">DEMONSTRAÇÃO ISOLADA</span>
              <h2>Experimente sua próxima rota.</h2>
              <p className="muted">
                Sem conta e sem Supabase. Use perfis e entregas fictícios para
                testar a interface. Alterações ficam neste navegador.
              </p>
              <div className="demo-entry-actions">
                <button
                  className="btn primary large"
                  onClick={() => demoStore().choose(DEMO_MANAGER)}
                >
                  Entrar como gestora <ArrowRight size={18} />
                </button>
                <button
                  className="btn secondary large"
                  onClick={() => demoStore().choose('demo-driver-ana')}
                >
                  Entrar como motorista
                </button>
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- O acesso real precisa carregar um documento com a CSP da sessão real. */}
                <a href="/">Voltar ao acesso real</a>
              </div>
            </>
          ) : configured() ? (
            <>
              <h2>Bem-vindo ao Rotas</h2>
              <p className="muted">
                Entre para continuar
              </p>
              <form method="post" onSubmit={login}>
                <Field label="E-mail">
                  <input
                    name="email"
                    disabled={!hydrated}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    type="email"
                    autoComplete="username"
                    placeholder="voce@empresa.com.br"
                    required
                    maxLength={254}
                  />
                </Field>
                <Field label="Senha">
                  <span className="password-wrap">
                    <input
                      name="password"
                      disabled={!hydrated}
                      type={show ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="Sua senha"
                      required
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={show ? 'Ocultar senha' : 'Mostrar senha'}
                      onClick={() => setShow(!show)}
                    >
                      {show ? <EyeOff size={19} /> : <Eye size={19} />}
                    </button>
                  </span>
                </Field>
                {error && (
                  <p className="notice error" role="alert">
                    {error}
                  </p>
                )}
                <button
                  className="btn primary large"
                  disabled={!hydrated || busy}
                  type="submit"
                >
                  {busy ? (
                    <Busy />
                  ) : (
                    <>
                      Entrar
                    </>
                  )}
                </button>
              </form>
              <p className="login-help"><a href="/recuperar-senha" onClick={() => { if (email) sessionStorage.setItem('rotas-recovery-email', email); else sessionStorage.removeItem('rotas-recovery-email'); }}>Esqueceu sua senha?</a></p>
              <div className="auth-registration-info"><UsersRound size={26} aria-hidden="true" /><div><strong>Cadastrar motorista ou gestor</strong><p>Solicite seu acesso ao gestor da operação.</p></div></div>
            </>
          ) : (
            <>
              <span className="setup-icon">
                <Database size={27} />
              </span>
              <span className="eyebrow">PRIMEIRA CONFIGURAÇÃO</span>
              <h2>
                A próxima parada:
                <br />
                conectar seu banco.
              </h2>
              <p className="muted">
                Este é um projeto independente. Configure o Supabase para
                começar com autenticação real e dados persistentes.
              </p>
              <ol className="setup-list">
                <li>
                  <CheckCircle2 size={20} />
                  <span>
                    Crie um projeto Supabase exclusivo para esta operação.
                  </span>
                </li>
                <li>
                  <CheckCircle2 size={20} />
                  <span>
                    Aplique as migrations numeradas em{' '}
                    <code>supabase/migrations</code>.
                  </span>
                </li>
                <li>
                  <CheckCircle2 size={20} />
                  <span>
                    Copie <code>.env.example</code> para <code>.env.local</code>{' '}
                    e preencha as variáveis.
                  </span>
                </li>
                <li>
                  <CheckCircle2 size={20} />
                  <span>
                    Cadastre o primeiro gestor pelo painel Auth e atribua seu
                    perfil conforme o README.
                  </span>
                </li>
              </ol>
              <div className="notice info">
                Após configurar, reinicie o servidor. Nenhum dado de
                demonstração ou serviço pago é ativado.
              </div>
            </>
          )}
          {!demo && !reset && !recovery && (
            <div className="demo-entry">
              <a className="btn primary large" href={pilotPage}>
                Experimentar demonstração <ArrowRight size={18} />
              </a>
              <small>Dados fictícios e isolados · não exige Supabase</small>
            </div>
          )}
          <div className="login-security">
            <ShieldCheck size={16} />{' '}
            {demo
              ? 'Perfis fictícios · sem autenticação real'
              : 'Acesso individual e seguro para sua equipe'}
          </div>
        </div>
      </section>
    </div>
  );
}
