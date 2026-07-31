/**
 * Hall auth: demo sign-in, registration validation, the legacy-session
 * migration (keeper gates the mason tools — a regression here is a privilege
 * bug), the stored-account-shadows-demo precedence, and updateUser's
 * watchword preservation. Node env: window.localStorage/sessionStorage are
 * shimmed BEFORE the module (which hydrates the session at import) loads.
 * Tests share module state and run in order.
 */
import { describe, expect, it } from 'vitest';
import type { HallUser } from './auth';

const local = new Map<string, string>();
const tab = new Map<string, string>();
const storageOf = (mem: Map<string, string>) => ({
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
} as Storage);
(globalThis as unknown as { window: unknown }).window = {
  localStorage: storageOf(local),
  sessionStorage: storageOf(tab),
};

const USERS_KEY = 'crownfall.users';
const SESSION_KEY = 'crownfall.session';

// A legacy session (original hall shape): no sigil/games/favorite, and a
// truthy-but-not-true keeper that must NOT grant the mason tools.
local.set(SESSION_KEY, JSON.stringify({
  handle: 'wren', name: 'Lady Wrenfield', victories: 12, keeper: 'yes',
}));

const auth = await import('./auth');

describe('hall auth (shared module state, ordered)', () => {
  it('migrates a legacy session at import: defaults filled, keeper coerced strictly', () => {
    const u = auth.getUser();
    expect(u).toMatchObject({
      handle: 'wren',
      sigil: 'ember',
      favorite: 'First Game',
      victories: 12,
      games: 12, // legacy quirk, pinned: games falls back to victories
    });
    expect(u!.keeper).toBeUndefined(); // 'yes' is not true — no mason tools
  });

  it('signs a demo account in (handle trimmed + lowercased), keeper intact', () => {
    auth.signOut();
    expect(local.has(SESSION_KEY)).toBe(false); // sign-out clears the stored session
    const res = auth.signIn('  TOBIT  ', 'crown');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.user.handle).toBe('tobit');
    expect(res.user.keeper).toBe(true);
    expect(auth.getUser()).toEqual(res.user);
  });

  it('rejects a wrong watchword and an unknown name distinctly', () => {
    expect(auth.signIn('tobit', 'wrong')).toEqual({ ok: false, reason: 'wrong-word' });
    expect(auth.signIn('nobody', 'crown')).toEqual({ ok: false, reason: 'unknown-name' });
  });

  it('register validates the handle shape, word length, and taken names', () => {
    expect(auth.register('ab', 'longword', 'gilt')).toEqual({ ok: false, reason: 'handle-format' });
    expect(auth.register('has space', 'longword', 'gilt')).toEqual({ ok: false, reason: 'handle-format' });
    expect(auth.register('gale', 'short', 'gilt')).toEqual({ ok: false, reason: 'word-short' });
    expect(auth.register('tobit', 'longword', 'gilt')).toEqual({ ok: false, reason: 'handle-taken' }); // demo names too

    const res = auth.register('gale', 'longword', 'gilt');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.user.name).toBe('Gale of the Yard');
    expect(res.user.keeper).toBeUndefined();
    expect(auth.register('gale', 'otherword', 'ember')).toEqual({ ok: false, reason: 'handle-taken' });
    expect(auth.isDemoAccount('gale')).toBe(false);
    expect(auth.isDemoAccount('tobit')).toBe(true);
  });

  it('updateUser force-preserves the stored watchword, even against a sneaky patch', () => {
    // gale is signed in from registration. A patch smuggling `word` must not stick.
    auth.updateUser({ name: 'Gale the Bold', victories: 5, ...( { word: 'hax' } as Partial<HallUser>) });
    expect(auth.getUser()?.name).toBe('Gale the Bold');
    auth.signOut();
    expect(auth.signIn('gale', 'hax').ok).toBe(false);
    const back = auth.signIn('gale', 'longword'); // the original word still opens the gate
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.user.name).toBe('Gale the Bold'); // the legitimate half of the patch stuck
    expect(back.user.victories).toBe(5);
  });

  it('a stored account SHADOWS a demo account of the same handle — without its privileges', () => {
    const accounts = JSON.parse(local.get(USERS_KEY)!) as Record<string, unknown>;
    accounts['tobit'] = {
      word: 'usurped', name: 'The Pretender', sigil: 'raven', victories: 0, games: 0, favorite: 'x',
    };
    local.set(USERS_KEY, JSON.stringify(accounts));
    expect(auth.signIn('tobit', 'crown')).toEqual({ ok: false, reason: 'wrong-word' });
    const res = auth.signIn('tobit', 'usurped');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.user.name).toBe('The Pretender');
    expect(res.user.keeper).toBeUndefined(); // keeper does NOT survive the shadow
  });

  it('returnTo stashes the gated hash for one consumption', () => {
    auth.setReturnTo('#/play/dominion');
    expect(auth.consumeReturnTo()).toBe('#/play/dominion');
    expect(auth.consumeReturnTo()).toBeNull(); // gone with the read
  });
});
