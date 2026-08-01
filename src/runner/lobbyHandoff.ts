/**
 * A configured lobby, handed from one surface to another in module memory.
 *
 * The Forge's editor hosts the real pre-game lobby (seats, seed, kingdom); its
 * Start button navigates to the play route, and the table has to come up with
 * exactly what the keeper configured rather than a fresh default lobby. This
 * is that one-shot baton: written on Start, taken (and cleared) by PlayPage on
 * mount, so a later visit to the same route gets the normal lobby again.
 *
 * Module memory, deliberately: the handoff is meaningless across a reload and
 * must never outlive the navigation that carries it.
 */
import type { SeatSetup } from './session';
import type { KingdomChoice } from './kingdomSetup';

export interface LobbyHandoff {
  /** Guards against a stale baton being applied to a different game. */
  gameId: string;
  seats: SeatSetup[];
  seed: number;
  kingdom: KingdomChoice;
}

let pending: LobbyHandoff | null = null;

/** Arm the baton — overwrites any unclaimed one. */
export function setLobbyHandoff(h: LobbyHandoff): void {
  pending = h;
}

/** Take the baton for `gameId`, clearing it. Null when there is none. */
export function takeLobbyHandoff(gameId: string): LobbyHandoff | null {
  if (pending === null || pending.gameId !== gameId) return null;
  const out = pending;
  pending = null;
  return out;
}

/** Drop any unclaimed baton (leaving the editor's lobby without starting). */
export function clearLobbyHandoff(): void {
  pending = null;
}
