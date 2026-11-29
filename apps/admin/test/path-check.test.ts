import { describe, expect, it } from 'vitest';
import { checkPaths } from '../src/server/path-check';

const sees = (paths: string[]) => async (p: string) => paths.includes(p);

describe('drives: every app must see the media at the same path', () => {
  it('an app that does not see a drive gets the exact volume line naming that drive', async () => {
    const r = await checkPaths(['data', 'data2'], [
      { app: 'sonarr', sees: sees(['/data/Media-Server', '/data2/Media-Server']) },
      { app: 'radarr', sees: sees(['/data/Media-Server']) },
      { app: 'admin', sees: sees(['/data/Media-Server', '/data2/Media-Server']) },
    ]);
    expect(r.filter((x) => !x.ok)).toEqual([{ app: 'radarr', drive: 'data2', ok: false, fix: 'Radarr can’t see /data2/Media-Server. Add this under radarr’s volumes: in its compose file, then restart it:\n  - /path/to/your/media2:/data2' }]);
    expect(r).toHaveLength(6);
  });

  it('all match: no fixes', async () => {
    const r = await checkPaths(['data'], [{ app: 'jellyfin', sees: sees(['/data/Media-Server']) }]);
    expect(r).toEqual([{ app: 'jellyfin', drive: 'data', ok: true, fix: null }]);
  });

  it('an app that errors counts as not seeing it (never as a pass)', async () => {
    const r = await checkPaths(['data'], [{ app: 'sonarr', sees: async () => { throw new Error('down'); } }]);
    expect(r[0]).toMatchObject({ ok: false });
    expect(r[0]!.fix).toContain('Sonarr couldn’t be asked');
  });
});
