/**
 * Cross-tab sync: another tab writing our games key refreshes this tab's
 * snapshot (debounced — an editing tab autosaves in bursts), echoes of bytes
 * we ourselves persisted are skipped, foreign keys are ignored, and a
 * localStorage.clear() (storage event with key null) reloads too. Node env:
 * localStorage AND a window shim (addEventListener + timers) are installed
 * BEFORE the store module — which registers its listener at import — loads.
 */
import { describe, expect, it, vi } from 'vitest';
import { newGameDef } from '../shared/defaults';

const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
} as Storage;

type StorageEventLike = { key: string | null; newValue: string | null };
const storageListeners: ((e: StorageEventLike) => void)[] = [];
(globalThis as unknown as { window: unknown }).window = {
  localStorage: (globalThis as unknown as { localStorage: Storage }).localStorage,
  addEventListener: (ev: string, cb: (e: StorageEventLike) => void) => {
    if (ev === 'storage') storageListeners.push(cb);
  },
  // Delegate lazily so vi.useFakeTimers (installed later) intercepts.
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
};

const GAMES_KEY = 'cardsmith.games.v1';
const seedGame = newGameDef('Seeded');
const foreignA = newGameDef('Foreign A');
const foreignB = newGameDef('Foreign B');
mem.set(GAMES_KEY, JSON.stringify([seedGame]));

const store = await import('./store');
const { getPersistedRaw } = await import('../storage/storage');

const fire = (e: StorageEventLike) => storageListeners.forEach((l) => l(e));

describe('cross-tab storage sync (shared module state, ordered)', () => {
  it('registers exactly one storage listener and seeds from storage', () => {
    expect(storageListeners).toHaveLength(1);
    expect(store.getGameById(seedGame.meta.id)?.meta.name).toBe('Seeded');
  });

  it('ignores storage events for foreign keys', async () => {
    vi.useFakeTimers();
    mem.set(GAMES_KEY, JSON.stringify([foreignA])); // bytes changed on disk…
    fire({ key: 'some.other.key', newValue: 'x' }); // …but the event is not ours
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getGameById(foreignA.meta.id)).toBeUndefined(); // no reload
    expect(store.getGameById(seedGame.meta.id)).toBeDefined();
    vi.useRealTimers();
  });

  it('skips echoes of bytes this tab itself persisted', async () => {
    vi.useFakeTimers();
    // Our own write raises a storage event in OTHER tabs; simulated here as
    // the event echoing exactly what we hold. Meanwhile the mem bytes differ
    // (set above) — a reload would surface foreignA, so its absence proves
    // the echo was skipped without re-parsing.
    fire({ key: GAMES_KEY, newValue: getPersistedRaw() });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getGameById(foreignA.meta.id)).toBeUndefined();
    vi.useRealTimers();
  });

  it('debounces a burst of foreign writes into ONE reload after 250ms of quiet', async () => {
    vi.useFakeTimers();
    fire({ key: GAMES_KEY, newValue: mem.get(GAMES_KEY)! });
    await vi.advanceTimersByTimeAsync(100);
    fire({ key: GAMES_KEY, newValue: mem.get(GAMES_KEY)! });
    await vi.advanceTimersByTimeAsync(100);
    mem.set(GAMES_KEY, JSON.stringify([foreignB])); // final state of the burst
    fire({ key: GAMES_KEY, newValue: mem.get(GAMES_KEY)! });
    // 240ms after the LAST event (440 after the first): still quiet.
    await vi.advanceTimersByTimeAsync(240);
    expect(store.getGameById(foreignB.meta.id)).toBeUndefined();
    // The debounce window closes: one reload, reflecting the burst's end state.
    await vi.advanceTimersByTimeAsync(20);
    expect(store.getGameById(foreignB.meta.id)).toBeDefined();
    expect(store.getGameById(seedGame.meta.id)).toBeUndefined();
    vi.useRealTimers();
  });

  it('treats key null (another tab called clear) as a full reload', async () => {
    vi.useFakeTimers();
    mem.clear();
    fire({ key: null, newValue: null });
    await vi.advanceTimersByTimeAsync(300);
    expect(store.getGameById(foreignB.meta.id)).toBeUndefined();
    vi.useRealTimers();
  });
});
