import { redirect } from 'next/navigation';
import Workspace from '@/components/workspace';
import { DemoMapMode } from '@/components/demo-map-mode';
import { pilotPage, selectsGuarulhos } from '@/lib/guarulhos-pilot';

export default async function DemoPage({ searchParams }: PageProps<'/demo'>) {
  if (!selectsGuarulhos((await searchParams).mapa)) redirect(pilotPage);
  return <DemoMapMode guarulhos><Workspace demo /></DemoMapMode>;
}
