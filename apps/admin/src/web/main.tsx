import '@brigarr/ui/src/theme.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { HeldCountProvider, ImportCountProvider, ProblemsCountProvider, RunningProvider } from './running';
import { ViewModeProvider } from './view-mode';
import { applyTheme } from '@brigarr/ui/src/themes';
import { getLook } from './api';

// Phase 8c: wear the saved theme (Brigarr Night until it answers, or when signed out).
getLook().then((l) => applyTheme(l.defaultTheme), () => applyTheme(null));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewModeProvider>
      <RunningProvider>
        <HeldCountProvider>
          <ImportCountProvider>
            <ProblemsCountProvider>
              <App />
            </ProblemsCountProvider>
          </ImportCountProvider>
        </HeldCountProvider>
      </RunningProvider>
    </ViewModeProvider>
  </StrictMode>,
);
