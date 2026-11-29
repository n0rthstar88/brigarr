import { readFileSync } from 'node:fs';
import { createHelperServer } from './server';

/** Brigarr helper: settings from the environment, token from a file (never printed). */
function main(): void {
  const tokenFile = process.env.HELPER_TOKEN_FILE;
  const roots = (process.env.HELPER_ROOTS ?? '').split(',').map((r) => r.trim()).filter(Boolean);
  if (!tokenFile || roots.length === 0) {
    console.error('HELPER_TOKEN_FILE and HELPER_ROOTS are required');
    process.exit(1);
  }
  const token = readFileSync(tokenFile, 'utf8').trim();
  if (token.length < 32) {
    console.error('helper token is too short');
    process.exit(1);
  }
  const server = createHelperServer({
    token,
    roots,
    backupDir: process.env.HELPER_BACKUP_DIR ?? '/backups',
    dryRun: process.env.HELPER_DRY_RUN === '1',
    log: (line) => console.log(line),
  });
  server.listen(Number(process.env.HELPER_PORT ?? 8791), '0.0.0.0');
}

main();
