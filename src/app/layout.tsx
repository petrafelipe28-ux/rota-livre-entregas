import type { Metadata } from 'next';
import { connection } from 'next/server';
import './globals.css';
export const metadata: Metadata = {
  title: 'Rotas',
  description:
    'PLaneje seu percuso e deixe mais facil visualizar seu trajeto.',
  robots: { index: false, follow: false },
};
export default async function Layout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="pt-BR">
      <body>{children}
      </body>
    </html>
  );
}
