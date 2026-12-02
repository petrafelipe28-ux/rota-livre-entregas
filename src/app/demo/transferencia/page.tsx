import { redirect } from 'next/navigation';

// A single unified Guarulhos demo — keep old shared links functional.
export default function LegacyTransferDemoRedirect() {
  redirect('/demo?mapa=guarulhos');
}
