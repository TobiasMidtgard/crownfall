/**
 * Registry invariants beyond the factory round-trips in exprToText.test:
 * category ↔ label ↔ color consistency, ORDER arrays free of duplicates,
 * and every factory surviving a DEGENERATE def (a brand-new game has no
 * variables and possibly no zones — factories must degrade, not throw).
 */
import { describe, expect, it } from 'vitest';
import type { GameDef } from '../../shared/types';
import {
  BLOCKS, BLOCK_CATEGORY_LABELS, EXPRS, EXPR_CATEGORY_LABELS,
} from './registry';

/** No zones, no variables, no phases — the emptiest def a user can reach. */
function bareDef(): GameDef {
  return {
    schemaVersion: 2,
    meta: { id: 'g0', name: 'Bare', description: '', minPlayers: 1, maxPlayers: 2 },
    variables: [], zones: [], decks: [], templates: [], cards: [],
    setup: [], phases: [], actions: [], triggers: [], endConditions: [],
  };
}

describe('registry consistency', () => {
  it('ORDER arrays carry no duplicates', () => {
    expect(new Set(BLOCKS.map((m) => m.kind)).size).toBe(BLOCKS.length);
    expect(new Set(EXPRS.map((m) => m.kind)).size).toBe(EXPRS.length);
  });

  it('every block/expr category has a picker label, and every label is used', () => {
    const blockCats = new Set(BLOCKS.map((m) => m.category));
    expect(new Set(BLOCK_CATEGORY_LABELS.map((c) => c.id))).toEqual(blockCats);
    const exprCats = new Set(EXPRS.map((m) => m.category));
    expect(new Set(EXPR_CATEGORY_LABELS.map((c) => c.id))).toEqual(exprCats);
  });

  it('every meta carries a CSS color token', () => {
    for (const m of [...BLOCKS, ...EXPRS]) {
      expect(m.color.startsWith('--'), `${m.kind} color "${m.color}"`).toBe(true);
    }
  });
});

describe('factories against a degenerate def', () => {
  it('every BLOCK factory degrades without throwing', () => {
    const def = bareDef();
    for (const m of BLOCKS) {
      const block = m.make(def);
      expect(block.kind).toBe(m.kind);
    }
  });

  it('every EXPR factory degrades without throwing (with and without bindings)', () => {
    const def = bareDef();
    for (const m of EXPRS) {
      expect(m.make(def, []).kind).toBe(m.kind);
      expect(m.make(def, ['$card', '$player']).kind).toBe(m.kind);
    }
  });

  it('pins the documented degradations: empty ids and the draw-winner fallback', () => {
    const def = bareDef();
    const setVar = BLOCKS.find((m) => m.kind === 'setVar')!.make(def);
    expect(setVar).toMatchObject({ kind: 'setVar', varId: '' }); // no variables to point at
    const endGame = BLOCKS.find((m) => m.kind === 'endGame')!.make(def);
    expect(endGame).toEqual({ kind: 'endGame', winner: { kind: 'draw' } }); // no number var
    const move = BLOCKS.find((m) => m.kind === 'moveCards')!.make(def);
    expect(move).toMatchObject({ from: { zoneId: '' }, to: { zoneId: '' } }); // no zones
  });
});
