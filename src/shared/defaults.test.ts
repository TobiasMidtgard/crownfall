/**
 * Factory defaults: new games are born at the CURRENT schema version (migrate
 * is an identity on them, not a fixup), ids stay unique under bursts, and
 * deepClone's JSON semantics are pinned where the suite depends on them.
 */
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from './types';
import { deepClone, newCard, newGameDef, newTemplate, uid } from './defaults';
import { migrateGameDef } from './migrate';
import { validateGameDef } from './validate';
import { isStructurallySound } from '../storage/storage';

describe('newGameDef', () => {
  it('is born current: version stamped, vocabulary seeded, migrate is an identity', () => {
    const def = newGameDef('Fresh');
    expect(def.schemaVersion).toBe(SCHEMA_VERSION);
    expect(def.cardTypes).toEqual([]);
    expect(def.cardTags).toEqual([]);
    expect(def.filters).toEqual([]);
    expect(migrateGameDef(def)).toBe(def); // nothing to migrate — same reference back
  });

  it('wires its starting zones and deck together and passes every gate', () => {
    const def = newGameDef();
    expect(def.decks[0].initialZone).toBe(def.zones[0].id);
    expect(isStructurallySound(def)).toBe(true);
    expect(validateGameDef(def).filter((i) => i.severity === 'error')).toEqual([]);
  });
});

describe('uid', () => {
  it('never repeats within a same-millisecond burst (up to the counter span)', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) ids.add(uid('x'));
    expect(ids.size).toBe(1000);
  });

  it('keeps the readable prefix', () => {
    expect(uid('zone')).toMatch(/^zone_[0-9a-z]+$/);
  });
});

describe('newTemplate / newCard', () => {
  it('binds the starter text element to the name field', () => {
    const tpl = newTemplate();
    expect(tpl.fields).toHaveLength(1);
    expect(tpl.elements[0]).toMatchObject({ kind: 'text', bind: tpl.fields[0].id });
  });

  it('newCard seeds typed defaults for every template field', () => {
    const tpl = newTemplate();
    tpl.fields.push({ id: 'f_cost', name: 'Cost', type: 'number' });
    const card = newCard(tpl);
    expect(card.templateId).toBe(tpl.id);
    expect(card.fields[tpl.fields[0].id]).toBe('');
    expect(card.fields['f_cost']).toBe(0);
  });
});

describe('deepClone (JSON semantics, pinned)', () => {
  it('clones deeply with no shared references', () => {
    const def = newGameDef();
    const copy = deepClone(def);
    expect(copy).toEqual(def);
    expect(copy.zones).not.toBe(def.zones);
    expect(copy.zones[0]).not.toBe(def.zones[0]);
  });

  it('drops undefined-valued keys — presence checks change across a clone', () => {
    const copy = deepClone({ kept: 1, dropped: undefined } as Record<string, unknown>);
    expect(copy).toEqual({ kept: 1 });
    expect('dropped' in copy).toBe(false);
  });
});
