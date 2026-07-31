/**
 * Forge routing + permission predicates — extracted from ForgeApp so the
 * hash translation, route parse, and keeper gate stay testable without
 * mounting the React shell (whose import seeds the Dominion def).
 */
import { DOMINION_GAME_ID } from './seedDominion';

export type ForgePage =
  | { kind: 'home' }
  | { kind: 'edit'; id: string }
  | { kind: 'play'; id: string };

/** '#/edit/x' → '#/forge/edit/x', '#/' → '#/forge'; hall routes pass through. */
export function translate(hash: string): string {
  const raw = hash.replace(/^#\/?/, '');
  if (raw === '' || raw === '/') return '#/forge';
  if (/^(edit|play)\//.test(raw)) return `#/forge/${raw}`;
  return hash;
}

/** Path after '#/forge/' ('' | 'edit/<id>' | 'play/<id>') → the page to mount. */
export function parseForgeRoute(sub: string): ForgePage {
  const parts = sub.split('/').filter(Boolean);
  if (parts[0] === 'edit' && parts[1]) return { kind: 'edit', id: parts[1] };
  if (parts[0] === 'play' && parts[1]) return { kind: 'play', id: parts[1] };
  return { kind: 'home' };
}

/**
 * The hall's one permission rule: the SEEDED Dominion def — the table the
 * lobby actually plays — opens read-only for everyone but the keeper
 * (PRODUCT.md principle 4, the same gate as the mason tools).
 */
export function dominionReadOnly(page: ForgePage, keeper: boolean | undefined): boolean {
  return page.kind === 'edit' && page.id === DOMINION_GAME_ID && keeper !== true;
}

/** The hall's table wears its dress wherever it is played. */
export function dominionSkinned(page: ForgePage): boolean {
  return page.kind === 'play' && page.id === DOMINION_GAME_ID;
}
