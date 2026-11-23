'use client';

import { createContext } from 'react';

export const GuarulhosMapMode = createContext(false);

export function DemoMapMode({ guarulhos, children }: { guarulhos: boolean; children: React.ReactNode }) {
  return <GuarulhosMapMode.Provider value={guarulhos}>{children}</GuarulhosMapMode.Provider>;
}
