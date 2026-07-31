/**
 * Viewer perspective + acting-seat resolution — the hidden-information gate.
 * pickViewer decides whose eyes the table renders through (which owner-only
 * zones are face-up), actingSeat gates every move, movesByZoneInstance decides
 * which zone INSTANCES pulse and accept taps. All pure (GameState in, id out).
 */
import { describe, expect, it } from 'vitest';
import type { CardInstance, CardTemplate, GameState, PlayerState } from '../shared/types';
import { actionDef, makeDef, pzone, zone } from '../engine/testkit';
import {
  actingSeat, bucketZones, cardPxFromScale, collapseStorageKey, formatVarValue,
  movesByZoneInstance, pickViewer, rollSeed, SPECTATOR_ID, templateOf, zoneInstKey,
} from './layout';

const seat = (id: string, isAI: boolean): PlayerState => ({ id, name: id, isAI, vars: {} });

function stateWith(over: Partial<GameState>): GameState {
  return {
    seed: 1, players: [], globalVars: {}, zones: {}, cards: {},
    currentPlayerIdx: 0, phaseIdx: 0, turnNumber: 1, log: [], result: null,
    stack: [], window: null, ...over,
  };
}

describe('pickViewer (whose eyes render the table)', () => {
  const twoHumansOneAI = [seat('p0', false), seat('p1', false), seat('p2', true)];

  it('the player answering a pending HUMAN choice wins over everything', () => {
    const state = stateWith({
      players: twoHumansOneAI,
      currentPlayerIdx: 0,
      window: { holderId: 'p0', passes: 0 },
    });
    expect(pickViewer(state, 'p1', 'p0')).toBe('p1');
  });

  it('an AI choice answerer is NOT the viewer (its hand must stay hidden)', () => {
    const state = stateWith({ players: twoHumansOneAI, currentPlayerIdx: 0 });
    expect(pickViewer(state, 'p2', null)).toBe('p0'); // falls to the current human
  });

  it('a human response-window holder outranks the current player', () => {
    const state = stateWith({
      players: twoHumansOneAI,
      currentPlayerIdx: 0,
      window: { holderId: 'p1', passes: 1 },
    });
    expect(pickViewer(state, null, null)).toBe('p1');
  });

  it('an AI window holder is skipped in favor of the current human', () => {
    const state = stateWith({
      players: twoHumansOneAI,
      currentPlayerIdx: 1,
      window: { holderId: 'p2', passes: 0 },
    });
    expect(pickViewer(state, null, null)).toBe('p1');
  });

  it("an AI current player falls back to the most recent human seat", () => {
    const players = [seat('p0', true), seat('p1', false), seat('p2', false)];
    const state = stateWith({ players, currentPlayerIdx: 0 });
    expect(pickViewer(state, null, 'p2')).toBe('p2');
  });

  it('a lastHuman no longer seated falls through to the FIRST human', () => {
    const players = [seat('p0', true), seat('p1', false)];
    const state = stateWith({ players, currentPlayerIdx: 0 });
    expect(pickViewer(state, null, 'p9')).toBe('p1');
  });

  it('an all-AI table renders through a spectator matching NO player', () => {
    const players = [seat('p0', true), seat('p1', true)];
    const state = stateWith({ players, currentPlayerIdx: 0 });
    const viewer = pickViewer(state, null, null);
    expect(viewer).toBe(SPECTATOR_ID);
    expect(players.some((p) => p.id === viewer)).toBe(false);
  });
});

describe('actingSeat (the one seat allowed to move)', () => {
  const players = [seat('p0', false), seat('p1', true)];

  it('is the response-window priority holder while a window is open', () => {
    const state = stateWith({
      players, currentPlayerIdx: 0, window: { holderId: 'p1', passes: 0 },
    });
    expect(actingSeat(state)?.id).toBe('p1');
  });

  it('is the current player during normal play', () => {
    const state = stateWith({ players, currentPlayerIdx: 1 });
    expect(actingSeat(state)?.id).toBe('p1');
  });

  it('is null when the holder id matches no seat (defensive)', () => {
    const state = stateWith({
      players, currentPlayerIdx: 0, window: { holderId: 'p9', passes: 0 },
    });
    expect(actingSeat(state)).toBeNull();
  });
});

describe('movesByZoneInstance (which instances pulse and accept taps)', () => {
  const def = makeDef({
    zones: [zone('supply'), pzone('hand')],
    actions: [
      actionDef('take', { target: { kind: 'zone', zoneId: 'supply', ownerOnly: false } }),
      actionDef('stash', { target: { kind: 'zone', zoneId: 'hand', ownerOnly: true } }),
      actionDef('shout'), // target 'none' — never a zone tap
      actionDef('lost', { target: { kind: 'zone', zoneId: 'nowhere', ownerOnly: false } }),
    ],
  });
  const players = [seat('p0', false), seat('p1', false)];

  it("maps shared zones to their single instance and perPlayer zones to the ACTOR's", () => {
    const state = stateWith({ players, currentPlayerIdx: 0 });
    const map = movesByZoneInstance(def, state, [
      { actionId: 'take' },
      { actionId: 'stash' },
      { actionId: 'shout' },
      { actionId: 'lost' }, // unknown zone: dropped
      { actionId: 'ghost' }, // unknown action: dropped
      { actionId: 'take', cardId: 'c1' }, // card-target framing: dropped
    ]);
    expect([...map.keys()].sort()).toEqual([zoneInstKey('hand', 'p0'), zoneInstKey('supply', null)]);
    expect(map.get('supply')).toEqual([{ actionId: 'take' }]);
    expect(map.get('hand:p0')).toEqual([{ actionId: 'stash' }]);
  });

  it("a response window retargets perPlayer taps to the HOLDER's instance", () => {
    const state = stateWith({
      players, currentPlayerIdx: 0, window: { holderId: 'p1', passes: 0 },
    });
    const map = movesByZoneInstance(def, state, [{ actionId: 'stash' }, { actionId: 'take' }]);
    expect(map.has('hand:p1')).toBe(true);
    expect(map.has('hand:p0')).toBe(false); // never the misleading other seat
    expect(map.has('supply')).toBe(true); // shared stays shared
  });

  it('with no resolvable actor, perPlayer taps drop but shared taps survive', () => {
    const state = stateWith({ players: [], currentPlayerIdx: 0 });
    const map = movesByZoneInstance(def, state, [{ actionId: 'stash' }, { actionId: 'take' }]);
    expect([...map.keys()]).toEqual(['supply']);
  });
});

describe('bucketZones', () => {
  it('buckets shared/center/seat zones, defensively centering shared "player" zones', () => {
    const def = makeDef({
      zones: [
        zone('supply'),
        pzone('mat', { area: 'center' }),
        pzone('hand'),
        zone('oddball', { area: 'player' }), // shared owner + player area: no single seat
      ],
    });
    const buckets = bucketZones(def);
    expect(buckets.sharedCenter.map((z) => z.id)).toEqual(['supply', 'oddball']);
    expect(buckets.perPlayerCenter.map((z) => z.id)).toEqual(['mat']);
    expect(buckets.perPlayerSeat.map((z) => z.id)).toEqual(['hand']);
  });
});

describe('small pure helpers', () => {
  it('formatVarValue renders missing values as an em dash and booleans as yes/no', () => {
    expect(formatVarValue(undefined)).toBe('—');
    expect(formatVarValue(null)).toBe('—');
    expect(formatVarValue(true)).toBe('yes');
    expect(formatVarValue(false)).toBe('no');
    expect(formatVarValue(0)).toBe('0');
    expect(formatVarValue('gold')).toBe('gold');
  });

  it('cardPxFromScale rounds from % of screen width with a 24px visibility floor', () => {
    expect(cardPxFromScale(1000, 10)).toBe(100);
    expect(cardPxFromScale(1000, undefined)).toBe(80); // DEFAULT_CARD_SCALE = 8
    expect(cardPxFromScale(100, 5)).toBe(24); // 5px floors at 24
    expect(cardPxFromScale(1005, 10)).toBe(101); // rounds, not truncates
  });

  it('rollSeed rolls 6-digit seeds', () => {
    for (let i = 0; i < 50; i++) {
      const s = rollSeed();
      expect(s).toBeGreaterThanOrEqual(100000);
      expect(s).toBeLessThanOrEqual(999999);
      expect(Number.isInteger(s)).toBe(true);
    }
  });

  it('collapseStorageKey namespaces by def AND element', () => {
    expect(collapseStorageKey('g1', 'el7')).toBe('cardsmith.collapse.g1.el7');
  });

  it('templateOf resolves the card template or null', () => {
    const tpl = {
      id: 'tpl', name: 'Card', aspect: 0.714, background: '#fff',
      borderColor: '#000', cornerRadius: 2, elements: [], fields: [],
    } satisfies CardTemplate;
    const def = makeDef({ templates: [tpl] });
    const card = (over: Partial<CardInstance>): CardInstance => ({
      instanceId: 'c1', defId: null, templateId: null, name: 'x',
      fields: {}, faceUp: true, vars: {}, ...over,
    });
    expect(templateOf(def, card({ templateId: 'tpl' }))).toBe(tpl);
    expect(templateOf(def, card({ templateId: null }))).toBeNull();
    expect(templateOf(def, card({ templateId: 'gone' }))).toBeNull();
  });
});
