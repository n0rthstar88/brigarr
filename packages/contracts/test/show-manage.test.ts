import { describe, expect, it } from 'vitest';
import { DeleteFilesBody, DeleteShowBody, RenameBody, SeriesHistoryEvent, ShowEdit } from '../src/index';

describe('show manage contracts', () => {
  const edit = { monitored: true, monitorNewItems: 'all', qualityProfileId: 7, seriesType: 'standard', seasonFolder: true, tags: [1, 2] };

  it('ShowEdit takes the edit fields only', () => {
    expect(ShowEdit.parse(edit)).toEqual(edit);
    expect(ShowEdit.safeParse({ ...edit, path: '/elsewhere' }).success).toBe(false);
    expect(ShowEdit.safeParse({ ...edit, seriesType: 'weekly' }).success).toBe(false);
    expect(ShowEdit.safeParse({ ...edit, tags: Array.from({ length: 51 }, (_, i) => i + 1) }).success).toBe(false);
  });

  it('rename and delete bodies need 1..500 file ids; deletes need a confirmation', () => {
    expect(RenameBody.parse({ fileIds: [1] })).toEqual({ fileIds: [1] });
    expect(RenameBody.safeParse({ fileIds: [] }).success).toBe(false);
    expect(DeleteFilesBody.parse({ fileIds: [1, 2], confirm: '1.2 GB' })).toEqual({ fileIds: [1, 2], confirm: '1.2 GB' });
    expect(DeleteFilesBody.safeParse({ fileIds: [1] }).success).toBe(false);
    expect(DeleteFilesBody.safeParse({ fileIds: Array.from({ length: 501 }, (_, i) => i + 1), confirm: 'x' }).success).toBe(false);
    expect(DeleteShowBody.parse({ deleteFiles: true, addExclusion: false, confirm: 'As Told By Ginger' })).toMatchObject({ deleteFiles: true });
    expect(DeleteShowBody.safeParse({ deleteFiles: true, addExclusion: false }).success).toBe(false);
  });

  it('a series history event names its episode', () => {
    const e = { at: '2026-12-09T07:00:00Z', kind: 'grabbed', sourceTitle: 'x', quality: null, message: null, episode: 'S01E14' };
    expect(SeriesHistoryEvent.parse(e)).toEqual(e);
  });
});
