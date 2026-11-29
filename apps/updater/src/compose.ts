import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Recreates exactly one service with Portainer's own compose file and project name (never the whole stack). */
export async function recreate(o: { project: string; file: string; service: string }): Promise<void> {
  await run('docker', ['compose', '-p', o.project, '-f', o.file, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', o.service], { maxBuffer: 8 * 1024 * 1024, timeout: 600_000 });
}

/** service → image line, from a compose file (top-level `services:` with two-space indent, as Portainer writes it). */
export function composeImages(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let inServices = false;
  let current: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    if (/^services:\s*$/.test(line)) { inServices = true; continue; }
    if (/^\S/.test(line)) { inServices = false; current = null; continue; }
    if (!inServices) continue;
    const svc = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line);
    if (svc) { current = svc[1]!; continue; }
    const img = /^ {4}image:\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (img && current) out[current] = img[1]!;
  }
  return out;
}
