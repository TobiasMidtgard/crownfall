import { describe, expect, it } from 'vitest';
import type { Block } from '../shared/types';
import {
  bnd, cdef, cmp, customDeck, fld, harness, makeDef, num, zone, zr, type ScriptedAnswer,
} from './testkit';

/** Arrange zone 'a' back into zone 'b'. */
function order(over: Partial<Extract<Block, { kind: 'orderCards' }>> = {}): Block {
  return {
    kind: 'orderCards', who: null, from: zr('a'), filter: null, to: zr('b'),
    toPosition: 'top', faceUp: null, prompt: 'Arrange', revealed: true, ...over,
  };
}

/** Zone 'a' holds c1..c3 (v=1..3); the script arranges them into empty zone 'b'. */
function orderDef(block: Block) {
  return makeDef({
    zones: [zone('a'), zone('b')],
    cards: [cdef('c1', { v: 1 }), cdef('c2', { v: 2 }), cdef('c3', { v: 3 })],
    decks: [customDeck('d', 'a', ['c1', 'c2', 'c3'])],
    setup: [block],
  });
}

async function run(block: Block, answers: ScriptedAnswer[]) {
  const h = harness(orderDef(block), { answers });
  await h.engine.start();
  return h;
}

/** Card names in zone `z`, bottom → top (the engine's own storage order). */
function namesIn(h: Awaited<ReturnType<typeof run>>, z: string): string[] {
  const s = h.state();
  const inst = Object.values(s.zones).find((i) => i.zoneId === z);
  return (inst?.cardIds ?? []).map((id) => s.cards[id].name);
}

/**
 * Answer an 'order' request by permuting the offered candidates — candidates
 * arrive in zone order (bottom → top), so index 0 is c1.
 */
const arrange = (...idx: number[]): ScriptedAnswer => (req) => (
  req.kind === 'order' ? JSON.stringify(idx.map((i) => req.cardIds[i])) : null
);

describe('orderCards', () => {
  it('asks the chooser to arrange, then puts their first card on top', async () => {
    const h = await run(order(), [arrange(1, 2, 0)]); // c2, c3, c1
    expect(h.choices.requests).toHaveLength(1);
    const req = h.choices.requests[0];
    expect(req.kind).toBe('order');
    if (req.kind === 'order') {
      expect(req.cardIds).toHaveLength(3);
      expect(req.prompt).toBe('Arrange');
      expect(req.playerId).toBe('p0');
      expect(req.revealed).toBe(true);
      // The sheet names the end "position 1" lands at from this.
      expect(req.toPosition).toBe('top');
    }
    // The source empties and the arrangement's FIRST card ends up on top, so
    // bottom → top reads as the arrangement reversed.
    expect(namesIn(h, 'a')).toEqual([]);
    expect(namesIn(h, 'b')).toEqual(['c1', 'c3', 'c2']);
  });

  it('putting cards on the BOTTOM lands the first card bottom-most', async () => {
    const h = await run(order({ toPosition: 'bottom' }), [arrange(1, 2, 0)]); // c2, c3, c1
    expect(namesIn(h, 'b')).toEqual(['c2', 'c3', 'c1']);
  });

  it('one candidate resolves with no prompt at all', async () => {
    const h = harness(
      makeDef({
        zones: [zone('a'), zone('b')],
        cards: [cdef('c1')],
        decks: [customDeck('d', 'a', ['c1'])],
        setup: [order()],
      }),
      { answers: [] },
    );
    await h.engine.start();
    expect(h.choices.requests).toHaveLength(0);
    expect(namesIn(h, 'b')).toEqual(['c1']);
  });

  it('an empty source is a no-op', async () => {
    const h = harness(
      makeDef({
        zones: [zone('a'), zone('b')],
        cards: [cdef('c1')],
        decks: [customDeck('d', 'b', ['c1'])],
        setup: [order()],
      }),
      { answers: [] },
    );
    await h.engine.start();
    expect(h.choices.requests).toHaveLength(0);
    expect(namesIn(h, 'b')).toEqual(['c1']);
  });

  it('a filter narrows what gets arranged; the rest stay put', async () => {
    const h = await run(
      order({ filter: cmp('!=', fld(bnd('$card'), 'v'), num(2)) }),
      [arrange(1, 0)], // of the candidates [c1, c3]: c3 first, then c1
    );
    expect(namesIn(h, 'a')).toEqual(['c2']);
    expect(namesIn(h, 'b')).toEqual(['c1', 'c3']);
  });

  it('a malformed answer falls back to the zone order — never drops a card', async () => {
    // A non-permutation (one id short) is rejected; three of them exhaust the
    // retries and the engine uses the candidates as they stand.
    const bad: ScriptedAnswer = (req) => (req.kind === 'order' ? JSON.stringify([req.cardIds[0]]) : null);
    const h = await run(order(), [bad, bad, bad]);
    expect(namesIn(h, 'a')).toEqual([]);
    expect(namesIn(h, 'b')).toEqual(['c3', 'c2', 'c1']);
  });

  it('a duplicate-laden answer is rejected too', async () => {
    const dupe: ScriptedAnswer = (req) => (
      req.kind === 'order' ? JSON.stringify([req.cardIds[0], req.cardIds[0], req.cardIds[1]]) : null
    );
    const h = await run(order(), [dupe, dupe, dupe]);
    expect(h.choices.requests).toHaveLength(3);
    expect(namesIn(h, 'b')).toHaveLength(3);
  });
});
