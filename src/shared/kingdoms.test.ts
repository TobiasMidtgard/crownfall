/**
 * Kingdom-set data invariants. The "exactly ten kingdom card names" contract
 * is documentation only — nothing in the types enforces it, and the lobby,
 * the setup screen, and the Dominion def all assume it. (That every card
 * name resolves against the Dominion supply is covered by dominionGame.test,
 * which iterates the sets against the live def.)
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_KINGDOM_ID, KINGDOM_SETS, kingdomById } from './kingdoms';

/** Symbol ids stamped by src/hall/Icons.tsx — keep in sync when icons change. */
const HALL_ICON_IDS = new Set([
  'mark-crownfall', 'mark-small',
  'crest-ember', 'crest-raven', 'crest-gilt', 'crest-veil', 'crest-dominion',
  'glyph-crown-small', 'glyph-sword', 'glyph-shield', 'glyph-coin', 'glyph-lozenge',
  'glyph-gear', 'glyph-chat', 'glyph-companions', 'glyph-seal', 'glyph-pin-left',
  'glyph-pin-right', 'glyph-float', 'glyph-close', 'glyph-chevron-up',
  'glyph-chevron-down', 'glyph-veil-small',
]);

describe('kingdom sets', () => {
  it('every set carries EXACTLY ten uniquely named kingdom cards', () => {
    for (const set of KINGDOM_SETS) {
      expect(set.cards, `${set.id} card count`).toHaveLength(10);
      expect(new Set(set.cards).size, `${set.id} duplicate card`).toBe(10);
    }
  });

  it('set ids are unique, kebab-case, and fully dressed (name + motto)', () => {
    expect(new Set(KINGDOM_SETS.map((s) => s.id)).size).toBe(KINGDOM_SETS.length);
    for (const set of KINGDOM_SETS) {
      expect(set.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(set.name.length).toBeGreaterThan(0);
      expect(set.motto.length).toBeGreaterThan(0);
    }
  });

  it('every banner icon exists in the hall icon set', () => {
    for (const set of KINGDOM_SETS) {
      expect(HALL_ICON_IDS.has(set.icon), `${set.id} icon "${set.icon}"`).toBe(true);
    }
  });

  it('the default kingdom resolves, and unknown lookups fall back to it safely', () => {
    expect(KINGDOM_SETS.some((s) => s.id === DEFAULT_KINGDOM_ID)).toBe(true);
    expect(kingdomById(DEFAULT_KINGDOM_ID).id).toBe(DEFAULT_KINGDOM_ID);
    expect(kingdomById('no-such-kingdom')).toBe(KINGDOM_SETS[0]);
    expect(kingdomById(null)).toBe(KINGDOM_SETS[0]);
    expect(kingdomById(undefined)).toBe(KINGDOM_SETS[0]);
  });
});
