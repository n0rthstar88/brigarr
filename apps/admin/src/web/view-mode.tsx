import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

export type ViewMode = 'simple' | 'advanced';
export const VIEW_MODE_KEY = 'brigarr.viewMode';

interface ViewModeValue { mode: ViewMode; setMode(m: ViewMode): void }

// No provider (e.g. a page rendered alone in an older test) means today's full detail.
const Ctx = createContext<ViewModeValue>({ mode: 'advanced', setMode: () => {} });

function stored(): ViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'advanced' ? 'advanced' : 'simple';
  } catch {
    return 'simple';
  }
}

export function ViewModeProvider(props: { children: ReactNode; initial?: ViewMode }) {
  const [mode, set] = useState<ViewMode>(() => props.initial ?? stored());
  const setMode = useCallback((m: ViewMode) => {
    set(m);
    try { localStorage.setItem(VIEW_MODE_KEY, m); } catch { /* private window: remembered for this visit only */ }
  }, []);
  return <Ctx.Provider value={{ mode, setMode }}>{props.children}</Ctx.Provider>;
}

export function useViewMode(): ViewModeValue {
  return useContext(Ctx);
}
