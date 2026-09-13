import { describe, expect, it } from 'vitest';
import type { GameState, Piece, RPSHand } from 'shared';
import { applyMove } from './combat.js';

function makeState(pieces: Piece[]): GameState {
  const map: Record<string, Piece> = {};
  for (const p of pieces) map[p.id] = p;
  return {
    roomCode: 'TEST',
    phase: 'playing',
    pieces: map,
    turn: 'red',
    setupDeadline: null,
    turnDeadline: null,
    tieBreak: null,
    readiness: { red: true, blue: true },
    winner: null,
    lastEvent: null,
    lastMove: null,
    resolvingUntil: null,
    sprungTrapTiles: [],
    rematchOffer: null,
  };
}

function soldier(id: string, team: 'red' | 'blue', hand: RPSHand, row: number, col: number): Piece {
  return { id, team, kind: 'soldier', hand, characterId: id, position: { row, col }, revealed: false, alive: true };
}

describe('applyMove: RPS soldier combat', () => {
  const decisive: Array<[RPSHand, RPSHand, 'attacker-wins' | 'defender-wins']> = [
    ['rock', 'scissors', 'attacker-wins'],
    ['scissors', 'paper', 'attacker-wins'],
    ['paper', 'rock', 'attacker-wins'],
    ['rock', 'paper', 'defender-wins'],
    ['paper', 'scissors', 'defender-wins'],
    ['scissors', 'rock', 'defender-wins'],
  ];

  for (const [attackerHand, defenderHand, outcome] of decisive) {
    it(`${attackerHand} vs ${defenderHand} -> ${outcome}`, () => {
      const attacker = soldier('a', 'red', attackerHand, 3, 3);
      const defender = soldier('d', 'blue', defenderHand, 3, 4);
      const state = makeState([attacker, defender]);

      const event = applyMove(state, attacker, { row: 3, col: 4 });

      expect(event).toEqual({ type: 'battle', attackerId: 'a', defenderId: 'd', outcome });
      expect(attacker.revealed).toBe(true);
      expect(defender.revealed).toBe(true);

      if (outcome === 'attacker-wins') {
        expect(attacker.alive).toBe(true);
        expect(attacker.position).toEqual({ row: 3, col: 4 });
        expect(defender.alive).toBe(false);
      } else {
        expect(attacker.alive).toBe(false);
        expect(attacker.position).toEqual({ row: 3, col: 3 });
        expect(defender.alive).toBe(true);
      }
    });
  }

  const ties: RPSHand[] = ['rock', 'paper', 'scissors'];
  for (const hand of ties) {
    it(`${hand} vs ${hand} -> starts a tie-break instead of resolving`, () => {
      const attacker = soldier('a', 'red', hand, 3, 3);
      const defender = soldier('d', 'blue', hand, 3, 4);
      const state = makeState([attacker, defender]);

      const event = applyMove(state, attacker, { row: 3, col: 4 });

      expect(event).toEqual({ type: 'tie-break-started', attackerId: 'a', defenderId: 'd' });
      // Neither piece has moved or died — combat is suspended until the tie-break resolves.
      expect(attacker.alive).toBe(true);
      expect(defender.alive).toBe(true);
      expect(attacker.position).toEqual({ row: 3, col: 3 });
      expect(defender.position).toEqual({ row: 3, col: 4 });
      // Both are revealed even though the clash itself is unresolved.
      expect(attacker.revealed).toBe(true);
      expect(defender.revealed).toBe(true);
    });
  }
});

describe('applyMove: trap and king', () => {
  const blueTrap = (): Piece => ({
    id: 'blue-trap', team: 'blue', kind: 'trap', hand: null,
    characterId: 'op_abbas', position: { row: 3, col: 4 }, revealed: false, alive: true,
  });

  it('attacking a trap kills only the attacker — the trap survives, still disguised', () => {
    const attacker = soldier('a', 'red', 'rock', 3, 3);
    const trap = blueTrap();
    const state = makeState([attacker, trap]);

    const event = applyMove(state, attacker, { row: 3, col: 4 });

    expect(event).toEqual({ type: 'trap-triggered', attackerId: 'a', trapId: 'blue-trap' });
    expect(attacker.alive).toBe(false);
    expect(attacker.revealed).toBe(true);
    expect(trap.alive).toBe(true);
    expect(trap.position).toEqual({ row: 3, col: 4 });
    // The one fight that does not expose the defender: view.ts gates `kind` on this flag, so
    // leaving it false is what keeps the trap looking like an ordinary disguised soldier.
    expect(trap.revealed).toBe(false);
    // ...but the tile is remembered, so the bot doesn't walk into it forever (see bot.ts).
    expect(state.sprungTrapTiles).toEqual([{ row: 3, col: 4 }]);
  });

  it('the same trap can be sprung again by a second soldier', () => {
    const first = soldier('a', 'red', 'rock', 3, 3);
    const second = soldier('b', 'red', 'paper', 2, 4);
    const trap = blueTrap();
    const state = makeState([first, second, trap]);

    applyMove(state, first, { row: 3, col: 4 });
    const event = applyMove(state, second, { row: 3, col: 4 });

    expect(event).toEqual({ type: 'trap-triggered', attackerId: 'b', trapId: 'blue-trap' });
    expect(second.alive).toBe(false);
    expect(trap.alive).toBe(true);
    expect(trap.revealed).toBe(false);
    // Recorded once, not once per victim.
    expect(state.sprungTrapTiles).toEqual([{ row: 3, col: 4 }]);
  });

  it('moving onto the enemy king decides the game, but leaves ending it to the room', () => {
    const attacker = soldier('a', 'red', 'rock', 3, 3);
    const king: Piece = {
      id: 'blue-king', team: 'blue', kind: 'king', hand: null,
      characterId: 'co_bibi', position: { row: 3, col: 4 }, revealed: false, alive: true,
    };
    const state = makeState([attacker, king]);

    const event = applyMove(state, attacker, { row: 3, col: 4 });

    expect(event).toEqual({ type: 'king-captured', winner: 'red', attackerId: 'a' });
    expect(state.winner).toBe('red');
    expect(king.alive).toBe(false);
    expect(attacker.position).toEqual({ row: 3, col: 4 });
    // Still 'playing': Room holds the phase for KING_CAPTURE_SEQUENCE_MS so the winning soldier's
    // jump onto the tile plays before the result screen replaces the board.
    expect(state.phase).toBe('playing');
  });

  it('capturing the king lifts the fog off the whole board', () => {
    const attacker = soldier('a', 'red', 'rock', 3, 3);
    const special = (id: string, team: 'red' | 'blue', kind: 'king' | 'trap', col: number): Piece => ({
      id, team, kind, hand: null,
      characterId: 'x', position: { row: 5, col }, revealed: false, alive: true,
    });
    const blueKing: Piece = { ...special('blue-king', 'blue', 'king', 4), position: { row: 3, col: 4 } };
    const redKing = special('red-king', 'red', 'king', 0);
    const redTrap = special('red-trap', 'red', 'trap', 1);
    const blueTrap = special('blue-trap', 'blue', 'trap', 2);
    const bystander = soldier('b', 'blue', 'paper', 0, 6);
    const state = makeState([attacker, blueKing, redKing, redTrap, blueTrap, bystander]);

    applyMove(state, attacker, { row: 3, col: 4 });

    // The match is decided, so everything comes out: both Kings, both Traps, and every soldier's
    // weapon — including one that never fought.
    for (const p of [blueKing, redKing, redTrap, blueTrap, bystander]) expect(p.revealed).toBe(true);
  });

  it('a mid-game fight leaves everyone else hidden', () => {
    const attacker = soldier('a', 'red', 'rock', 3, 3);
    const defender = soldier('d', 'blue', 'scissors', 3, 4);
    const king: Piece = {
      id: 'blue-king', team: 'blue', kind: 'king', hand: null,
      characterId: 'x', position: { row: 5, col: 0 }, revealed: false, alive: true,
    };
    const trap: Piece = { ...king, id: 'blue-trap', kind: 'trap', position: { row: 5, col: 1 } };
    const state = makeState([attacker, defender, king, trap]);

    applyMove(state, attacker, { row: 3, col: 4 });

    expect(king.revealed).toBe(false);
    expect(trap.revealed).toBe(false);
    // Only the two who actually fought.
    expect(attacker.revealed).toBe(true);
    expect(defender.revealed).toBe(true);
  });

  it('a free move onto an empty tile does not reveal the mover — only a 1:1 fight does', () => {
    const attacker = soldier('a', 'red', 'rock', 3, 3);
    const state = makeState([attacker]);

    const event = applyMove(state, attacker, { row: 3, col: 4 });

    expect(event).toBeNull();
    expect(attacker.position).toEqual({ row: 3, col: 4 });
    expect(attacker.revealed).toBe(false);
  });
});
