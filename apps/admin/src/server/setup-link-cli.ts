import { join } from 'node:path';
import { openDb } from './db';
import { issueSetupCode } from './setup-link';

/** `node dist/server/setup-link.js`: a fresh one-time setup link (the old one stops working). brigarr-install --setup-link runs it. */
const db = openDb(join(process.env.CONFIG_DIR ?? '/config', 'admin.db'));
const code = issueSetupCode(db, Date.now());
process.stdout.write(`/setup?code=${code}\n`);
