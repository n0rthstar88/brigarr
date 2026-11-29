import { Fragment } from 'react';

/** Backup file names, comma-separated so they don't run together. */
export function BackupNames({ backups }: { backups: Array<{ name: string }> }) {
  return <>{backups.map((b, i) => <Fragment key={b.name}>{i > 0 ? ', ' : null}<code>{b.name}</code></Fragment>)}</>;
}
