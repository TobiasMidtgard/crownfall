/**
 * The pre-game lobby's supply configuration, in one place: which kingdom
 * cards, which landscapes, and whether the Prosperity basics ride along —
 * plus the def the table actually runs once those choices are applied.
 *
 * Extracted from PlayPage so the Forge's editor can host the SAME lobby it
 * ships to players (the editor's Lobby panel), rather than a second, drifting
 * copy of the picker wiring. Both surfaces call `useKingdomSetup(def)` and
 * hand `picker` straight to SetupScreen.
 *
 * Defs that don't support kingdom swapping get `picker: null` (SetupScreen
 * then shows no supply section) and `runDef === def`.
 */
import { useMemo, useState } from 'react';
import type { GameDef } from '../shared/types';
import { KINGDOM_SETS } from '../shared/kingdoms';
import {
  activeKingdomCards, kingdomCatalog, landscapeCatalog, pickKingdom, pickLandscapes,
  supportsKingdomPicking, supportsProsperityBasics, withProsperityBasics,
} from '../forge/dominionGame';
import type { KingdomPicker } from './SetupScreen';

/** How many piles a kingdom takes (the preset sets are the source of truth). */
export const KINGDOM_SIZE = 10;

/** Most landscapes one table takes (the official deal: 2). */
const LANDSCAPE_MAX = 2;

/** The lobby's supply choices, as picked so far. */
export interface KingdomChoice {
  /** null = the def's own kingdom, untouched. */
  cards: string[] | null;
  landscapes: string[];
  prosperity: boolean;
}

export interface KingdomSetup {
  /** Ready for SetupScreen's `kingdom` prop; null when the def can't swap. */
  picker: KingdomPicker | null;
  /** The def to run: `def` with every choice above applied (undefined in, undefined out). */
  runDef: GameDef | undefined;
  /** The raw choices — for handing a configured lobby to another surface. */
  choice: KingdomChoice;
}

export function useKingdomSetup(def: GameDef | undefined): KingdomSetup {
  const kingdomable = useMemo(() => (def ? supportsKingdomPicking(def) : false), [def]);
  const [cards, setCards] = useState<string[] | null>(null); // null = def's own
  const prosperityAble = useMemo(() => (def ? supportsProsperityBasics(def) : false), [def]);
  const [prosperity, setProsperity] = useState(false);
  // The landscape sideboard (Events / Landmarks) — dormant until a registered
  // expansion actually ships landscape cards.
  const landCatalog = useMemo(
    () => (def && kingdomable ? landscapeCatalog(def) : []),
    [def, kingdomable],
  );
  const [landscapes, setLandscapes] = useState<string[]>([]);

  const picker = useMemo<KingdomPicker | null>(() => {
    if (!def || !kingdomable) return null;
    return {
      catalog: kingdomCatalog(def),
      sets: KINGDOM_SETS,
      size: KINGDOM_SIZE,
      value: cards ?? activeKingdomCards(def),
      onChange: setCards,
      prosperity: prosperityAble ? { value: prosperity, onChange: setProsperity } : null,
      landscapes: landCatalog.length > 0
        ? { catalog: landCatalog, value: landscapes, onChange: setLandscapes, max: LANDSCAPE_MAX }
        : null,
    };
  }, [def, kingdomable, cards, prosperityAble, prosperity, landCatalog, landscapes]);

  const runDef = useMemo(
    () => (def ? applyKingdomChoice(def, { cards, landscapes, prosperity }) : undefined),
    [def, cards, landscapes, prosperity],
  );

  return { picker, runDef, choice: { cards, landscapes, prosperity } };
}

/**
 * Apply a lobby's supply choices to a def: the chosen kingdom first, then the
 * landscape sideboard, then the Prosperity basics (order matters — see the
 * transforms). Every step is individually guarded: a name the keeper has since
 * deleted falls back rather than breaking the table.
 */
export function applyKingdomChoice(def: GameDef, choice: KingdomChoice): GameDef {
  if (!supportsKingdomPicking(def)) return def;
  let out = def;
  if (choice.cards !== null) {
    const active = activeKingdomCards(def);
    const same = active.length === choice.cards.length
      && choice.cards.every((n) => active.includes(n));
    try {
      if (!same) out = pickKingdom(out, choice.cards);
    } catch {
      out = def; // an unknown name (keeper deleted a card) — fall back
    }
  }
  if (choice.landscapes.length > 0) {
    try {
      out = pickLandscapes(out, choice.landscapes);
    } catch {
      // a deleted landscape — play without the sideboard
    }
  }
  if (choice.prosperity && supportsProsperityBasics(def)) out = withProsperityBasics(out, true);
  return out;
}
