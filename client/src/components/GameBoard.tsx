import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ClientGameView, ClientPieceView, GameEvent, Position, RPSHand, Team } from 'shared';
import { BOARD_COLS, BOARD_ROWS, TURN_SECONDS } from 'shared';
import { TEAM_THEME } from '../data/theme';
import { gameSeed } from '../data/characterAssets';
import { play, prefetchClip } from '../utils/sfx';
import { useOpponentTease } from '../hooks/useOpponentTease';
import { CountdownRing } from './CountdownRing';
import { ExitButton } from './ExitButton';
import { ExitConfirmDialog } from './ExitConfirmDialog';
import { HowToPlayButton } from './HowToPlayButton';
import { ScoreHeader } from './ScoreHeader';
import { CombatOverlay } from './CombatOverlay';
import { FIGHT_SEQUENCE_MS, TIE_SEQUENCE_MS } from './FightSequence';
import { TieBreakPanel } from './TieBreakPanel';
import {
  BoardGrid,
  TRAP_SEQUENCE_MS,
  CLASH_REVEAL_DELAY_MS,
  CLASH_DISSOLVE_MS,
  CLASH_JUMP_MS,
  type TrapEventInfo,
  type ClashEventInfo,
  type KingCaptureEventInfo,
} from './BoardGrid';
import './GameBoard.css';

/** How long the Turn pill holds. The match-start cue under it runs 2.40s and now outlives it,
 *  which is fine — the pill is an announcement, not a progress bar for the sound. */
const TURN_PILL_MS = 1500;

/** What the Turn pill says. The other side is "הצד השני" rather than its bloc name: the pill is
 *  addressed to you, and the board's own ring already carries which colour is up. */
const PILL_TEXT = {
  startYours: 'המשחק מתחיל - התור שלך',
  yours: 'התור שלך',
} as const;

/** The other side is named rather than called "הצד השני": the pill is coloured in whoever's turn it
 *  is, and a colour with a name on it is easier to read than a colour alone. */
const theirTurn = (opponent: Team) => `תור ${TEAM_THEME[opponent].label}`;

/** How long a correction stays up — the same beat the setup screen gives its own warning. */
const WARNING_MS = 2600;

/** Why a tap did nothing. Both are rooted for the whole match. */
const WARNING_TEXT = {
  king: 'לא ניתן להזיז את המלך',
  trap: 'אי אפשר להזיז את המלכודת',
} as const;

/** Map key for a board tile — positions are plain objects, so they can't be keyed on directly. */
function tileKey(p: Position): string {
  return `${p.row},${p.col}`;
}

interface GameBoardProps {
  view: ClientGameView;
  team: Team;
  onMove: (pieceId: string, to: Position) => void;
  onTiePick: (hand: RPSHand, round: number) => void;
  /** A server rejection to flash over the board. Keyed, so two identical ones read as two. */
  notice?: { text: string; key: number } | null;
  onExit: () => void;
}

export function GameBoard({ view, team, onMove, onTiePick, onExit, notice }: GameBoardProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeEvent, setActiveEvent] = useState<GameEvent | null>(null);
  const [trapEvent, setTrapEvent] = useState<TrapEventInfo | null>(null);
  const [clashEvent, setClashEvent] = useState<ClashEventInfo | null>(null);
  // Every combatant's data as of the *previous* render — a 'battle' event's own broadcast already
  // has the outcome applied (loser dead, winner relocated), so this is the only place left to
  // read what the board looked like the instant before the fight.
  const prevPiecesRef = useRef<Map<string, ClientPieceView>>(new Map());
  // Mirrors clashEvent for the effect below to read without needing it as a dependency (that
  // effect is keyed on activeEvent instead, since it only cares about a cinematic ending).
  const clashEventRef = useRef<ClashEventInfo | null>(null);
  clashEventRef.current = clashEvent;
  // The event to reveal once a *fresh* clash's jump-into-the-cloud finishes — null once consumed.
  const pendingCinematicRef = useRef<GameEvent | null>(null);
  // True for the whole gap between queuing a fresh clash's cinematic and it actually appearing
  // (the jump + cloud-preview beat, CLASH_REVEAL_DELAY_MS) — a tie's weapon picker must stay
  // hidden through that gap too, not just while the cinematic itself (activeEvent) is showing,
  // or it would pop up early, overlapping the on-board jump/cloud animation.
  const [cinematicPending, setCinematicPending] = useState(false);
  const [confirmingExit, setConfirmingExit] = useState(false);
  const fanfareTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  useEffect(() => {
    const timers = fanfareTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const seed = gameSeed(view);
  const myTurn = view.turn === team && !view.tieBreak;
  // Mirrors the server's own move guard (see validateMove): holding the turn isn't enough while
  // a battle/trap is still resolving — `turn` flips the moment combat starts, so without this
  // the board stays clickable for the whole length of the fight cinematic.
  // `activeEvent`/`cinematicPending` cover the same window locally, so the board locks on the
  // very frame the fight starts rather than waiting for the next broadcast to arrive.
  // `clashEvent` outlives `activeEvent` by the cloud's dissolve beat. Without it there's a window
  // where the cinematic is gone but the cloud is still on the board and a click would be accepted
  // — which then reuses the stale clash and dissolves the old tile to the wrong piece.
  const resolving =
    (view.resolvingUntil !== null && Date.now() < view.resolvingUntil) ||
    activeEvent !== null ||
    clashEvent !== null ||
    cinematicPending;
  const canMove = myTurn && !resolving;

  // `resolving` is compared against Date.now() while rendering, and nothing else is scheduled for
  // the instant the server's lock expires — so the board could stay unclickable past it until some
  // unrelated re-render happened to come along. This is that scheduled render.
  const [, tick] = useState(0);
  useEffect(() => {
    if (view.resolvingUntil === null) return;
    const ms = view.resolvingUntil - Date.now();
    if (ms <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), ms + 20);
    return () => clearTimeout(t);
  }, [view.resolvingUntil]);

  /**
   * The Turn pill: a short announcement over the board, at the two moments a turn actually begins.
   *
   * Carries a key alongside the text because the same words repeat — two fights in a row can both
   * end with "התור שלך", and setting identical state would not re-render, so the hide timer below
   * would never restart and the second pill would inherit the first one's remaining time.
   */
  const [turnPill, setTurnPill] = useState<{ text: string; key: number; forTeam: Team | null } | null>(() =>
    // Keyed to a board that has had no move yet rather than to this component mounting: it also
    // mounts on a mid-game rejoin, where announcing the start again would be wrong.
    view.lastMove === null
      ? {
          text:
            view.turn === team
              ? PILL_TEXT.startYours
              : `המשחק מתחיל - ${theirTurn(team === 'red' ? 'blue' : 'red')}`,
          key: 0,
          forTeam: view.turn,
        }
      : null,
  );
  const announcedStart = useRef(false);
  const wasResolving = useRef(resolving);

  // The match-start cue, once. The ref guards the *sound* only — gating a whole effect on one made
  // the old pill stay on screen forever, since StrictMode's run → cleanup → re-run cleared the hide
  // timer and then returned early instead of replacing it.
  useEffect(() => {
    if (announcedStart.current || view.lastMove !== null) return;
    announcedStart.current = true;
    play('setup.begin');
  }, [view.lastMove]);

  // Warms all three result clips the moment a match actually begins — minutes, in the typical case,
  // before any could be needed. Every match reaches 'playing' exactly once (this component's own
  // mount), unlike the king-capture reveal specifically, which is only one of several ways a match
  // can end — prefetching here rather than there covers a no-moves-left or a resignation too, not
  // just a captured king. Whichever ones the match doesn't end up needing just sit decoded and
  // unused; all three together are a few hundred KB, a cost worth paying once per match for the
  // result screen's own track to start the instant it mounts (see GameOverScreen) instead of
  // waiting on a fetch.
  useEffect(() => {
    prefetchClip('loop.win');
    prefetchClip('loop.win2');
    prefetchClip('loop.lose');
  }, []);

  useEffect(() => {
    // `resolving` is already exactly "a fight, tie-break or trap is playing out", so its falling
    // edge is the moment combat finished and the next turn's clock started. Ordinary moves never
    // set it, which is what keeps the pill an event rather than a flicker every few seconds.
    if (wasResolving.current && !resolving && view.phase === 'playing') {
      setTurnPill((prev) => ({
        text: view.turn === team ? PILL_TEXT.yours : theirTurn(team === 'red' ? 'blue' : 'red'),
        key: (prev?.key ?? 0) + 1,
        forTeam: view.turn,
      }));
    }
    wasResolving.current = resolving;
  }, [resolving, view.phase, view.turn, team]);

  /**
   * Corrections — "that piece cannot move", or a rejection the server sent back.
   *
   * Deliberately not the turn pill: that announces whose turn it is, and a refusal is a different
   * kind of message. This is the board's counterpart to the setup screen's own warning, which
   * already teaches the player what a red-edged banner in the middle of the board means.
   */
  /** A king capture in progress: the attacker jumps to the King's tile, the King dissolves, and
   *  the attacker poses for victory while the rest of the losing team fades. */
  const [kingCaptureEvent, setKingCaptureEvent] = useState<KingCaptureEventInfo | null>(null);

  const [warning, setWarning] = useState<{ text: string; key: number } | null>(null);
  const warn = (text: string) => setWarning((prev) => ({ text, key: (prev?.key ?? 0) + 1 }));

  const shownNoticeKey = useRef<number | null>(null);
  useEffect(() => {
    if (!notice || shownNoticeKey.current === notice.key) return;
    shownNoticeKey.current = notice.key;
    // Without this the message was translated and dropped, and a refused move just looked like a
    // control that didn't work.
    warn(notice.text);
  }, [notice]);

  useEffect(() => {
    if (!warning) return;
    const t = setTimeout(() => setWarning(null), WARNING_MS);
    return () => clearTimeout(t);
  }, [warning]);

  useEffect(() => {
    if (!turnPill) return;
    const t = setTimeout(() => setTurnPill(null), TURN_PILL_MS);
    return () => clearTimeout(t);
  }, [turnPill]);
  /**
   * Your own move, shown before the server has confirmed it.
   *
   * Every change to the board otherwise arrives through `setView`, so tapping a tile bought a full
   * network round-trip of nothing happening — on a phone that is most of what "laggy" means here.
   * Only ever set for a move onto an *empty* tile: a move into an occupied one starts combat, and
   * guessing at a fight's outcome is a different and much worse idea. That is the same distinction
   * `handleTileClick` already draws when it decides whether to play the move sound locally.
   *
   * Cleared by the next broadcast whatever it says, so there is nothing to roll back: a confirmed
   * move is already at the destination, and a rejected one simply is not.
   */
  const [pendingMove, setPendingMove] = useState<{ id: string; to: Position } | null>(null);
  useEffect(() => setPendingMove(null), [view]);
  useEffect(() => {
    if (notice) setPendingMove(null);
  }, [notice]);

  const alivePieces = useMemo(() => {
    const alive = view.pieces.filter((p) => p.alive);
    if (!pendingMove) return alive;
    return alive.map((p) => (p.id === pendingMove.id ? { ...p, position: pendingMove.to } : p));
  }, [view.pieces, pendingMove]);
  /**
   * Occupancy indexed by tile. `getPieceAt` below is called once per cell while the board renders,
   * so doing it as a linear scan meant ~42 passes over every living piece per render — built once
   * here instead, and rebuilt only when the pieces actually change.
   */
  const pieceByTile = useMemo(() => {
    const map = new Map<string, ClientPieceView>();
    for (const p of alivePieces) map.set(tileKey(p.position), p);
    return map;
  }, [alivePieces]);
  /**
   * The score badges must not give the fight away. The server marks the loser dead in the very
   * same broadcast that starts the cinematic, so a live count dropped the instant a clash began —
   * telling you who lost a full ten seconds before the reveal did. Anyone caught up in a sequence
   * that's still playing out keeps counting until it finishes.
   */
  const scorePieces = useMemo(() => {
    const inFlight = new Set<string>();
    if (clashEvent) {
      inFlight.add(clashEvent.attacker.id);
      inFlight.add(clashEvent.defender.id);
    }
    // Only the attacker: the trap survives being sprung, so it never leaves the count in the
    // first place and has nothing to hold back.
    if (trapEvent) inFlight.add(trapEvent.attacker.id);
    if (inFlight.size === 0) return view.pieces;
    return view.pieces.map((p) => (inFlight.has(p.id) && !p.alive ? { ...p, alive: true } : p));
  }, [view.pieces, clashEvent, trapEvent]);
  const selected = alivePieces.find((p) => p.id === selectedId) ?? null;
  const opponentTeam: Team = team === 'red' ? 'blue' : 'red';
  // Only ordinary soldiers get a tease bubble — a king or trap "talking" would look wrong. An
  // opponent piece's `kind` is fog-of-war-hidden (undefined) until it's actually revealed in
  // combat, at which point it's indistinguishable from a soldier's own disguise anyway, so
  // "undefined" is included here too — only a *confirmed* revealed king/trap is excluded.
  const opponentSoldiers = useMemo(
    () => alivePieces.filter((p) => p.team === opponentTeam && p.kind !== 'king' && p.kind !== 'trap'),
    [alivePieces, opponentTeam],
  );
  const tease = useOpponentTease({ active: true, myTurn: canMove, opponentPieces: opponentSoldiers, opponentTeam });

  useEffect(() => {
    setSelectedId(null);
  }, [view.turn, view.tieBreak]);

  /**
   * Whether the weapon picker is actually on screen — the same condition it renders under, hoisted
   * so the sound can key off it.
   *
   * It used to sound the moment `view.tieBreak` arrived, which is the server's broadcast at the
   * *start* of the clash: a whole fight sequence before the player sees any tie, and an audible
   * spoiler of the outcome. Keyed to the panel appearing instead, and it still fires once per
   * round, since a repeat tie hides the panel behind its own cinematic and brings it back.
   */
  const tiePanelVisible = view.tieBreak !== null && !activeEvent && !cinematicPending;
  const hadTiePanel = useRef(false);
  useEffect(() => {
    if (tiePanelVisible && !hadTiePanel.current) play('fight.tie');
    hadTiePanel.current = tiePanelVisible;
  }, [tiePanelVisible]);

  // Detecting a new event and reacting to it *synchronously during render* (React's documented
  // "adjusting state when a prop changes" pattern), rather than in a useEffect, matters here: an
  // effect only runs after the render that already shows the new (already-mutated) piece data has
  // committed — e.g. the attacker/trap already `alive: false` — so for one paintable frame the
  // board would show them missing before the override effect caught up and brought them back.
  // Setting state during render instead makes React redo the render before it ever commits.
  const eventKey = JSON.stringify(view.lastEvent);
  const [handledEventKey, setHandledEventKey] = useState<string | null>(null);
  if (eventKey !== handledEventKey) {
    setHandledEventKey(eventKey);
    const event = view.lastEvent;

    if (event?.type === 'king-captured') {
      play('king.captured');
      const loser: Team = event.winner === 'red' ? 'blue' : 'red';
      // Crown/fanfare plays at the victory pose moment: the King has finished dissolving and the
      // attacker's ordinary move onto the tile has landed (CLASH_JUMP_MS, matching every other
      // regular move's duration).
      const crown = setTimeout(() => {
        fanfareTimersRef.current.delete(crown);
        play('king.crown');
      }, CLASH_JUMP_MS);
      fanfareTimersRef.current.add(crown);

      const attacker = view.pieces.find((p) => p.id === event.attackerId);
      const king = view.pieces.find((p) => p.team === loser && p.kind === 'king' && !p.alive);
      if (attacker && king) {
        setKingCaptureEvent({
          attacker,
          king: { ...king, alive: true },
          fadingTeam: loser,
        });
      }
    }

    if (event?.type === 'trap-triggered') {
      // Both are looked up from *last render's* snapshot instead of this one: the server reveals
      // the trap's true kind and marks the attacker `revealed` in this same broadcast, but the
      // whole sequence is meant to still look exactly as it did before either of that happened —
      // the disguised soldier the trap always looked like, and the attacker in its normal (not
      // yet "exposed") colors — right up until it visibly falls into the hole.
      const attacker = prevPiecesRef.current.get(event.attackerId);
      const trap = prevPiecesRef.current.get(event.trapId);
      if (attacker && trap) setTrapEvent({ attacker, trap });
    } else if ((event?.type === 'battle' || event?.type === 'tie-break-started') && !clashEventRef.current) {
      // A fresh clash (no cloud on the board yet — a repeat, or the eventual decisive battle
      // after some ties, just falls through to the plain branch below instead) gets a jump onto
      // the target tile, then vanishes into a cloud that stays up for the whole encounter. Only
      // once that jump finishes does this event's own cinematic actually appear (see the
      // clashEvent effect further down).
      const attackerBefore = prevPiecesRef.current.get(event.attackerId);
      const defenderBefore = prevPiecesRef.current.get(event.defenderId);
      // The tile the fight happens on comes from *this* broadcast, not the snapshot.
      //
      // A defender never moves — combat.ts only ever assigns `attacker.position`, in every branch
      // — so its current position is the clash tile whatever the outcome. The snapshot is only
      // reliably one render old, and two broadcasts can land between commits (React batches; most
      // likely on a slow device, and during the first fight of a match while the board is still
      // mounting and preloading art). When that happened the cloud was drawn on the tile the
      // defender occupied a turn earlier — one square off the actual fight.
      const defenderNow = view.pieces.find((p) => p.id === event.defenderId);
      play('clash.impact');
      // Then the charge, in the gap the board already leaves before the cinematic: the jump and
      // cloud run for CLASH_REVEAL_DELAY_MS (1500ms) before "3" appears, so a 1.32s call started
      // just after the collision finishes exactly as the countdown begins. Nothing is retimed for
      // it — it fills a beat that was silent.
      // Drops its own handle once it fires — the set is drained at unmount, so without this it
      // accumulated one dead entry per fight for the length of the match.
      const fanfare = setTimeout(() => {
        fanfareTimersRef.current.delete(fanfare);
        play('fight.fanfare');
      }, 160);
      fanfareTimersRef.current.add(fanfare);
      if (attackerBefore && defenderBefore) {
        setClashEvent({
          attacker: attackerBefore,
          defender: defenderBefore,
          targetPosition: defenderNow?.position ?? defenderBefore.position,
          winner: null,
        });
        pendingCinematicRef.current = event;
        setCinematicPending(true);
      } else {
        setActiveEvent(event);
      }
    } else if (event && event.type !== 'king-captured' && event.type !== 'no-moves-left') {
      // Either the clash cloud is already up (a tie repeat, or the decisive battle that follows
      // one) and just needs its own cinematic shown right away, or this is some other event.
      setActiveEvent(event);
    }
  }

  // The actual dismiss timers live in their own effects, each keyed on the state they clear —
  // purely side-effecting, so unlike the detection above they're fine living in an effect.
  useEffect(() => {
    if (!trapEvent) return;
    const timer = setTimeout(() => setTrapEvent(null), TRAP_SEQUENCE_MS);
    return () => clearTimeout(timer);
  }, [trapEvent]);

  // A fresh clash only ever gets its jump-into-the-cloud once (pendingCinematicRef is cleared
  // right after being read), so this doesn't re-fire and re-jump when clashEvent later updates
  // to carry a winner — that transition is handled by the dissolve-clearing effect below instead.
  useEffect(() => {
    if (!clashEvent || clashEvent.winner || !pendingCinematicRef.current) return;
    const eventToShow = pendingCinematicRef.current;
    pendingCinematicRef.current = null;
    const timer = setTimeout(() => {
      setActiveEvent(eventToShow);
      setCinematicPending(false);
    }, CLASH_REVEAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [clashEvent]);

  // Once GameBoard sets a winner on the clash (below), the cloud dissolves into it — clear the
  // whole clashEvent once that's had time to play out, handing rendering back to plain reality.
  useEffect(() => {
    if (!clashEvent?.winner) return;
    const timer = setTimeout(() => setClashEvent(null), CLASH_DISSOLVE_MS);
    return () => clearTimeout(timer);
  }, [clashEvent]);

  useEffect(() => {
    if (!activeEvent) return;
    // A tie's reveal ("תיקו!") is shown for much less time than a decisive win's — same
    // countdown/standoff/clash/cloud build-up, shorter reveal.
    const isTie = activeEvent.type === 'tie-break-started' || activeEvent.type === 'tie-break-repeat';
    const resolvingEvent = activeEvent;
    const timer = setTimeout(
      () => {
        // A decisive battle's cinematic just finished — if there's a clash cloud up (there always
        // should be, but a defensive check costs nothing), that's the cue to dissolve it into the
        // winner. A tie's own cinematic ending (repeat or otherwise) leaves the cloud untouched.
        if (resolvingEvent.type === 'battle' && clashEventRef.current) {
          const winnerId =
            resolvingEvent.outcome === 'attacker-wins' ? resolvingEvent.attackerId : resolvingEvent.defenderId;
          const winner = prevPiecesRef.current.get(winnerId);
          if (winner) {
            setClashEvent((current) => (current ? { ...current, winner } : current));
          } else {
            setClashEvent(null);
          }
        }
        setActiveEvent(null);
      },
      isTie ? TIE_SEQUENCE_MS : FIGHT_SEQUENCE_MS,
    );
    return () => clearTimeout(timer);
  }, [activeEvent]);

  // Runs after every render, so the synchronous check above always sees last render's pieces
  // first — refreshed here only once this render's snapshot is no longer needed.
  useEffect(() => {
    const next = new Map<string, ClientPieceView>();
    for (const p of view.pieces) next.set(p.id, p);
    prevPiecesRef.current = next;
  });

  const legalTargets = useMemo(() => {
    if (!selected) return [];
    const { row, col } = selected.position;
    return [
      { row: row - 1, col },
      { row: row + 1, col },
      { row, col: col - 1 },
      { row, col: col + 1 },
    ].filter((p) => {
      if (p.row < 0 || p.row >= BOARD_ROWS || p.col < 0 || p.col >= BOARD_COLS) return false;
      // Matches the server's own validateMove: adjacent and in-bounds is legal onto an empty
      // tile or an enemy piece (that's an attack) — only your own piece blocks the move.
      const occupant = pieceByTile.get(tileKey(p));
      return !occupant || occupant.team !== team;
    });
  }, [selected, pieceByTile, team]);

  const handleTileClick = (actual: Position) => {
    if (!canMove) return;
    const occupant = pieceByTile.get(tileKey(actual));

    if (occupant && occupant.team === team && occupant.kind === 'soldier') {
      const next = occupant.id === selectedId ? null : occupant.id;
      if (next) play('piece.select');
      setSelectedId(next);
      return;
    }

    // Your own King or Trap. Tapping one used to do nothing at all, which reads as the board being
    // broken rather than as the rule it is.
    if (occupant && occupant.team === team && (occupant.kind === 'king' || occupant.kind === 'trap')) {
      play('ui.error');
      warn(WARNING_TEXT[occupant.kind]);
      return;
    }

    if (selected && legalTargets.some((t) => t.row === actual.row && t.col === actual.col)) {
      // Only a quiet move is sounded and shown locally, for responsiveness — it produces no server
      // event of its own. A clash is left to the event branch below, which fires on both clients,
      // so an attacker doesn't hear it twice, and its outcome is the server's to decide.
      if (!pieceByTile.get(tileKey(actual))) {
        play('move.step');
        setPendingMove({ id: selected.id, to: actual });
      }
      onMove(selected.id, actual);
      setSelectedId(null);
    }
  };

  const turnTeam = view.turn as Team;
  const turnTheme = TEAM_THEME[turnTeam];

  const handleExit = () => setConfirmingExit(true);

  return (
    <div className="game-board-screen">
      <ExitButton onClick={handleExit} />
      {confirmingExit && (
        <ExitConfirmDialog
          onConfirm={() => {
            setConfirmingExit(false);
            onExit();
          }}
          onCancel={() => setConfirmingExit(false)}
        />
      )}
      {/* Mark only here — the words belong to setup, where there is room and a first-timer to tell. */}
      <HowToPlayButton compact />

      <div className="game-board-content">
        <ScoreHeader
          team={team}
          pieces={scorePieces}
          activeTurn={turnTeam}
          center={
            <CountdownRing
              deadline={view.turnDeadline}
              totalSeconds={TURN_SECONDS}
              color={turnTheme.solid}
              size={88}
              numberWeight={500}
              numberSize="2.4rem"
              fallbackLabel="FIGHT"
            />
          }
        />
        <div
          className="board-wrap"
          // Driven from TEAM_THEME rather than duplicated in CSS, so the board's ring, the turn
          // pill and the score badges can never disagree about what each side's colour is.
          style={{ '--turn-color': turnTheme.solid, '--turn-glow': turnTheme.border } as CSSProperties}
        >
          {/* Both keyed so each is a fresh element: swapping only the text on the same node leaves
              the pop animation already spent, and tapping the King twice would show the second
              message with no beat of its own. */}
          {/* A warning wins the slot: both sit dead centre of the board, and with a turn pill up
              underneath it the two rendered on top of each other, illegibly. A correction is the
              more urgent of the two, and the pill it hides is only ever "whose turn it is", which
              the board's ring and the lit score badge are both already saying. */}
          {/* Also gone the instant the turn it announced is no longer current — an ordinary move
              (no fight, so `resolving` never toggles) can flip `view.turn` well inside the pill's
              own display window, and a "your turn" pill that outlives your turn reads as wrong
              information rather than a stale one. The hide timer below still owns the normal case. */}
          {turnPill && !warning && turnPill.forTeam === view.turn && (
            <div key={turnPill.key} className="turn-pill">
              {turnPill.text}
            </div>
          )}
          {warning && (
            <div key={warning.key} className="board-warning">
              {warning.text}
            </div>
          )}
          <BoardGrid
            team={team}
            seed={seed}
            getPieceAt={(actual) => pieceByTile.get(tileKey(actual))}
            isClickable={() => canMove}
            isLegalTarget={(actual) => legalTargets.some((t) => t.row === actual.row && t.col === actual.col)}
            isSelected={(piece) => piece.id === selectedId}
            kingCaptureEvent={kingCaptureEvent}
            onTileClick={handleTileClick}
            selectedPosition={selected?.position ?? null}
            trapEvent={trapEvent}
            clashEvent={clashEvent}
            lastMove={view.lastMove}
            tease={tease}
          />
        </div>

        {/* Empty on purpose. The setup screen puts its "שלב סידור הלוח" badge here, and both
            screens must keep something 42px tall in this slot or their columns differ in height
            and the board lands at a different y on each. Whose turn it is now lives in the Turn
            pill above, the board's ring and the lit score badge. */}
        <div className="phase-pill-spacer" aria-hidden="true" />
      </div>

      {activeEvent && <CombatOverlay event={activeEvent} pieces={view.pieces} team={team} seed={seed} />}
      {/* Wait for the whole collision sequence — the on-board jump/cloud beat AND the intro/
          standoff/clash/tie-reveal cinematic — to finish before letting either player pick their
          next weapon, or the picker would pop up mid-animation. */}
      {tiePanelVisible && view.tieBreak && (
        <TieBreakPanel tieBreak={view.tieBreak} pieces={view.pieces} team={team} seed={seed} onPick={onTiePick} />
      )}
    </div>
  );
}
