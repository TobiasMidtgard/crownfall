/**
 * Pure helpers extracted from the editor tabs:
 *  - TypesTab.countExprRefs gates a destructive delete confirm — an
 *    undercount silently loses card assignments without warning;
 *  - RulesTab.eventBindings decides which $bindings the script editor
 *    offers per trigger event (docs/engine-semantics.md);
 *  - InfoTab's input sanitizers.
 */
import { describe, expect, it } from 'vitest';
import type { EventSpec } from '../../shared/types';
import { makeDef, pzone, vdef, zone, phaseDef } from '../../engine/testkit';
import { countExprRefs } from './TypesTab';
import { eventBindings, eventSummary } from './RulesTab';
import { clampPlayers, normalizeColor } from './InfoTab';

describe('countExprRefs (delete-confirm reference counts)', () => {
  const doc = {
    actions: [{
      legality: { kind: 'cardTypeIs', card: { kind: 'binding', name: '$card' }, typeId: 'ty1' },
      script: [{
        kind: 'if',
        cond: {
          kind: 'logic', op: 'and',
          left: { kind: 'cardTypeIs', card: { kind: 'binding', name: '$self' }, typeId: 'ty1' },
          right: { kind: 'cardTypeIs', card: { kind: 'binding', name: '$self' }, typeId: 'ty2' },
        },
        then: [], else: [],
      }],
    }],
  };

  it('deep-scans nested objects AND arrays for matching expr nodes', () => {
    expect(countExprRefs(doc, 'cardTypeIs', 'typeId', 'ty1')).toBe(2);
    expect(countExprRefs(doc, 'cardTypeIs', 'typeId', 'ty2')).toBe(1);
    expect(countExprRefs(doc, 'cardTypeIs', 'typeId', 'gone')).toBe(0);
    expect(countExprRefs(doc, 'cardHasTag', 'tagId', 'ty1')).toBe(0); // kind must match too
  });

  it('handles primitives and null without walking off a cliff', () => {
    expect(countExprRefs(null, 'cardTypeIs', 'typeId', 'x')).toBe(0);
    expect(countExprRefs('text', 'cardTypeIs', 'typeId', 'x')).toBe(0);
  });
});

describe('eventBindings (what the script editor offers per event)', () => {
  const def = makeDef({
    variables: [
      vdef('v_g', 'global', 'number', 0),
      vdef('v_p', 'perPlayer', 'number', 0),
      vdef('v_c', 'perCard', 'number', 0),
    ],
    zones: [zone('supply'), pzone('hand')],
    phases: [phaseDef('main', 'manual', [])],
  });

  it('card movement events expose the full card context', () => {
    for (const kind of ['cardEnterZone', 'cardLeaveZone'] as const) {
      expect(eventBindings(def, { kind, zoneId: null, tag: null }))
        .toEqual(['$card', '$fromZone', '$toZone', '$owner', '$tag']);
    }
  });

  it('varChanged narrows by the watched variable scope', () => {
    expect(eventBindings(def, { kind: 'varChanged', varId: 'v_g' })).toEqual([]);
    expect(eventBindings(def, { kind: 'varChanged', varId: 'v_p' })).toEqual(['$player']);
    expect(eventBindings(def, { kind: 'varChanged', varId: 'v_c' })).toEqual(['$card']);
    // ANY variable (or an unknown id): offer the union — over-offering beats hiding.
    expect(eventBindings(def, { kind: 'varChanged', varId: null })).toEqual(['$player', '$card']);
  });

  it('turn/phase events bind the acting player; zoneEmptied the zone', () => {
    expect(eventBindings(def, { kind: 'turnStart' })).toEqual(['$player']);
    expect(eventBindings(def, { kind: 'phaseEnd', phaseId: null })).toEqual(['$player']);
    expect(eventBindings(def, { kind: 'zoneEmptied', zoneId: null })).toEqual(['$zone', '$owner']);
    expect(eventBindings(def, { kind: 'effectResolved' })).toEqual(['$card', '$player']);
  });

  it('eventSummary names the bound phase/zone/variable when one is set', () => {
    expect(eventSummary(def, { kind: 'phaseStart', phaseId: 'main' })).toBe('A phase starts: main');
    expect(eventSummary(def, { kind: 'zoneEmptied', zoneId: 'supply' })).toBe('A zone becomes empty: supply');
    expect(eventSummary(def, { kind: 'varChanged', varId: 'v_p' })).toBe('A variable changes: v_p');
    expect(eventSummary(def, { kind: 'turnEnd' })).toBe('A turn ends');
    const ev: EventSpec = { kind: 'cardEnterZone', zoneId: 'gone', tag: null };
    expect(eventSummary(def, ev)).toBe('A card enters a zone'); // unknown id → bare label
  });
});

describe('InfoTab input sanitizers', () => {
  it('clampPlayers coerces raw input into a 1..8 integer', () => {
    expect(clampPlayers('5')).toBe(5);
    expect(clampPlayers('2.6')).toBe(3);
    expect(clampPlayers('0')).toBe(1);
    expect(clampPlayers('-3')).toBe(1);
    expect(clampPlayers('12')).toBe(8);
    expect(clampPlayers('')).toBe(1);
    expect(clampPlayers('abc')).toBe(1);
  });

  it('normalizeColor admits only #rrggbb, else the default violet', () => {
    expect(normalizeColor('#aabbcc')).toBe('#aabbcc');
    expect(normalizeColor('#AABB12')).toBe('#AABB12');
    expect(normalizeColor('#abc')).toBe('#7c5cff');
    expect(normalizeColor('red')).toBe('#7c5cff');
    expect(normalizeColor(undefined)).toBe('#7c5cff');
  });
});
