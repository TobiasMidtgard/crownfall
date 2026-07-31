/**
 * The chronicle store: seeding from storage (junk filtered), newest-first
 * recording, the 40-entry cap, persistence, and id uniqueness at the cap —
 * ids are React keys, so two same-millisecond wins must never collide.
 * Node env: window.localStorage is shimmed BEFORE the module (which reads
 * storage at import time) loads.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChronicleEntry } from './chronicle';

const mem = new Map<string, string>();
const fakeStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
} as Storage;
(globalThis as unknown as { window: { localStorage: Storage } }).window = { localStorage: fakeStorage };

const KEY = 'crownfall.chronicle';
const stored = (): ChronicleEntry[] => JSON.parse(mem.get(KEY) ?? '[]') as ChronicleEntry[];

const seeded: ChronicleEntry = {
  id: 'm_seed', player: 'tobit', foe: 'Clockwork Squire', kingdom: 'First Game',
  outcome: 'victory', score: [31, 24], turns: 18, when: '2026-07-01T12:00:00.000Z',
};
// Junk shapes the loader must drop: null, an id-less object, a foe-less entry.
mem.set(KEY, JSON.stringify([seeded, null, { player: 'x' }, { id: 'm_nofoe', player: 'y' }]));

const { recordMatch } = await import('./chronicle');

const match = (foe: string): Omit<ChronicleEntry, 'id' | 'when'> => ({
  player: 'tobit', foe, kingdom: 'Sharp Coins', outcome: 'defeat', score: [12, 40], turns: 22,
});

describe('chronicle', () => {
  it('seeds from storage, dropping entries without an id or foe', () => {
    recordMatch(match('Wren'));
    const all = stored();
    expect(all.map((e) => e.foe)).toEqual(['Wren', 'Clockwork Squire']);
  });

  it('prepends newest-first with a fresh id and timestamp, and persists', () => {
    recordMatch(match('Hollis'));
    const [latest] = stored();
    expect(latest.foe).toBe('Hollis');
    expect(latest.id).toMatch(/^m_/);
    expect(Number.isNaN(Date.parse(latest.when))).toBe(false);
  });

  it('caps at 40 entries with UNIQUE ids, even for same-millisecond wins', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_753_920_000_000);
    for (let i = 0; i < 45; i++) recordMatch(match(`Foe ${i}`));
    const all = stored();
    expect(all).toHaveLength(40);
    expect(new Set(all.map((e) => e.id)).size).toBe(40);
    expect(all[0].foe).toBe('Foe 44'); // newest survives the cap
    now.mockRestore();
  });
});
