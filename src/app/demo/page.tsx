import Workspace from '@/components/workspace';
import { DemoMapMode } from '@/components/demo-map-mode';
import { selectsGuarulhos } from '@/lib/guarulhos-pilot';

export default async function DemoPage({ searchParams }: PageProps<'/demo'>) {
  const guarulhos = selectsGuarulhos((await searchParams).mapa);
  return <DemoMapMode guarulhos={guarulhos}><Workspace key={guarulhos ? 'guarulhos' : 'ilustrativa'} demo /></DemoMapMode>;
}
