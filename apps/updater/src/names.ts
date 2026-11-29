/** The updater's only error type: a refusal with a plain message (shown to James). */
export class UpdaterError extends Error {}

/** A service must be exactly one of the listed names and look like a compose service name (never reaches a shell). */
export function checkService(name: string, allowed: string[]): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name) || !allowed.includes(name)) throw new UpdaterError(`not a covered service: ${name.slice(0, 40)}`);
  return name;
}
