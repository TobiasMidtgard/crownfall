/**
 * Persistence data-loss guards: loadGames never silently discards games
 * (rejected bytes are kept under a side key), persistGames' byte-cache
 * verifies storage before skipping a write, and the structural soundness
 * gate rejects each malformed shape while passing real documents. Node env:
 * localStorage is shimmed BEFORE the module (which caches raw bytes) loads.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newGameDef } from '../shared/defaults';
import { SCHEMA_VERSION } from '../shared/types';

const mem = new Map<string, string>();
let setItemCalls = 0;
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    setItemCalls += 1;
    mem.set(k, String(v));
  },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
} as Storage;

const storage = await import('./storage');

const KEY = 'cardsmith.games.v1';
const REJECTED_KEY = `${KEY}.rejected`;

const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
beforeEach(() => {
  mem.clear();
  warnSpy.mockClear();
});

describe('loadGames never silently loses user games', () => {
  it('loads sound games and migrates them', () => {
    const g = newGameDef('Keeper');
    mem.set(KEY, JSON.stringify([g]));
    const loaded = storage.loadGames();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].meta.id).toBe(g.meta.id);
    expect(loaded[0].schemaVersion).toBe(SCHEMA_VERSION);
    expect(mem.has(REJECTED_KEY)).toBe(false); // nothing rejected, no backup
  });

  it('keeps the original bytes under a side key when an entry is rejected', () => {
    const good = newGameDef('Survivor');
    const raw = JSON.stringify([good, { schemaVersion: 9, meta: { id: 'bad' } }]);
    mem.set(KEY, raw);
    const loaded = storage.loadGames();
    expect(loaded.map((g) => g.meta.id)).toEqual([good.meta.id]);
    // The next persist overwrites the stored array with survivors only — the
    // rejected original must already be parked where it can be recovered.
    expect(mem.get(REJECTED_KEY)).toBe(raw);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('backs up a non-array payload and returns an empty library', () => {
    mem.set(KEY, '{"not":"an array"}');
    expect(storage.loadGames()).toEqual([]);
    expect(mem.get(REJECTED_KEY)).toBe('{"not":"an array"}');
  });

  it('backs up unparseable bytes instead of silently discarding them', () => {
    mem.set(KEY, '[{ corrupted');
    expect(storage.loadGames()).toEqual([]);
    expect(mem.get(REJECTED_KEY)).toBe('[{ corrupted');
  });

  it('an absent key is just an empty library — no backup, no warning', () => {
    expect(storage.loadGames()).toEqual([]);
    expect(mem.has(REJECTED_KEY)).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("persistGames' byte-cache verifies storage before skipping", () => {
  it('re-persists identical bytes after the key vanished under the cache', () => {
    const games = [newGameDef('Cached')];
    expect(storage.persistGames(games)).toBe(true);
    const written = mem.get(KEY)!;

    // Identical bytes, key intact: the write is skipped.
    const before = setItemCalls;
    expect(storage.persistGames(games)).toBe(true);
    expect(setItemCalls).toBe(before);

    // Another tab cleared storage out from under the cache. Reporting success
    // while skipping HERE would silently drop the save.
    mem.delete(KEY);
    expect(storage.persistGames(games)).toBe(true);
    expect(mem.get(KEY)).toBe(written);
  });
});

describe('parseImportedGame', () => {
  it('accepts a real exported document and migrates it on the way in', () => {
    const g = newGameDef('Imported');
    const out = storage.parseImportedGame(JSON.stringify(g));
    expect(out.meta.id).toBe(g.meta.id);
    expect(out.schemaVersion).toBe(SCHEMA_VERSION);
    expect(out.cardTypes).toEqual([]); // migrate seeded the vocabulary lists
  });
});

describe('isStructurallySound', () => {
  const sound = () => JSON.parse(JSON.stringify(newGameDef('Gate'))) as Record<string, unknown>;

  it('accepts a freshly minted def', () => {
    expect(storage.isStructurallySound(sound())).toBe(true);
  });

  it.each([
    ['null', null],
    ['a primitive', 'hello'],
    ['an unknown schemaVersion', { ...sound(), schemaVersion: 9 }],
    ['a missing meta', { ...sound(), meta: undefined }],
    ['an empty meta.id', (() => { const d = sound(); (d.meta as { id: string }).id = ''; return d; })()],
    ['a non-numeric minPlayers', (() => { const d = sound(); (d.meta as { minPlayers: unknown }).minPlayers = '2'; return d; })()],
    ['a non-array zones', { ...sound(), zones: {} }],
    ['a zone without an id', { ...sound(), zones: [{ name: 'Deck' }] }],
    ['a phase without onEnter', { ...sound(), phases: [{ id: 'ph', actionIds: [] }] }],
    ['a template without elements', { ...sound(), templates: [{ id: 't', fields: [] }] }],
    ['a card without abilities', { ...sound(), cards: [{ id: 'c', fields: {} }] }],
    ['a malformed expression tree', {
      ...sound(),
      setup: [{ kind: 'setVar', varId: 'v', target: null, value: { kind: 'math', op: '+' } }],
    }],
  ])('rejects %s', (_what, doc) => {
    expect(storage.isStructurallySound(doc)).toBe(false);
  });
});
