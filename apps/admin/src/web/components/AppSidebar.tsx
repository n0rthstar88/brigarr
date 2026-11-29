import { Sidebar } from '@brigarr/ui';
import type { ComponentProps } from 'react';
import { runningItem, useHeldCount, useImportCount, useProblemsCount, useRunning } from '../running';
import { useViewMode } from '../view-mode';

/** The shared sidebar with the Simple / Advanced switch wired to the app-wide mode. */
export function AppSidebar(props: Omit<ComponentProps<typeof Sidebar>, 'mode' | 'onModeChange' | 'runningId'>) {
  const { mode, setMode } = useViewMode();
  const { running } = useRunning();
  const { count } = useHeldCount();
  const stuck = useImportCount().count;
  const problems = useProblemsCount().count;
  const counts = { ...props.counts, ...(count ? { 'held-copies': count } : {}), ...(stuck ? { import: stuck } : {}), ...(problems ? { problems } : {}) };
  return <Sidebar {...props} counts={counts} mode={mode} onModeChange={setMode} runningId={runningItem(running)} />;
}
