/**
 * Store + storage persistence contract: truthful saveGame results, skipping
 * of redundant serialization/writes, the per-game key sweep on delete, and
 * Crownfall (not Cardsmith) branding in import errors. The test env is node:
 * localStorage is shimmed BEFORE the store module — which reads storage at
 * import time — is pulled in. These tests share module state and run in order.
 */
import { describe, expect, it } from 'vitest';
import type { GameDef } from '../shared/types';
import { deepClone, newGameDef } from '../shared/defaults';

const mem = new Map<string, string>();
let failWrites = false;
let setItemCalls = 0;
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    setItemCalls += 1;
    if (failWrites) throw new Error('quota exceeded');
    mem.set(k, String(v));
  },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
} as Storage;

const store = await import('./store');
const storage = await import('../storage/storage');

const GAMES_KEY = 'cardsmith.games.v1';
const alpha = newGameDef('Alpha');
const beta = newGameDef('Beta');

describe('saveGame persistence contract', () => {
  it('persists and reports success', () => {
    expect(store.saveGame(alpha)).toBe(true);
    expect(mem.get(GAMES_KEY)).toContain(alpha.meta.id);
  });

  it('re-saving the identical object skips the write entirely', () => {
    const before = setItemCalls;
    expect(store.saveGame(alpha)).toBe(true);
    expect(setItemCalls).toBe(before);
  });

  it('a content-identical copy skips the storage write (byte compare)', () => {
    const before = setItemCalls;
    expect(store.saveGame(deepClone(alpha))).toBe(true);
    expect(setItemCalls).toBe(before);
  });

  it('returns false when the write throws, true again once storage frees up', () => {
    failWrites = true;
    expect(store.saveGame(beta)).toBe(false);
    failWrites = false;
    // Same reference, but the last persist failed — must retry, not skip.
    expect(store.saveGame(beta)).toBe(true);
    expect(mem.get(GAMES_KEY)).toContain(beta.meta.id);
  });
});

describe('deleteGame per-game key sweep', () => {
  it('removes the deleted game\'s sel/collapse keys and nothing else', () => {
    mem.set(`cardsmith.sel.${beta.meta.id}.supply`, 'b1');
    mem.set(`cardsmith.collapse.${beta.meta.id}.panel`, '1');
    mem.set(`cardsmith.sel.${alpha.meta.id}.supply`, 'b2');
    mem.set('cardsmith.components.v1', '[]');
    store.deleteGame(beta.meta.id);
    expect(store.getGameById(beta.meta.id)).toBeUndefined();
    expect(mem.has(`cardsmith.sel.${beta.meta.id}.supply`)).toBe(false);
    expect(mem.has(`cardsmith.collapse.${beta.meta.id}.panel`)).toBe(false);
    expect(mem.has(`cardsmith.sel.${alpha.meta.id}.supply`)).toBe(true);
    expect(mem.has('cardsmith.components.v1')).toBe(true);
  });
});

describe('import error branding', () => {
  it('speaks Crownfall on both failure paths', () => {
    expect(() => storage.parseImportedGame('{ nope')).toThrow('Not a valid Crownfall game file (not JSON).');
    expect(() => storage.parseImportedGame('{"schemaVersion":9}'))
      .toThrow('Not a valid Crownfall game file (missing or corrupted sections).');
  });
});

const storedIds = () => (JSON.parse(mem.get(GAMES_KEY)!) as GameDef[]).map((g) => g.meta.id);

describe('saveGame ordering', () => {
  it('inserts NEW games at the front and replaces existing ones in place', () => {
    const gamma = newGameDef('Gamma');
    store.saveGame(gamma);
    expect(storedIds()).toEqual([gamma.meta.id, alpha.meta.id]);

    const renamed = deepClone(gamma);
    renamed.meta = { ...renamed.meta, name: 'Gamma II' };
    store.saveGame(renamed);
    expect(storedIds()).toEqual([gamma.meta.id, alpha.meta.id]); // same slot
    expect(store.getGameById(gamma.meta.id)?.meta.name).toBe('Gamma II');
  });
});

describe('cloneGame', () => {
  it('mints an editable copy with a fresh id, "(copy)" name, and builtIn off', () => {
    const clone = store.cloneGame(alpha);
    expect(clone.meta.id).not.toBe(alpha.meta.id);
    expect(clone.meta.name).toBe('Alpha (copy)');
    expect(clone.meta.builtIn).toBe(false);
    expect(store.getGameById(clone.meta.id)).toBe(clone); // persisted, front of list
    expect(storedIds()[0]).toBe(clone.meta.id);
    expect(store.getGameById(alpha.meta.id)?.meta.name).toBe('Alpha'); // source untouched
  });
});

describe('lookup', () => {
  it('getGameById falls back to the built-in examples, and isBuiltIn knows them', async () => {
    const { exampleGames } = await import('../examples');
    const example = exampleGames[0];
    expect(store.getGameById(example.meta.id)).toBe(example);
    expect(store.isBuiltIn(example.meta.id)).toBe(true);
    expect(store.isBuiltIn(alpha.meta.id)).toBe(false);
  });
});
