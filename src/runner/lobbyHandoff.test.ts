import { beforeEach, describe, expect, it } from 'vitest';
import { clearLobbyHandoff, setLobbyHandoff, takeLobbyHandoff } from './lobbyHandoff';

const seats = [{ name: 'Alice', isAI: false }, { name: 'Bob', isAI: true }];
const kingdom = { cards: ['Cellar'], landscapes: [], prosperity: false };

describe('lobby handoff', () => {
  beforeEach(() => clearLobbyHandoff());

  it('hands the configured lobby to the matching game, exactly once', () => {
    setLobbyHandoff({ gameId: 'g1', seats, seed: 42, kingdom });
    const got = takeLobbyHandoff('g1');
    expect(got).toMatchObject({ gameId: 'g1', seed: 42, kingdom });
    expect(got?.seats).toEqual(seats);
    // Taken means gone: a later visit to the same route gets a normal lobby.
    expect(takeLobbyHandoff('g1')).toBeNull();
  });

  it('never applies to a different game', () => {
    setLobbyHandoff({ gameId: 'g1', seats, seed: 7, kingdom });
    expect(takeLobbyHandoff('g2')).toBeNull();
    // …and the mismatch does not consume it.
    expect(takeLobbyHandoff('g1')).not.toBeNull();
  });

  it('is null when nothing was armed', () => {
    expect(takeLobbyHandoff('g1')).toBeNull();
  });

  it('clear drops an unclaimed baton', () => {
    setLobbyHandoff({ gameId: 'g1', seats, seed: 7, kingdom });
    clearLobbyHandoff();
    expect(takeLobbyHandoff('g1')).toBeNull();
  });
});
