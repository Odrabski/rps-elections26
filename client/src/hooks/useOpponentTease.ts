import { useEffect, useRef, useState } from 'react';
import type { ClientPieceView, Team } from 'shared';
import { randomTease } from '../data/teases';

export interface TeaseState {
  pieceId: string;
  text: string;
}

const IDLE_INTERVAL_MS = 8000;
const DISPLAY_MS = 2300;

interface UseOpponentTeaseParams {
  /** Whether the tease scheduler should be running at all (true throughout 'playing', false
   * once the game is over or the screen unmounts). */
  active: boolean;
  myTurn: boolean;
  opponentPieces: ClientPieceView[];
  opponentTeam: Team;
}

/**
 * Ambient board flavor: every 8 seconds of "idle" — my own turn, for as long as I haven't moved
 * yet — a random living opponent piece pops a short political one-liner in a speech bubble for a
 * flat 2.3s, regardless of how long the line actually is. Purely cosmetic and client-local — not
 * synced with the opponent's client, never touches game state.
 *
 * The idle clock is anchored to `myTurn` itself (an effect keyed on it), not a wall clock that
 * happens to also check whose turn it is — so it starts fresh at 0 the instant a turn actually
 * begins, and stops (clearing anything showing) the instant it ends, rather than carrying over
 * whatever was left of a stale interval from before the turn changed.
 */
export function useOpponentTease({ active, myTurn, opponentPieces, opponentTeam }: UseOpponentTeaseParams): TeaseState | null {
  const [tease, setTease] = useState<TeaseState | null>(null);

  const opponentPiecesRef = useRef(opponentPieces);
  opponentPiecesRef.current = opponentPieces;
  const opponentTeamRef = useRef(opponentTeam);
  opponentTeamRef.current = opponentTeam;

  useEffect(() => {
    if (!active || !myTurn) {
      setTease(null);
      return;
    }

    let cancelled = false;
    let idleTimer: ReturnType<typeof setTimeout>;
    let clearTimer: ReturnType<typeof setTimeout>;

    const fire = () => {
      if (cancelled) return;
      const pieces = opponentPiecesRef.current;
      if (pieces.length > 0) {
        const piece = pieces[Math.floor(Math.random() * pieces.length)];
        const text = randomTease(opponentTeamRef.current);
        setTease({ pieceId: piece.id, text });
        clearTimer = setTimeout(() => {
          if (!cancelled) setTease(null);
        }, DISPLAY_MS);
      }
      idleTimer = setTimeout(fire, IDLE_INTERVAL_MS);
    };

    idleTimer = setTimeout(fire, IDLE_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearTimeout(idleTimer);
      clearTimeout(clearTimer);
    };
  }, [active, myTurn]);

  return tease;
}
