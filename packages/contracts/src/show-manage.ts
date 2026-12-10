import { z } from 'zod';
import { ShowHistoryEvent } from './show';

/** Show page step 2: the rest of Sonarr's series header (rename, delete files, edit, delete show, history). */

const Id = z.number().int().min(1).max(1e9);
const FileIds = z.array(Id).min(1).max(500);

/** What Edit changes. The path is not here: it changes through Brigarr's Moves. */
export const ShowEdit = z.object({
  monitored: z.boolean(),
  monitorNewItems: z.enum(['all', 'none']),
  qualityProfileId: Id,
  seriesType: z.enum(['standard', 'daily', 'anime']),
  seasonFolder: z.boolean(),
  tags: z.array(Id).max(50),
}).strict();
export type ShowEdit = z.infer<typeof ShowEdit>;

export const ShowEditView = z.object({
  edit: ShowEdit,
  qualityProfiles: z.array(z.object({ id: z.number().int(), name: z.string() })),
  tags: z.array(z.object({ id: z.number().int(), label: z.string() })),
});
export type ShowEditView = z.infer<typeof ShowEditView>;

/** One file Sonarr would rename: where it is and the name it would get. */
export const RenameItem = z.object({
  fileId: z.number().int(),
  season: z.number().int(),
  episodes: z.array(z.number().int()),
  existing: z.string(),
  renamed: z.string(),
});
export type RenameItem = z.infer<typeof RenameItem>;

export const RenameBody = z.object({ fileIds: FileIds }).strict();
export type RenameBody = z.infer<typeof RenameBody>;

/** `confirm`: the total size as the page showed it ("1.2 GB"), typed by James. */
export const DeleteFilesBody = z.object({ fileIds: FileIds, confirm: z.string().max(40) }).strict();
export type DeleteFilesBody = z.infer<typeof DeleteFilesBody>;

/** `confirm`: the show's title, typed by James. */
export const DeleteShowBody = z.object({ deleteFiles: z.boolean(), addExclusion: z.boolean(), confirm: z.string().max(300) }).strict();
export type DeleteShowBody = z.infer<typeof DeleteShowBody>;

export const SeriesHistoryEvent = ShowHistoryEvent.extend({ episode: z.string().nullable() });
export type SeriesHistoryEvent = z.infer<typeof SeriesHistoryEvent>;

/** A size people can type back: whole bytes below 1 KB, else one decimal (1000-based, like the apps show). */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** "5 B", "5b" and "5  B" all confirm the same size. */
export const sameSizeText = (a: string, b: string): boolean => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();
