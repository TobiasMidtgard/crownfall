/**
 * validateGameDef rule sweep — the checks the vocabulary/layout suites don't
 * touch: meta/system floors, deck wiring, abilities, phases, actions, card
 * state, legacy table layout, screen element bindings (zone/varText/button/
 * counter/selector), trigger events, winners, script blocks, and the
 * no-way-to-finish warning.
 */
import { describe, expect, it } from 'vitest';
import type { Block, GameDef } from './types';
import { validateGameDef } from './validate';

function baseDef(over: Partial<GameDef> = {}): GameDef {
  return {
    schemaVersion: 2,
    meta: { id: 'g1', name: 'Rules', description: '', minPlayers: 2, maxPlayers: 4 },
    variables: [
      { id: 'v_num', name: 'points', scope: 'perPlayer', type: 'number', initial: 0 },
      { id: 'v_glob', name: 'pot', scope: 'global', type: 'number', initial: 0 },
      { id: 'v_card', name: 'charge', scope: 'perCard', type: 'number', initial: 0 },
    ],
    zones: [
      { id: 'z1', name: 'Table', owner: 'shared', visibility: 'all', layout: 'row', area: 'center' },
      { id: 'z_hand', name: 'Hand', owner: 'perPlayer', visibility: 'owner', layout: 'fan', area: 'player' },
    ],
    decks: [],
    templates: [{
      id: 'tpl', name: 'Card', aspect: 0.714, background: '#fff', borderColor: '#000',
      cornerRadius: 6, elements: [], fields: [],
    }],
    cards: [],
    setup: [],
    phases: [{ id: 'ph1', name: 'Main', onEnter: [], actionIds: ['a1'], mode: 'manual' }],
    actions: [{ id: 'a1', name: 'Play', target: { kind: 'none' }, legality: null, script: [] }],
    triggers: [],
    endConditions: [{ id: 'ec1', name: 'Done', condition: { kind: 'bool', value: false }, winner: { kind: 'draw' } }],
    cardTypes: [],
    cardTags: [],
    filters: [],
    ...over,
  };
}

const issuesOf = (def: GameDef) => validateGameDef(def).map((i) => `${i.severity}|${i.where}: ${i.message}`);
const expectIssue = (def: GameDef, pattern: RegExp) => {
  const all = issuesOf(def);
  expect(all.some((s) => pattern.test(s)), `expected ${pattern} in:\n${all.join('\n')}`).toBe(true);
};
const expectNoIssue = (def: GameDef, pattern: RegExp) => {
  const all = issuesOf(def);
  expect(all.some((s) => pattern.test(s)), `did NOT expect ${pattern} in:\n${all.join('\n')}`).toBe(false);
};

describe('meta and system floors', () => {
  it('flags empty names, impossible player counts, and missing phases/zones', () => {
    expectIssue(baseDef({ meta: { ...baseDef().meta, name: '  ' } }), /warning.*no name/);
    expectIssue(baseDef({ meta: { ...baseDef().meta, minPlayers: 0 } }), /error.*Minimum players/);
    expectIssue(baseDef({ meta: { ...baseDef().meta, maxPlayers: 1 } }), /error.*Max players is below/);
    expectIssue(baseDef({ phases: [] }), /error.*at least one phase/);
    expectIssue(baseDef({ zones: [] }), /error.*at least one zone/);
  });
});

describe('decks', () => {
  it('checks the starting zone and custom entries', () => {
    const custom = (entries: { cardId: string; count: number }[], initialZone = 'z1') => baseDef({
      cards: [{ id: 'c1', name: 'Copper', templateId: 'tpl', fields: {}, abilities: [] }],
      decks: [{ id: 'd1', name: 'Main', source: { kind: 'custom', entries }, initialZone, shuffle: false }],
    });
    expectIssue(custom([], 'z_gone'), /error.*Starting zone no longer exists/);
    expectIssue(custom([]), /warning.*Custom deck has no cards/);
    expectIssue(custom([{ cardId: 'c_gone', count: 1 }]), /error.*References a card that no longer exists/);
    expectIssue(custom([{ cardId: 'c1', count: 0 }]), /warning.*count below 1/);
    expectNoIssue(custom([{ cardId: 'c1', count: 2 }]), /Deck "Main"/);
  });
});

describe('cards and abilities', () => {
  const withAbility = (ab: Record<string, unknown>) => baseDef({
    cards: [{
      id: 'c1', name: 'Copper', templateId: 'tpl', fields: {},
      abilities: [{ id: 'ab1', name: 'Gleam', on: 'enterZone', zoneId: 'z1', condition: null, script: [], ...ab } as never],
    }],
  });

  it('flags a card whose template vanished', () => {
    expectIssue(
      baseDef({ cards: [{ id: 'c1', name: 'Copper', templateId: 'tpl_gone', fields: {}, abilities: [] }] }),
      /error.*template no longer exists/,
    );
  });

  it('checks ability zones, phases, and the zone-less turn-event trap', () => {
    expectIssue(withAbility({ zoneId: 'z_gone' }), /error.*missing zone/);
    expectIssue(withAbility({ on: 'turnStart', zoneId: null }), /error.*needs a "while in zone"/);
    expectIssue(withAbility({ on: 'phaseStart', phaseId: 'ph_gone' }), /error.*phase that no longer exists/);
  });

  it('warns on move-tag filters that are misplaced or never emitted', () => {
    expectIssue(withAbility({ on: 'turnStart', tagFilter: 'play' }), /warning.*only applies to enter\/leave-zone/);
    expectIssue(withAbility({ tagFilter: 'ghost-tag' }), /warning.*nothing in this game emits it/);
    // A moveCards block emitting the tag anywhere silences the warning.
    const emitting = withAbility({ tagFilter: 'burn' });
    emitting.setup = [{
      kind: 'moveCards', from: { zoneId: 'z1', owner: null }, to: { zoneId: 'z_hand', owner: null },
      cards: { kind: 'top', count: { kind: 'num', value: 1 } }, toPosition: 'top', faceUp: null, tag: 'burn',
    }];
    expectNoIssue(emitting, /nothing in this game emits it/);
  });
});

describe('phases and actions', () => {
  it('flags dangling phase action lists and pointless auto-phase actions', () => {
    expectIssue(
      baseDef({ phases: [{ id: 'ph1', name: 'Main', onEnter: [], actionIds: ['a_gone'], mode: 'manual' }] }),
      /error.*Lists an action that no longer exists/,
    );
    expectIssue(
      baseDef({ phases: [{ id: 'ph1', name: 'Main', onEnter: [], actionIds: ['a1'], mode: 'auto' }] }),
      /warning.*Auto phases skip player input/,
    );
  });

  it('flags actions targeting vanished zones and unstacked announce scripts', () => {
    expectIssue(
      baseDef({
        actions: [{ id: 'a1', name: 'Play', target: { kind: 'zone', zoneId: 'z_gone', ownerOnly: false }, legality: null, script: [] }],
      }),
      /error.*Targets a zone that no longer exists/,
    );
    expectIssue(
      baseDef({
        actions: [{
          id: 'a1', name: 'Play', target: { kind: 'none' }, legality: null, script: [],
          announce: [{ kind: 'announce', parts: ['cast!'] }],
        }],
      }),
      /warning.*announce only runs for stacked actions/,
    );
  });
});

describe('zones and card state', () => {
  it('warns on zero-capacity zones', () => {
    const def = baseDef();
    def.zones[0] = { ...def.zones[0], capacity: 0 };
    expectIssue(def, /warning.*Capacity below 1/);
  });

  it('requires per-card variables for rotation and badges', () => {
    expectIssue(baseDef({ cardState: { rotateVar: 'v_gone', badgeVars: [] } }), /error.*Rotate variable no longer exists/);
    expectIssue(baseDef({ cardState: { rotateVar: 'v_glob', badgeVars: [] } }), /error.*Rotate variable must be per-card/);
    expectIssue(baseDef({ cardState: { rotateVar: null, badgeVars: ['v_gone'] } }), /error.*badge variable no longer exists/);
    expectIssue(baseDef({ cardState: { rotateVar: null, badgeVars: ['v_num'] } }), /error.*must be per-card/);
    expectNoIssue(baseDef({ cardState: { rotateVar: 'v_card', badgeVars: ['v_card'] } }), /Card state/);
  });

  it('warns about legacy table layouts pointing at vanished zones/groups', () => {
    const def = baseDef({
      tableLayout: {
        board: { z_gone: { x: 0, y: 0, w: 10, h: 10 }, z1: { x: 0, y: 0, w: 10, h: 10, groupId: 'grp_gone' } },
        seat: { z_gone2: { x: 0, y: 0, w: 10, h: 10 } },
        order: ['who-dis'],
      },
    });
    const all = issuesOf(def);
    expect(all.filter((s) => /Positions a zone that no longer exists/.test(s))).toHaveLength(2);
    expectIssue(def, /warning.*belongs to a group that no longer exists/);
    expectIssue(def, /warning.*stacking order lists an element that no longer exists/);
  });
});

describe('screen element bindings', () => {
  const screenDef = (elements: unknown[]): GameDef =>
    baseDef({ screenLayout: { aspect: null, elements: elements as never } });
  const rect = { x: 0, y: 0, w: 10, h: 10 };

  it('flags duplicate element ids across the tree', () => {
    const def = screenDef([
      { kind: 'text', id: 'dup', name: 'One', rect, text: 'a', fontSize: 2, align: 'left' },
      { kind: 'text', id: 'dup', name: 'Two', rect, text: 'b', fontSize: 2, align: 'left' },
    ]);
    expectIssue(def, /error.*Duplicate element id/);
  });

  it('checks zone elements: existence and seat sanity both ways', () => {
    expectIssue(screenDef([{ kind: 'zone', id: 'e1', name: 'Z', rect, zoneId: 'z_gone', seat: 'shared' }]),
      /error.*Shows a zone that no longer exists/);
    expectIssue(screenDef([{ kind: 'zone', id: 'e1', name: 'Z', rect, zoneId: 'z1', seat: 'viewer' }]),
      /warning.*shared zone — the seat setting is ignored/);
    expectIssue(screenDef([{ kind: 'zone', id: 'e1', name: 'Z', rect, zoneId: 'z_hand', seat: 'shared' }]),
      /error.*per-player — pick whose copy to show/);
    expectIssue(screenDef([{ kind: 'zone', id: 'e1', name: 'Z', rect, zoneId: 'z1', seat: 'shared', pileBadgeField: 'nope', display: 'piles' }]),
      /warning.*not defined on any template/);
    expectIssue(screenDef([{ kind: 'zone', id: 'e1', name: 'Z', rect, zoneId: 'z1', seat: 'shared', pileBadgeField: 'rank' }]),
      /warning.*only shows when the display mode/);
  });

  it('checks varText and counter variable bindings', () => {
    expectIssue(screenDef([{ kind: 'varText', id: 'e1', name: 'V', rect, varId: 'v_gone', seat: 'viewer', fontSize: 2 }]),
      /error.*Shows a variable that no longer exists/);
    expectIssue(screenDef([{ kind: 'varText', id: 'e1', name: 'V', rect, varId: 'v_card', seat: 'viewer', fontSize: 2 }]),
      /error.*Per-card variables cannot be shown as a readout/);
    expectIssue(screenDef([{ kind: 'varText', id: 'e1', name: 'V', rect, varId: 'v_num', seat: 'shared', fontSize: 2 }]),
      /error.*per-player — pick whose value to show/);
    expectIssue(screenDef([{ kind: 'counter', id: 'e1', name: 'C', rect, varId: 'v_gone', seat: 'viewer', incActionId: null, decActionId: null }]),
      /error.*Steps a variable that no longer exists/);
    expectIssue(screenDef([{ kind: 'counter', id: 'e1', name: 'C', rect, varId: 'v_glob', seat: 'shared', incActionId: null, decActionId: null }]),
      /warning.*Neither stepper is bound/);
    expectIssue(screenDef([{ kind: 'counter', id: 'e1', name: 'C', rect, varId: 'v_glob', seat: 'shared', incActionId: 'a_gone', decActionId: null }]),
      /error.*button triggers an action that no longer exists/);
  });

  it('checks button action bindings, including the targeted-action trap', () => {
    expectIssue(screenDef([{ kind: 'button', id: 'e1', name: 'B', rect, actionId: 'a_gone', label: 'Go' }]),
      /error.*Triggers an action that no longer exists/);
    const targeted = baseDef({
      actions: [{ id: 'a1', name: 'Pick', target: { kind: 'cardInZone', zoneId: 'z1', ownerOnly: false }, legality: null, script: [] }],
      screenLayout: {
        aspect: null,
        elements: [{ kind: 'button', id: 'e1', name: 'B', rect, actionId: 'a1', label: 'Go' }] as never,
      },
    });
    expectIssue(targeted, /error.*buttons can only trigger plain actions/);
  });

  it('warns on selector plumbing mistakes and cross-variant references', () => {
    expectIssue(screenDef([{ kind: 'button', id: 'e1', name: 'B', rect, actionId: null, label: 'T', role: 'selector' }]),
      /warning.*Selector button has no group name/);
    expectIssue(screenDef([{ kind: 'button', id: 'e1', name: 'B', rect, actionId: null, label: 'T', selectorGroup: 'ghost' }]),
      /warning.*has no selector buttons/);
    expectIssue(screenDef([{ kind: 'text', id: 'e1', name: 'T', rect, text: 'x', fontSize: 2, align: 'left', showForSelector: 'gone' }]),
      /warning.*selector button that no longer exists/);
    // Cross-variant: the target lives in the mobile tree only.
    const def = baseDef({
      screenLayout: {
        aspect: null,
        elements: [{ kind: 'text', id: 'e1', name: 'T', rect, text: 'x', fontSize: 2, align: 'left', showForSelector: 'm_sel' }] as never,
        mobile: {
          elements: [{
            kind: 'button', id: 'm_sel', name: 'M', rect, actionId: null, label: 'M', role: 'selector', selectorGroup: 'g',
          }] as never,
        },
      },
    });
    expectIssue(def, /warning.*selector button in the mobile layout/);
  });

  it('warns when a scrolling mobile screen has no page aspect', () => {
    const def = baseDef({
      screenLayout: { aspect: null, elements: [], mobile: { elements: [], scroll: true } },
    });
    expectIssue(def, /warning.*Scrolling needs a page aspect/);
  });
});

describe('triggers and winners', () => {
  it('checks watched zones/variables/phases and tag typos on trigger events', () => {
    const trig = (event: Record<string, unknown>) => baseDef({
      triggers: [{ id: 't1', name: 'Rule', event: event as never, condition: null, script: [] }],
    });
    expectIssue(trig({ kind: 'cardEnterZone', zoneId: 'z_gone', tag: null }), /error.*Watches a missing zone/);
    expectIssue(trig({ kind: 'varChanged', varId: 'v_gone' }), /error.*Watches a missing variable/);
    expectIssue(trig({ kind: 'phaseStart', phaseId: 'ph_gone' }), /error.*Watches a phase that no longer exists/);
    expectIssue(trig({ kind: 'cardEnterZone', zoneId: 'z1', tag: 'ghost-tag' }), /warning.*the rule never fires/);
  });

  it('warns that a stacked effectResolved rule can loop', () => {
    const def = baseDef({
      triggers: [{
        id: 't1', name: 'Echo', event: { kind: 'effectResolved' }, condition: null, script: [], stacked: true,
      }],
    });
    expectIssue(def, /warning.*loop until the stack cap/);
  });

  it('requires winner-by-variable to point at a per-player number', () => {
    const endWith = (winner: Record<string, unknown>) => baseDef({
      endConditions: [{ id: 'ec1', name: 'Done', condition: { kind: 'bool', value: false }, winner: winner as never }],
    });
    expectIssue(endWith({ kind: 'highestVar', varId: 'v_gone' }), /error.*Winner references a missing variable/);
    expectIssue(endWith({ kind: 'lowestVar', varId: 'v_glob' }), /error.*needs a per-player number variable/);
    expectNoIssue(endWith({ kind: 'highestVar', varId: 'v_num' }), /Winner/);
  });

  it('warns when the game has NO way to ever finish', () => {
    expectIssue(baseDef({ endConditions: [] }), /warning.*the game can never finish/);
    const endsByBlock = baseDef({
      endConditions: [],
      actions: [{
        id: 'a1', name: 'Play', target: { kind: 'none' }, legality: null,
        script: [{ kind: 'endGame', winner: { kind: 'draw' } }],
      }],
    });
    expectNoIssue(endsByBlock, /can never finish/);
  });
});

describe('script blocks', () => {
  const inSetup = (...setup: Block[]) => baseDef({ setup });

  it('flags a choice with no options', () => {
    expectIssue(
      inSetup({ kind: 'choose', who: null, choice: { kind: 'option', prompt: 'Pick', options: [] } }),
      /error.*Choice has no options/,
    );
  });

  it('checks deal destinations: existing AND per-player', () => {
    const deal = (toZoneId: string): Block => ({
      kind: 'deal', from: { zoneId: 'z1', owner: null }, toZoneId, count: { kind: 'num', value: 1 },
    });
    expectIssue(inSetup(deal('z_gone')), /error.*Deals to a zone that no longer exists/);
    expectIssue(inSetup(deal('z1')), /error.*needs a per-player destination zone/);
    expectNoIssue(inSetup(deal('z_hand')), /Deal/);
  });

  it('flags setVar/changeVar against vanished variables', () => {
    expectIssue(
      inSetup({ kind: 'setVar', varId: 'v_gone', target: null, value: { kind: 'num', value: 1 } }),
      /error.*Sets a variable that no longer exists/,
    );
    expectIssue(
      inSetup({ kind: 'changeVar', varId: 'v_gone', target: null, by: { kind: 'num', value: 1 } }),
      /error.*Changes a variable that no longer exists/,
    );
  });

  it('flags a draw block refilling from its own source', () => {
    expectIssue(
      inSetup({
        kind: 'draw', who: null, count: { kind: 'num', value: 1 },
        from: { zoneId: 'z1', owner: null }, refillFrom: { zoneId: 'z1', owner: null },
        to: { zoneId: 'z_hand', owner: null }, faceUp: null, tag: null,
      }),
      /error.*refills from its own source zone/,
    );
  });

  it('flags triggerAbilities against a vanished zone', () => {
    expectIssue(
      inSetup({ kind: 'triggerAbilities', card: { kind: 'stackTopCard' }, on: 'enterZone', zoneId: 'z_gone' }),
      /error.*enter-zone abilities for a zone that no longer exists/,
    );
  });
});
