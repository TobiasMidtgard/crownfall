/**
 * Lobby panel — the REAL pre-game lobby, inside the editor.
 *
 * Same component players get on the play route (SetupScreen) fed by the same
 * wiring (useKingdomSetup), so what the keeper configures here is what a
 * player sees: seat count, names, Human/AI, the seed, and — for defs whose
 * setup swaps supply piles — the kingdom picker, landscapes and Prosperity
 * basics. Two things it deliberately does NOT offer: online host/join (that
 * needs the play page's net wiring) and, of course, editing the def.
 *
 * Start hands the configured lobby to the play route through a one-shot baton
 * (lobbyHandoff) and navigates there, so the table opens on exactly these
 * choices rather than a second, empty lobby. The draft is flushed to storage
 * first — the play route loads the STORED def, so an unsaved edit would
 * otherwise be invisible at the table.
 *
 * Validation errors block Start here exactly as they do for players; the panel
 * is the honest answer to "would this game actually launch?".
 */
import { useEffect, useMemo, useRef } from 'react';
import type { GameDef } from '../../shared/types';
import { validateGameDef } from '../../shared/validate';
import { SetupScreen } from '../../runner/SetupScreen';
import { useKingdomSetup } from '../../runner/kingdomSetup';
import { clearLobbyHandoff, setLobbyHandoff } from '../../runner/lobbyHandoff';

export function LobbyTab({ def, navigate, onBeforeStart }: {
  def: GameDef;
  navigate: (hash: string) => void;
  /** Flush the draft to storage — the play route reads the stored def. */
  onBeforeStart: () => void;
}) {
  const issues = useMemo(() => validateGameDef(def), [def]);
  const { picker, choice } = useKingdomSetup(def);

  // Closing the panel (or leaving the editor) WITHOUT starting must not leave
  // a baton armed for some later, unrelated visit to the play route. Starting
  // also unmounts this panel — and that unmount commits before the play
  // route's claim effect runs — so the started flag has to spare the baton.
  const started = useRef(false);
  useEffect(() => () => {
    if (!started.current) clearLobbyHandoff();
  }, []);

  return (
    <div className="ed-lobby">
      <p className="faint ed-lobby-note">
        The lobby your players see. Set the table here, then launch — the game
        opens with exactly these choices.
      </p>
      <SetupScreen
        def={def}
        issues={issues}
        navigate={navigate}
        onStart={(seats, seed) => {
          onBeforeStart();
          started.current = true;
          setLobbyHandoff({ gameId: def.meta.id, seats, seed, kingdom: choice });
          navigate(`#/play/${def.meta.id}`);
        }}
        kingdom={picker}
      />
    </div>
  );
}
