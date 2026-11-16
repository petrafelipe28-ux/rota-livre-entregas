import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'Rota Livre | Gestão de entregas',
  description:
    'Planeje seu percurso. Escolha cada parada. Uma operação de entregas nas suas mãos.',
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
