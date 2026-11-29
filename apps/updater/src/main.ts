import { readFileSync } from 'node:fs';
import { Docker } from './docker';
import { backupDir, dirBytes, exists, freeBytes, restoreDir, rotate } from './backup';
import { composeImages, recreate } from './compose';
import { createJobs } from './jobs';
import { remoteDigest } from './registry';
import { createUpdaterServer } from './server';

/** brigarr-updater: settings from the environment, token from a file (never printed). Dry run unless UPDATER_DRY_RUN=0. */
function need(name: string): string {
  const v = process.env[name];
  if (!v) { console.error(`${name} is required`); process.exit(1); }
  return v;
}

function main(): void {
  const token = readFileSync(need('UPDATER_TOKEN_FILE'), 'utf8').trim();
  if (token.length < 32) { console.error('updater token is too short'); process.exit(1); }
  const services = need('UPDATER_SERVICES').split(',').map((s) => s.trim()).filter(Boolean);
  const allowedFrom = need('ALLOWED_FROM').split(',').map((s) => s.trim()).filter(Boolean);
  const project = process.env.UPDATER_PROJECT ?? 'huff-server';
  const composeFile = need('UPDATER_COMPOSE_FILE');
  const backups = process.env.UPDATER_BACKUP_DIR ?? '/backups';
  const dryRun = process.env.UPDATER_DRY_RUN !== '0';
  const images = () => composeImages(readFileSync(composeFile, 'utf8'));
  const jobs = createJobs({
    docker: new Docker(),
    remote: (repo, tag) => remoteDigest(repo, tag),
    files: { backupDir, restoreDir, rotate, dirBytes, freeBytes, exists },
    recreate: (service) => recreate({ project, file: composeFile, service }),
    composeImage: (service) => images()[service] ?? null,
    services, configRoot: process.env.UPDATER_CONFIG_ROOT ?? '/opt/docker/', backupDir: backups,
    jobsFile: process.env.UPDATER_JOBS_FILE ?? `${backups}/jobs.json`, dryRun,
  });
  const server = createUpdaterServer({
    token, allowedFrom, jobs, version: process.env.APP_VERSION ?? '0',
    tls: { cert: readFileSync(need('UPDATER_TLS_CERT'), 'utf8'), key: readFileSync(need('UPDATER_TLS_KEY'), 'utf8') },
    log: (line) => console.log(line),
  });
  server.listen(Number(process.env.UPDATER_PORT ?? 8794), '0.0.0.0');
  console.log(JSON.stringify({ msg: 'brigarr-updater listening', services, project, dryRun }));
}

main();
