import { describe, expect, it } from 'vitest';
import { ActionId, AlertKind, DiscordStatus } from '../src/alerts';

describe('alert contracts', () => {
  it('knows every alert kind and action', () => {
    expect(AlertKind.options).toEqual(['requests', 'invites', 'updates', 'held', 'held-reminder', 'download-failed', 'problems', 'review', 'drives', 'apps-down', 'batches', 'indexers']);
    expect(ActionId.options).toEqual(['held.approve', 'held.anyway', 'held.reject', 'request.approve', 'request.decline', 'update.one', 'problem.fine']);
  });
  it('parses a status', () => {
    expect(DiscordStatus.parse({ mode: 'bot', connected: true, lastError: null, switches: { held: false } }).switches.held).toBe(false);
    expect(() => DiscordStatus.parse({ mode: 'pigeon', connected: true, lastError: null, switches: {} })).toThrow();
  });
});
