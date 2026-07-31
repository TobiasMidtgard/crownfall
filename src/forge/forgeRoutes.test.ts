/**
 * Forge routing: the hash translation that re-homes Cardsmith's original
 * routes under #/forge (a bug here strands users on dead routes), the route
 * parse, and the hall's one permission rule — the seeded Dominion def opens
 * read-only for everyone but the keeper.
 */
import { describe, expect, it } from 'vitest';
import { dominionReadOnly, dominionSkinned, parseForgeRoute, translate } from './forgeRoutes';
import { DOMINION_GAME_ID } from './seedDominion';

describe('translate (Cardsmith hashes → #/forge)', () => {
  it('re-homes the Cardsmith home and page routes', () => {
    expect(translate('#/')).toBe('#/forge');
    expect(translate('#')).toBe('#/forge');
    expect(translate('#/edit/g1')).toBe('#/forge/edit/g1');
    expect(translate('#/play/dominion-crownfall')).toBe('#/forge/play/dominion-crownfall');
  });

  it('passes hall routes through untouched', () => {
    expect(translate('#/tables')).toBe('#/tables');
    expect(translate('#/forge/edit/g1')).toBe('#/forge/edit/g1'); // already homed
    expect(translate('#/play')).toBe('#/play'); // no id — not a Cardsmith page route
  });
});

describe('parseForgeRoute', () => {
  it('parses home, edit, and play subs', () => {
    expect(parseForgeRoute('')).toEqual({ kind: 'home' });
    expect(parseForgeRoute('edit/g1')).toEqual({ kind: 'edit', id: 'g1' });
    expect(parseForgeRoute('play/g2')).toEqual({ kind: 'play', id: 'g2' });
  });

  it('falls back to home on malformed subs (no dead pages)', () => {
    expect(parseForgeRoute('edit')).toEqual({ kind: 'home' }); // id missing
    expect(parseForgeRoute('play/')).toEqual({ kind: 'home' });
    expect(parseForgeRoute('nonsense/x')).toEqual({ kind: 'home' });
  });
});

describe('the keeper gate', () => {
  it('the seeded Dominion def is read-only for everyone but the keeper', () => {
    const editDominion = { kind: 'edit', id: DOMINION_GAME_ID } as const;
    expect(dominionReadOnly(editDominion, undefined)).toBe(true); // signed out
    expect(dominionReadOnly(editDominion, false)).toBe(true);
    expect(dominionReadOnly(editDominion, true)).toBe(false); // the keeper edits
  });

  it('every other game stays open to every visitor', () => {
    expect(dominionReadOnly({ kind: 'edit', id: 'my-game' }, undefined)).toBe(false);
    expect(dominionReadOnly({ kind: 'play', id: DOMINION_GAME_ID }, undefined)).toBe(false);
    expect(dominionReadOnly({ kind: 'home' }, undefined)).toBe(false);
  });

  it('the Dominion skin dresses exactly the Dominion play route', () => {
    expect(dominionSkinned({ kind: 'play', id: DOMINION_GAME_ID })).toBe(true);
    expect(dominionSkinned({ kind: 'play', id: 'other' })).toBe(false);
    expect(dominionSkinned({ kind: 'edit', id: DOMINION_GAME_ID })).toBe(false);
  });
});
