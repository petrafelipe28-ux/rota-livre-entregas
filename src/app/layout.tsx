import type { Metadata } from 'next';
import { connection } from 'next/server';
import './globals.css';
export const metadata: Metadata = {
  title: 'Rota Livre | Grupo Petra',
  description:
    'Planeje seu percurso. Escolha cada parada. Uma operação de entregas nas suas mãos.',
  robots: { index: false, follow: false },
};
export default async function Layout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
