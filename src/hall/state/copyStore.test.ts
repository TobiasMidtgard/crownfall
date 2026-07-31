/**
 * Keeper copy store (the non-React half of copy.tsx): override round-trips,
 * the emptying-reverts-to-default contract, whole-store reset, persistence at
 * the original hall's key, and edit mode surviving a DOM-less environment.
 */
import { describe, expect, it } from 'vitest';

const local = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => { local.set(k, String(v)); },
    removeItem: (k: string) => { local.delete(k); },
    clear: () => local.clear(),
    key: (i: number) => [...local.keys()][i] ?? null,
    get length() { return local.size; },
  } as Storage,
};

const KEY = 'crownfall.copy';
// Pre-seeded override, as the original editor.js wrote it.
local.set(KEY, JSON.stringify({ 'landing.title': 'The Old Words' }));

const copy = await import('./copy');

describe('copy store', () => {
  it('seeds from the stored overrides and falls back where none exists', () => {
    expect(copy.copyText('landing.title', 'Crownfall')).toBe('The Old Words');
    expect(copy.copyText('landing.motto', 'Ceremony over decoration')).toBe('Ceremony over decoration');
  });

  it('a blank override never wins: whitespace reads as the default', () => {
    copy.setCopy('landing.motto', '   ');
    expect(copy.copyText('landing.motto', 'Ceremony over decoration')).toBe('Ceremony over decoration');
  });

  it('setCopy round-trips and persists at the original key', () => {
    copy.setCopy('landing.motto', 'New words');
    expect(copy.copyText('landing.motto', 'fallback')).toBe('New words');
    expect(JSON.parse(local.get(KEY)!)).toMatchObject({ 'landing.motto': 'New words' });
  });

  it('emptying (or null) DELETES the override — the default is never stored', () => {
    copy.setCopy('landing.motto', '');
    expect(copy.copyText('landing.motto', 'fallback')).toBe('fallback');
    expect('landing.motto' in (JSON.parse(local.get(KEY)!) as object)).toBe(false);
    copy.setCopy('landing.title', null);
    expect(copy.copyText('landing.title', 'Crownfall')).toBe('Crownfall');
  });

  it('resetCopy clears every override at once', () => {
    copy.setCopy('a', 'x');
    copy.setCopy('b', 'y');
    copy.resetCopy();
    expect(copy.copyText('a', 'da')).toBe('da');
    expect(copy.copyText('b', 'db')).toBe('db');
    expect(JSON.parse(local.get(KEY)!)).toEqual({});
  });

  it('edit mode toggles without a document (node), not just in the browser', () => {
    expect(copy.isEditMode()).toBe(false);
    expect(() => copy.setEditMode(true)).not.toThrow();
    expect(copy.isEditMode()).toBe(true);
    copy.setEditMode(false);
    expect(copy.isEditMode()).toBe(false);
  });
});
