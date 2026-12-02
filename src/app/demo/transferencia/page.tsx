import Workspace from '@/components/workspace';
import { DemoMapMode } from '@/components/demo-map-mode';

// Functional sandbox only. No Supabase connection, real shipments or
// Guarulhos read-only pilot rules are enabled on this dedicated route.
export default function TransferDemoPage() {
  return <DemoMapMode guarulhos={false}><Workspace demo /></DemoMapMode>;
}
