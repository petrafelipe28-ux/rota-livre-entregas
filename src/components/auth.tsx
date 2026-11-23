'use client';
import { pilotPage } from '@/lib/guarulhos-pilot';
import { useState } from 'react';
import {
  ArrowRight,
  MapPinned,
  ShieldCheck,
  Route,
  Eye,
  EyeOff,
  CheckCircle2,
  Database,
} from 'lucide-react';
import { db, configured } from '@/lib/supabase';
import { demoStore, DEMO_MANAGER } from '@/lib/demo';
import { Logo, Field, Busy } from './ui';
export default function Auth({ demo = false }: { demo?: boolean }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [show, setShow] = useState(false);
  async function login(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(e.currentTarget);
    try {
      const { error } = await db().auth.signInWithPassword({
        email: String(form.get('email')),
        password: String(form.get('password')),
      });
      if (error)
        throw new Error(
          'E-mail ou senha inválidos. Confira seus dados e tente novamente.',
        );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="auth-page">
      <section className="auth-story">
        <Logo light full />
        <div className="story-content">
          <span className="eyebrow light">
            <span className="dot lime" /> MAIS LIBERDADE EM CADA ENTREGA
          </span>
          <h1>
            Seu caminho.
            <br />
            Suas escolhas.
            <br />
            <em>Suas entregas.</em>
          </h1>
          <p>
            Uma operação conectada, da primeira nota fiscal à última parada. Com
            o motorista no controle do percurso.
          </p>
          <div className="story-route" aria-hidden="true">
            <span className="route-node">1</span>
            <i />
            <span className="route-node current">2</span>
            <i />
            <span className="route-node">3</span>
            <i />
            <span className="route-node">4</span>
          </div>
          <div className="story-features">
            <span>
              <MapPinned size={19} /> Escolha cada parada
            </span>
            <span>
              <Route size={19} /> Reorganize seu percurso
            </span>
            <span>
              <ShieldCheck size={19} /> Dados protegidos
            </span>
          </div>
        </div>
        <small className="auth-footer">
          ROTA LIVRE <span>O próximo destino é você quem escolhe.</span>
        </small>
      </section>
      <section className="auth-form">
        <div className="auth-mobile-logo">
          <Logo full />
        </div>
        <div className="login-box">
          {demo ? (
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
              <span className="eyebrow">BEM-VINDO À SUA OPERAÇÃO</span>
              <h2>
                Vamos colocar
                <br />o dia em movimento.
              </h2>
              <p className="muted">
                Entre com a conta fornecida pelo seu gestor.
              </p>
              <form onSubmit={login}>
                <Field label="E-mail">
                  <input
                    name="email"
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
                  disabled={busy}
                  type="submit"
                >
                  {busy ? (
                    <Busy />
                  ) : (
                    <>
                      Entrar na minha conta <ArrowRight size={19} />
                    </>
                  )}
                </button>
              </form>
              <p className="login-help">
                Precisa de acesso ou esqueceu sua senha?
                <br />
                Entre em contato com o gestor da operação.
              </p>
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
          {!demo && (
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
