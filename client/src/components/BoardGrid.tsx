import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  BOARD_COLS,
  BOARD_ROWS,
  CLASH_JUMP_MS,
  CLASH_REVEAL_DELAY_MS,
  CLASH_DISSOLVE_MS,
  TRAP_ATTACKER_JUMP_MS,
  TRAP_ATTACKER_FALL_MS,
  TRAP_RETURN_MS,
  TRAP_SEQUENCE_MS,
} from 'shared';
import type { ClientPieceView, Position, Team } from 'shared';
import { PieceView } from './PieceView';
import { randomHeadAsset } from '../data/characterAssets';
import { mirrorPosition } from '../utils/boardMirror';
import { play } from '../utils/sfx';
import './BoardGrid.css';

/** Both pieces involved in a just-triggered trap, kept around purely for the sequence below.
 *
 * Snapshots, not live data: the attacker is already `alive: false` by the time this arrives, so
 * `getPieceAt` can't find it at its tile anymore. The trap is still very much alive — it survives
 * being sprung — but it's held here anyway, because this is the piece as it looked *before* the
 * move, which is exactly what the sequence has to keep showing. */
export interface TrapEventInfo {
  attacker: ClientPieceView;
  trap: ClientPieceView;
}

/** A battle or tie clash in progress on the board — set the instant a fresh 'battle' or
 * 'tie-break-started' event arrives (not a repeat, since the soldiers are already "in" the cloud
 * for those) and lives for the whole encounter: the attacker jumps onto the target tile while the
 * defender flinches in place, both then vanish into a big tilted cloud that stays there — through
 * any number of tie repeats — until `winner` is finally set, at which point the cloud dissolves
 * to reveal it. */
export interface ClashEventInfo {
  attacker: ClientPieceView;
  defender: ClientPieceView;
  targetPosition: Position;
  winner: ClientPieceView | null;
}

/** A king capture in progress — the attacker jumps onto the King's tile, the King dissolves,
 *  and the attacker plays a victory pose while the rest of the losing side fades to gray. */
export interface KingCaptureEventInfo {
  attacker: ClientPieceView;
  king: ClientPieceView;  // forced alive:true by the caller, shown for the sequence
  fadingTeam: Team;       // the losing side, to be grayed and faded
}

interface BoardGridProps {
  team: Team;
  seed: string;
  /** A king capture in progress: the attacker jumps to the King's tile, the King dissolves, and
   *  the attacker poses for victory while the rest of the losing team fades. */
  kingCaptureEvent?: KingCaptureEventInfo | null;
  getPieceAt: (actual: Position) => ClientPieceView | undefined;
  isClickable: (actual: Position) => boolean;
  isLegalTarget?: (actual: Position) => boolean;
  isSelected?: (piece: ClientPieceView) => boolean;
  onTileClick: (actual: Position) => void;
  /** Plays the same tilt wobble as the idle animation on this one tile — e.g. right after a
   * setup-phase King/Trap designation, so the promotion reads as a deliberate little "pop". */
  pulsePosition?: Position | null;
  /** The currently-selected piece's own tile — legal-target tiles get a directional arrow
   * pointing from here, on top of their usual highlight. */
  selectedPosition?: Position | null;
  /** Drives the trap sequence (the attacker steps onto the tile while the trap dissolves under it
   * and the pit opens → the attacker sinks → the trap climbs back out) — set by GameBoard for the
   * lifetime of a 'trap-triggered' event. The trap is never spent, so it always ends back on its
   * tile. */
  trapEvent?: TrapEventInfo | null;
  /** Drives the whole on-board clash sequence (attacker jumps in → both vanish into a persistent
   * cloud → cloud dissolves to the winner) — set by GameBoard for the lifetime of a battle/tie
   * encounter, spanning any number of tie repeats and their cinematic overlays. */
  clashEvent?: ClashEventInfo | null;
  /** The single most recently "won" tile and whose color it's highlighted in — always exactly
   * one tile, overwritten whenever another move (or a battle/trap override) claims a new one. */
  lastMove?: { team: Team; position: Position } | null;
  /** The one opponent piece (if any) currently popping an ambient taunt speech bubble — set by
   * GameBoard's useOpponentTease for a couple of seconds at a time, purely cosmetic. */
  tease?: { pieceId: string; text: string } | null;
  /** Drives the setup screen's one-time "soldiers march onto the board" intro (SetupScreen) —
   * undefined everywhere else (GameBoard never passes this), so every other caller is completely
   * unaffected. Only the viewer's own two rows ever animate (see isOwnIntroRow) — the opponent's
   * side renders in place from the start, same as before this existed. `'hidden'` holds the
   * viewer's own rows off-board; `'entering'` slides them in together, one unstaggered wave;
   * `'done'` is the resting state thereafter. */
  introStage?: 'hidden' | 'entering' | 'done';
  /** True for the same window `introStage` is anything but `'done'` — see SetupScreen. Temporarily
   * raises the whole board frame's stacking order so the viewer's own rows, still travelling in
   * from genuinely off the bottom of the *screen* (not just off the frame), visibly fly up over
   * anything below the frame on their way in, rather than being hidden behind it the whole trip
   * and only appearing once they cross into the frame's own bounds. */
  raiseDuringIntro?: boolean;
}

const TILT_DURATION_MS = 700; // matches the longer of the two tilt animations (pieceTilt, 0.7s)
const TILT_MIN_DELAY_MS = 2500;
const TILT_MAX_DELAY_MS = 6000;
const TILT_FIXED_INTERVAL_MS = 8000;

// The setup intro's opponent-side whack-a-mole pop-up (see poppedPieces below) — client-only,
// unlike the march's own timing (INTRO_START_DELAY_MS/INTRO_WAVE_MS in shared/src/constants.ts):
// purely cosmetic, so there's nothing here the server needs to know about or synchronize.
const POP_RISE_MS = 200;
const POP_HOLD_MS = 300;
const POP_SINK_MS = 200;
const POP_LIFECYCLE_MS = POP_RISE_MS + POP_HOLD_MS + POP_SINK_MS; // 700 — matches BoardGrid.css's
// piecePopRise duration exactly (same "mount only while active, let the CSS keyframe play once"
// convention as .piece-dissolving/.piece-falling elsewhere in this file).
const POP_SCHEDULE_MIN_MS = 350;
const POP_SCHEDULE_MAX_MS = 700; // shorter than POP_LIFECYCLE_MS, so pops naturally overlap
// sometimes — several holes at once, not strictly one mole at a time.

type TrapPhase = 'attacker-jump' | 'attacker-fall' | 'fallen' | 'trap-return';

/** Total lifetime of the trap sequence — GameBoard clears its `trapEvent` after this. Also used
 * by the server (Room.ts) to hold the next turn's timer off until this has finished playing. */
export { TRAP_SEQUENCE_MS };

type ClashPhase = 'jump' | 'in-cloud' | 'dissolving';

/** The clash beats now live in shared/constants.ts, since the server has to hold the board locked
 * for exactly as long as these run. Re-exported so existing importers are unaffected.
 * CLASH_JUMP_MS matches .piece-jumping / .piece-flinching (0.5s); CLASH_DISSOLVE_MS matches
 * .board-clash-cloud-dissolving. */
export { CLASH_JUMP_MS, CLASH_REVEAL_DELAY_MS, CLASH_DISSOLVE_MS };

function samePos(a: Position, b: Position): boolean {
  return a.row === b.row && a.col === b.col;
}

/** The one-cell direction a piece visually came from, expressed as the CSS custom properties
 * `pieceJump` (BoardGrid.css) animates from — always exactly one step on one axis, since a
 * soldier only ever moves to an adjacent tile. Computed in *display* space (post-mirroring) so
 * it reads correctly from whichever side is viewing. The board is RTL (index.html `dir="rtl"`),
 * so a higher column index sits further *left* on screen — translateX is a physical direction,
 * so the horizontal term is inverted relative to what plain column math would suggest. */
function jumpOffset(fromActual: Position, toActual: Position, team: Team): { x: string; y: string } {
  const from = mirrorPosition(fromActual, team);
  const to = mirrorPosition(toActual, team);
  return { x: `${(to.col - from.col) * 100}%`, y: `${(from.row - to.row) * 100}%` };
}

/** Only the viewer's own two rows (always the bottom two on screen — boardMirror.ts) play the
 * march-in intro; the opponent's side just renders in place from the start, unanimated, exactly
 * like before this existed. Fixed regardless of team, since display rows are already
 * viewer-relative. The two middle rows never hold a piece either way. */
function isOwnIntroRow(displayRow: number): boolean {
  return displayRow === 4 || displayRow === 5;
}

/** The opponent's two rows — same reasoning as isOwnIntroRow, inverted. During the setup intro
 * these play the whack-a-mole pop-up instead of marching in (see poppedPieces below). */
function isOpponentIntroRow(displayRow: number): boolean {
  return displayRow === 0 || displayRow === 1;
}

type ArrowDirection = 'up' | 'down' | 'left' | 'right';

/** Which way a legal-target tile sits relative to the selected piece, in on-screen terms.
 * Computed in *display* space for the same RTL reason as `jumpOffset` above: a higher column
 * index sits further left on screen, so it maps to a "left" arrow, not "right". */
function arrowDirection(fromActual: Position, toActual: Position, team: Team): ArrowDirection | null {
  const from = mirrorPosition(fromActual, team);
  const to = mirrorPosition(toActual, team);
  if (to.row < from.row) return 'up';
  if (to.row > from.row) return 'down';
  if (to.col > from.col) return 'left';
  if (to.col < from.col) return 'right';
  return null;
}

/**
 * The board surface: a background board image with two aligned overlays on top — an invisible
 * button grid (exact per-tile hit-testing, so overlapping piece art never steals a neighboring
 * tile's click) and a piece layer (pointer-events: none) where each figure is anchored by its
 * feet at its tile's vertical center and allowed to visually overflow into the row behind it.
 * Each figure carries its display row as `--piece-row`, which BoardGrid.css turns into an
 * explicit per-row z-index so a nearer row always paints over the row behind it — DOM order
 * alone used to imply the same thing, but it inverts the moment anything gives a single cell its
 * own stacking context.
 */
export function BoardGrid({
  team,
  seed,
  getPieceAt,
  isClickable,
  isLegalTarget,
  isSelected,
  onTileClick,
  pulsePosition,
  selectedPosition,
  trapEvent,
  clashEvent,
  lastMove,
  tease,
  kingCaptureEvent,
  introStage,
  raiseDuringIntro,
}: BoardGridProps) {
  // Depends only on `team`, which never changes while this is mounted — but it was being rebuilt
  // (42 iterations, 126 objects) on every render, and the move detection below walks it each time.
  const cells = useMemo(() => {
    const out: { display: Position; actual: Position }[] = [];
    for (let row = 0; row < BOARD_ROWS; row++) {
      for (let col = 0; col < BOARD_COLS; col++) {
        out.push({ display: { row, col }, actual: mirrorPosition({ row, col }, team) });
      }
    }
    return out;
  }, [team]);

  const gridRef = useRef<HTMLDivElement | null>(null);
  // Each live piece's actual position as of the *previous* render — comparing against this is
  // what detects an ordinary move (for the jump animation) a render later, once the new
  // position has already arrived from the server.
  const prevActualRef = useRef<Map<string, Position>>(new Map());
  /** Ordinary-move slides currently in flight, keyed by piece id (see the effect below). */
  const [jumps, setJumps] = useState<Map<string, { x: string; y: string }>>(new Map());
  const jumpTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  useEffect(() => {
    const timers = jumpTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
  }, []);
  // Deliberately a *layout* effect. As a passive effect this ran after the browser had already
  // painted the render that put the piece on its destination tile with no .piece-jumping class —
  // so the piece flashed at the destination, then the next render started the animation one whole
  // tile back where it came from, and the move read as a teleport followed by a hop. Running
  // before paint means only the animating frame is ever shown.
  useLayoutEffect(() => {
    const next = new Map<string, Position>();
    const started: Array<{ id: string; offset: { x: string; y: string } }> = [];
    for (const { actual } of cells) {
      const p = getPieceAt(actual);
      if (!p) continue;
      next.set(p.id, actual);
      const prev = prevActualRef.current.get(p.id);
      if (prev && !samePos(prev, actual)) {
        started.push({ id: p.id, offset: jumpOffset(prev, actual, team) });
        // Only the other side's pieces. Your own move already sounded the moment you tapped it,
        // which is more responsive than waiting for the server to echo the move back.
        if (p.team !== team) play('move.opponent');
      }
    }
    prevActualRef.current = next;
    if (started.length === 0) return;

    // The jump used to be derived straight from prevActualRef during render — but this effect
    // overwrites that ref immediately, so the very next render (the idle-wobble timers alone
    // force one every few seconds) found no difference, dropped the .piece-jumping class and cut
    // the slide off mid-flight, leaving soldiers to teleport. Holding it in state for exactly the
    // animation's length makes it survive whatever else re-renders in the meantime.
    setJumps((current) => {
      const merged = new Map(current);
      for (const { id, offset } of started) merged.set(id, offset);
      return merged;
    });
    // A backstop only — onAnimationEnd below is what normally ends a slide. This used to be the
    // sole cleanup, timed from when the effect ran rather than from when the animation actually
    // started, so it pulled the class while frames remained and the piece snapped the last of the
    // way. Kept (and given room) for the cases where no animationend ever arrives: reduced motion,
    // or a piece unmounted mid-slide.
    const timer = setTimeout(() => {
      jumpTimersRef.current.delete(timer);
      setJumps((current) => {
        const merged = new Map(current);
        for (const { id } of started) merged.delete(id);
        return merged;
      });
    }, CLASH_JUMP_MS + 250);
    jumpTimersRef.current.add(timer);
  });

  /** Ends one piece's slide. Idempotent — the backstop timer and animationend can both arrive. */
  const endJump = useCallback((id: string) => {
    setJumps((current) => {
      if (!current.has(id)) return current;
      const merged = new Map(current);
      merged.delete(id);
      return merged;
    });
  }, []);

  /**
   * Plays the idle wobble by toggling the class straight on the node.
   *
   * This used to be two pieces of React state, and each wobble's set-then-clear pair forced two
   * full re-renders of the entire board — four every cycle across both timers — where every one
   * re-walked all 42 cells and re-resolved every piece's artwork, purely to tilt a single figure
   * on a board where nothing had actually changed. Nothing about a decorative wobble belongs in
   * render state, so it doesn't live there any more.
   *
   * Only wraps whose className is exactly the base class, and whose parent is not mid-slide, are
   * eligible — which is precisely the set of pieces React isn't already animating: no stealing a
   * piece mid-dissolve, mid-fall, mid-flinch, mid-pulse or mid-move, and no fighting React over
   * the same attribute.
   */
  const wobbleRandomPiece = useCallback((className: string) => {
    const grid = gridRef.current;
    if (!grid) return;
    const idle = Array.from(grid.querySelectorAll<HTMLElement>('.board-piece-wrap')).filter(
      // The className check covers the animations React puts on the wrap itself (dissolve, fall,
      // return, flinch). A slide is not one of them: .piece-jumping goes on the parent
      // .board-piece-anim, so without the second check a piece could be wobbled mid-move.
      (el) => el.className === 'board-piece-wrap' && !el.parentElement?.classList.contains('piece-jumping'),
    );
    if (idle.length === 0) return;
    const chosen = idle[Math.floor(Math.random() * idle.length)];
    chosen.classList.add(className);
    // Tracked like the rest: untracked, this outlived unmount still holding the (detached) node.
    const timer = setTimeout(() => {
      jumpTimersRef.current.delete(timer);
      chosen.classList.remove(className);
    }, TILT_DURATION_MS);
    jumpTimersRef.current.add(timer);
  }, []);

  // Neither of these two idle-wobble loops has any business running for a match's whole length
  // regardless of what's actually on screen — skipped outright for a reduced-motion visitor (the
  // CSS keyframes they trigger are already silenced by @media (prefers-reduced-motion: reduce),
  // but until now the JS scheduling/DOM-query/class-toggle work behind them kept happening anyway,
  // for no visible result), and paused while the tab is hidden rather than left ticking away for
  // the whole time someone's tabbed away mid-match.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const scheduleNext = () => {
      const delay = TILT_MIN_DELAY_MS + Math.random() * (TILT_MAX_DELAY_MS - TILT_MIN_DELAY_MS);
      timer = setTimeout(() => {
        if (cancelled) return;
        wobbleRandomPiece('board-piece-tilt');
        scheduleNext();
      }, delay);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        clearTimeout(timer);
      } else {
        scheduleNext();
      }
    };

    if (!document.hidden) scheduleNext();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [wobbleRandomPiece]);

  // A second, independent idle wobble — fixed 8s cadence (not randomized like the one above) and
  // tilted the opposite direction, so the board never reads as just one recurring animation. Same
  // reduced-motion skip and tab-visibility pause as the loop above.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let interval: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      interval = setInterval(() => wobbleRandomPiece('board-piece-tilt-reverse'), TILT_FIXED_INTERVAL_MS);
    };
    const stop = () => {
      clearInterval(interval);
      interval = undefined;
    };

    const onVisibilityChange = () => (document.hidden ? stop() : start());

    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [wobbleRandomPiece]);

  // The setup intro's opponent-side whack-a-mole pop-up (see isOpponentIntroRow above) — active
  // only while introStage === 'entering', keyed by piece id so several holes can pop at once.
  // Mirrored into a ref alongside the state: the scheduling closure below reads the *current* set
  // of popped ids to avoid re-popping one that's already up, and a plain state read there would be
  // stale (captured at effect-setup time, never updated across re-schedules) the same way
  // teaseDisplayBox elsewhere in this file needs a ref for exactly this reason.
  const [poppedPieces, setPoppedPieces] = useState<Map<string, { asset: string; id: string }>>(new Map());
  const poppedPiecesRef = useRef(poppedPieces);
  poppedPiecesRef.current = poppedPieces;

  useEffect(() => {
    if (introStage !== 'entering') {
      setPoppedPieces(new Map());
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const popTimers = new Set<ReturnType<typeof setTimeout>>();

    const scheduleNext = () => {
      const delay = POP_SCHEDULE_MIN_MS + Math.random() * (POP_SCHEDULE_MAX_MS - POP_SCHEDULE_MIN_MS);
      timer = setTimeout(() => {
        if (cancelled) return;
        const candidates = cells
          .filter(({ display }) => isOpponentIntroRow(display.row))
          .map(({ actual }) => getPieceAt(actual))
          .filter((p): p is ClientPieceView => Boolean(p) && !poppedPiecesRef.current.has(p!.id));
        if (candidates.length > 0) {
          const piece = candidates[Math.floor(Math.random() * candidates.length)];
          setPoppedPieces((prev) => new Map(prev).set(piece.id, randomHeadAsset(piece.team)));
          const clear = setTimeout(() => {
            popTimers.delete(clear);
            if (cancelled) return;
            setPoppedPieces((prev) => {
              const next = new Map(prev);
              next.delete(piece.id);
              return next;
            });
          }, POP_LIFECYCLE_MS);
          popTimers.add(clear);
        }
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      for (const t of popTimers) clearTimeout(t);
    };
  }, [introStage, cells, getPieceAt]);

  // The trap sequence's own phase clock — restarts whenever a genuinely new trapEvent arrives
  // (GameBoard clears it to null between events, so two distinct triggers always toggle through
  // null in between).
  const [trapPhase, setTrapPhase] = useState<TrapPhase | null>(null);
  // Setting the initial phase synchronously during render (not in the effect below) avoids a
  // one-frame blink: an effect only runs after the render that already shows the fresh trapEvent
  // has committed, and until trapPhase actually flips to 'attacker-jump' none of the piece-lookup
  // branches below match, so the trap tile would briefly render as if nothing were there.
  const trapEventRef = useRef<TrapEventInfo | null>(null);
  // Normalized to `| null` (never undefined) on both sides — trapEvent is an optional prop, so
  // comparing it directly against a ref initialized to `null` would never stabilize (undefined
  // !== null forever) and re-fire this setState on literally every render.
  const normalizedTrapEvent = trapEvent ?? null;
  if (normalizedTrapEvent !== trapEventRef.current) {
    trapEventRef.current = normalizedTrapEvent;
    setTrapPhase(normalizedTrapEvent ? 'attacker-jump' : null);
  }
  useEffect(() => {
    if (!trapEvent) return;
    const timers = [
      setTimeout(() => {
        setTrapPhase('attacker-fall');
        // Sounded on the fall rather than on arrival: the spring is the drop, and it carries on
        // through the banner that follows it.
        play('trap.spring');
      }, TRAP_ATTACKER_JUMP_MS),
      // The tile is an empty hole from here on, and only now does the banner say what happened.
      setTimeout(() => setTrapPhase('fallen'), TRAP_ATTACKER_JUMP_MS + TRAP_ATTACKER_FALL_MS),
      // The trap was never spent, so the hole closes over and the figure rises back into place,
      // wearing the disguise it wore before. Timed off the end of the sequence rather than the
      // start of the banner, so it fills the tail of the banner instead of extending it.
      setTimeout(() => setTrapPhase('trap-return'), TRAP_SEQUENCE_MS - TRAP_RETURN_MS),
    ];
    return () => timers.forEach(clearTimeout);
  }, [trapEvent]);

  // The clash's own phase clock: 'jump' while the attacker animates onto the target tile, then
  // 'in-cloud' for as long as the fight is undecided (through any number of tie repeats — this
  // phase has no timer of its own, it just waits for GameBoard to set a winner), then
  // 'dissolving' once GameBoard does — the cloud fades and the winner is exposed underneath.
  // Keyed on the clashEvent object itself, so setting `winner` (a new object) re-fires this and
  // jumps straight to 'dissolving', skipping stright past 'jump' for an already-in-progress clash.
  const [clashPhase, setClashPhase] = useState<ClashPhase | null>(null);
  // Same reasoning as trapPhase above: set synchronously during render so the very render that
  // first receives a fresh (or winner-updated) clashEvent already reflects the right phase,
  // instead of blinking empty for one frame while an effect catches up.
  const clashEventPhaseRef = useRef<ClashEventInfo | null>(null);
  // Same normalization as trapEvent above, for the same reason (clashEvent is also optional).
  const normalizedClashEvent = clashEvent ?? null;
  if (normalizedClashEvent !== clashEventPhaseRef.current) {
    clashEventPhaseRef.current = normalizedClashEvent;
    setClashPhase(!normalizedClashEvent ? null : normalizedClashEvent.winner ? 'dissolving' : 'jump');
  }
  useEffect(() => {
    if (!clashEvent || clashEvent.winner) return;
    const timer = setTimeout(() => setClashPhase('in-cloud'), CLASH_JUMP_MS);
    return () => clearTimeout(timer);
  }, [clashEvent]);

  // The king capture's phase clock: 'dissolve' (0-500ms, the King fades away while the attacker
  // plays its perfectly ordinary move onto the tile — no special-cased jump, ordinary-move
  // detection above already animates it) → 'victory' (500ms onward until gameover, attacker's
  // body swaps to the flag-raising pose). Independent of phase, pieces on the losing side start
  // graying and fading immediately.
  const [kingCapturePhase, setKingCapturePhase] = useState<'dissolve' | 'victory' | null>(null);
  const kingCapturePhaseRef = useRef<KingCaptureEventInfo | null>(null);
  const normalizedKingCaptureEvent = kingCaptureEvent ?? null;
  if (normalizedKingCaptureEvent !== kingCapturePhaseRef.current) {
    kingCapturePhaseRef.current = normalizedKingCaptureEvent;
    setKingCapturePhase(normalizedKingCaptureEvent ? 'dissolve' : null);
  }
  useEffect(() => {
    if (!kingCaptureEvent) return;
    const timer = setTimeout(() => setKingCapturePhase('victory'), CLASH_JUMP_MS);
    return () => clearTimeout(timer);
  }, [kingCaptureEvent]);

  // Captured during the cell loop below rather than looked up separately: BoardGrid only knows
  // `tease` by piece id, and the loop is already finding that exact piece (through whichever
  // override — clash, trap, king-capture — currently applies to its tile) to decide what renders
  // there at all. Rendered once, after the loop, as its own grid item (see there for why).
  // A plain mutable box, not a bare `let` — TS's control-flow narrowing doesn't see a `let`
  // reassigned inside the map() callback below and (wrongly, since the callback runs synchronously
  // well before the read at the bottom) narrows it to `null` there regardless of the assignment.
  // A property read (`.current`) isn't subject to that narrowing, so it doesn't need a cast.
  //
  // Deliberately *not* useRef, despite this file leaning on it everywhere else for the ordinary
  // "persist across renders" job (prevActualRef, jumpTimersRef, etc.): TS has special-cased
  // narrowing support for a `useRef(...)` result's `.current` specifically (to make the common
  // `if (ref.current) { ref.current.x }` guard idiom work), and that support has the exact same
  // closure-blindness as the plain-`let` case above — reassigning `.current` inside the map()
  // callback still doesn't count, so it narrows to `never` at the read site regardless of whether
  // the value comes straight off the ref or gets copied into a fresh local first. Confirmed by
  // trying it: swapping this for `useRef` breaks the build with the identical TS2339 error this
  // comment already describes. An arbitrary object literal typed as `{ current: T | null }` has no
  // such special-cased narrowing, which is exactly why this works and a real ref doesn't.
  const teaseDisplayBox: { current: { row: number; col: number } | null } = { current: null };

  return (
    <div className={`board-frame${raiseDuringIntro ? ' board-frame-intro-raised' : ''}`}>
      <div className="board-grid" ref={gridRef}>
        {cells.map(({ display, actual }) => {
          const key = `${display.row}-${display.col}`;

          // The trap sequence temporarily overrides whatever the normal (alive-pieces-only)
          // lookup finds at the trap's own tile — both participants are already `alive: false`
          // there in the real data by the time this event arrives.
          const atTrapTile = trapEvent ? samePos(actual, trapEvent.trap.position) : false;
          // The clash sequence temporarily overrides both the attacker's own tile (it jumps away
          // from there, into the cloud) and the target tile (where the jump, the cloud, and the
          // eventual winner reveal all play out).
          const atClashOrigin = clashEvent ? samePos(actual, clashEvent.attacker.position) : false;
          const atClashTarget = clashEvent ? samePos(actual, clashEvent.targetPosition) : false;
          let piece = getPieceAt(actual);
          let dissolving = false;
          let falling = false;
          let returning = false;
          let jump: { x: string; y: string } | null = null;
          // Once the trap has dropped out of sight the tile itself becomes a hole — the attacker
          // jumps onto it, then sinks into it. It stays through 'trap-return' too, fading out
          // underneath the figure climbing back over it rather than being cut away.
          const showHole =
            trapEvent &&
            atTrapTile &&
            (trapPhase === 'attacker-jump' ||
              trapPhase === 'attacker-fall' ||
              trapPhase === 'fallen' ||
              trapPhase === 'trap-return');
          const holeClosing = showHole && trapPhase === 'trap-return';
          // The trap fading out *under* the incoming attacker, rather than before it. Rendered as
          // its own element for the same reason defenderFlinch is: a cell shows one `piece`, and
          // this beat needs two things on the tile at once.
          const trapDissolving =
            trapEvent && atTrapTile && trapPhase === 'attacker-jump' ? trapEvent.trap : null;
          const showClashCloud =
            clashEvent && atClashTarget && (clashPhase === 'in-cloud' || clashPhase === 'dissolving');
          // The defender reacts in place — a quick flinch, not a dissolve — for exactly as long
          // as the attacker takes to jump in, then both turn into the cloud together.
          const atCapturedKing = kingCaptureEvent ? samePos(actual, kingCaptureEvent.king.position) : false;
          const defenderFlinch =
            clashEvent && atClashTarget && clashPhase === 'jump' ? clashEvent.defender : null;

          if (clashEvent && atClashTarget && clashPhase === 'jump') {
            piece = clashEvent.attacker;
            jump = jumpOffset(clashEvent.attacker.position, clashEvent.targetPosition, team);
          } else if (clashEvent && atClashTarget && clashPhase === 'dissolving') {
            // The cloud (rendered on top, fading out) is what visibly dissolves — the winner
            // underneath is just shown plainly, as if it had been standing there all along.
            piece = clashEvent.winner ?? undefined;
          } else if (clashEvent && (atClashOrigin || atClashTarget)) {
            // Mid-jump the origin is already empty; through 'in-cloud' both ends stay hidden
            // inside the cloud.
            piece = undefined;
          } else if (trapEvent && atTrapTile && trapPhase === 'attacker-jump') {
            piece = trapEvent.attacker;
            jump = jumpOffset(trapEvent.attacker.position, trapEvent.trap.position, team);
          } else if (trapEvent && atTrapTile && trapPhase === 'attacker-fall') {
            piece = trapEvent.attacker;
            falling = true;
          } else if (trapEvent && atTrapTile && trapPhase === 'fallen') {
            // The attacker is gone for good. The trap is only out of sight — the hole above is
            // all there is to see for this beat.
            piece = undefined;
          } else if (trapEvent && atTrapTile && trapPhase === 'trap-return') {
            // Back up, in the same disguise as before. Deliberately the pre-move snapshot rather
            // than a fresh lookup: it's the same piece either way (the trap outlives the spring
            // and is never revealed), and reusing it guarantees the figure that climbs out is the
            // one that went down.
            piece = trapEvent.trap;
            returning = true;
          } else if (piece) {
            jump = jumps.get(piece.id) ?? null;
          }

          // Only a piece PieceView actually draws a head on — a revealed trap has none (it's a
          // marker, not a person) and an unrevealed King wears its own undisguised sprite instead
          // of the generic "hidden soldier + head" disguise every other piece gets (see
          // resolvePieceVisual). Anchoring a mouth-height bubble to either would point at nothing.
          const hasHead = piece && piece.kind !== 'trap' && piece.kind !== 'unassigned' && !(piece.kind === 'king' && !piece.revealed);
          if (tease && piece && piece.id === tease.pieceId && hasHead) {
            teaseDisplayBox.current = { row: display.row, col: display.col };
          }

          // The King dissolves in place while the attacker plays its ordinary move onto the
          // tile (handled entirely by the regular jump-detection above — nothing special-cased
          // for the attacker itself). Rendered as its own overlay, same idea as trapDissolving:
          // the tile shows two things at once for this beat.
          const kingDissolving =
            kingCaptureEvent && atCapturedKing && kingCapturePhase === 'dissolve' ? kingCaptureEvent.king : null;

          // Only the viewer's own rows ever join the intro — the opponent's side is exempt
          // (isOwnIntroRow), so this stays false for it regardless of introStage.
          const introApplies = Boolean(introStage) && isOwnIntroRow(display.row);
          const introHasArrived = introStage === 'entering' || introStage === 'done';
          // Viewport-relative (vh), not tile-relative like the ordinary move slide's
          // --jump-from-x/-y below: this needs to start genuinely off the bottom of the *screen*
          // regardless of tile size, so it visibly flies in over the setup header and score bar on
          // its way up (raiseDuringIntro lifts the whole frame's stacking order for exactly that)
          // rather than just clearing the board frame's own, much smaller, bounds. Always up from
          // the bottom now — only the viewer's own rows (always the bottom two on screen) ever
          // carry this at all.
          const introFromY = '120vh';

          // The opponent's own rows never march — instead they play the whack-a-mole pop-up (see
          // poppedPieces above) for the whole 'hidden'/'entering' window, settling into their real,
          // ordinary standing figure the instant introStage reaches 'done'.
          const introOpponentHiding = Boolean(introStage) && introStage !== 'done' && isOpponentIntroRow(display.row);
          const introOpponentPop = introOpponentHiding && piece ? poppedPieces.get(piece.id) : undefined;

          const legal = isLegalTarget?.(actual) ?? false;
          const isPulsing = pulsePosition && samePos(actual, pulsePosition);
          const arrowDir = legal && selectedPosition ? arrowDirection(selectedPosition, actual, team) : null;
          // The server credits the trap's tile to the trap's owner the moment the move lands, but
          // the marker has no business appearing while that tile is a hole — it would sit on open
          // ground under the falling soldier. Held back until the sequence is over and the tile is
          // an ordinary tile again.
          const lastMoveTeam: Team | null =
            lastMove && samePos(actual, lastMove.position) && !(trapEvent && atTrapTile)
              ? lastMove.team
              : null;
          return (
            <div
              key={key}
              className="board-cell"
              // Explicit, not left to auto-flow: CSS Grid places every explicitly-positioned item
              // *before* auto-placing the rest, regardless of DOM order — so .board-tease-cell
              // below (which needs an explicit position to land on the right tile) was claiming
              // its slot ahead of these 42, bumping whichever one of them auto-flow would otherwise
              // have put there, and every one after it, one slot down for the rest of the board.
              // Giving every cell its own explicit position too removes the implicit/explicit mix
              // entirely, so nothing can ever shift again regardless of what else gets added here.
              style={{ gridRow: display.row + 1, gridColumn: display.col + 1 }}
            >
              <button
                type="button"
                className={[
                  'board-tile',
                  legal ? 'board-tile-legal' : '',
                  lastMoveTeam ? `board-tile-last-move-${lastMoveTeam}` : '',
                  kingCaptureEvent && samePos(actual, kingCaptureEvent.king.position) ? 'board-tile-king-capture' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onTileClick(actual)}
                disabled={!isClickable(actual)}
                aria-label={key}
              />
              {showHole && (
                <img
                  src="/assets/pieces/hole.webp"
                  alt=""
                  className={`board-hole${holeClosing ? ' board-hole-closing' : ''}`}
                />
              )}
              {introOpponentHiding && piece && !introOpponentPop && (
                <img src="/assets/pieces/hole.webp" alt="" className="board-hole" />
              )}
              {introOpponentPop && piece && (
                <div className="board-piece-anim" style={{ '--piece-row': display.row } as CSSProperties}>
                  <div className="board-piece-wrap board-pop-figure">
                    <PieceView
                      piece={piece}
                      team={team}
                      seed={seed}
                      mirrorAtEdge={display.col === 0}
                      headOverride={introOpponentPop}
                    />
                  </div>
                </div>
              )}
              {arrowDir && <span className={`board-arrow board-arrow-${arrowDir}`} aria-hidden="true" />}
              {trapDissolving && (
                <div className="board-piece-anim" style={{ '--piece-row': display.row } as CSSProperties}>
                  <div className="board-piece-wrap piece-dissolving">
                    <PieceView piece={trapDissolving} team={team} seed={seed} mirrorAtEdge={display.col === 0} />
                  </div>
                </div>
              )}
              {defenderFlinch && (
                <div className="board-piece-anim" style={{ '--piece-row': display.row } as CSSProperties}>
                  <div className="board-piece-wrap piece-flinching">
                    <PieceView piece={defenderFlinch} team={team} seed={seed} mirrorAtEdge={display.col === 0} />
                  </div>
                </div>
              )}
              {kingDissolving && (
                <div className="board-piece-anim" style={{ '--piece-row': display.row } as CSSProperties}>
                  <div className="board-piece-wrap piece-dissolving">
                    <PieceView piece={kingDissolving} team={team} seed={seed} mirrorAtEdge={display.col === 0} />
                  </div>
                </div>
              )}
              {piece && !introOpponentHiding && (
                <div
                  className={[
                    'board-piece-anim',
                    jump ? 'piece-jumping' : '',
                    introApplies && !introHasArrived ? 'piece-intro-waiting' : '',
                    introApplies && introHasArrived ? 'piece-intro-entering' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={
                    {
                      '--piece-row': display.row,
                      ...(jump ? { '--jump-from-x': jump.x, '--jump-from-y': jump.y } : {}),
                      ...(introApplies ? { '--intro-from-y': introFromY } : {}),
                    } as CSSProperties
                  }
                  // target === currentTarget so a child's animation (the idle tilt on .piece-view,
                  // the head nod on .piece-mask) can't end the slide as it bubbles past.
                  onAnimationEnd={(e) => {
                    if (e.target === e.currentTarget) endJump(piece.id);
                  }}
                >
                  <div
                    className={[
                      'board-piece-wrap',
                      isPulsing ? 'board-piece-tilt' : '',
                      dissolving ? 'piece-dissolving' : '',
                      falling ? 'piece-falling' : '',
                      returning ? 'piece-returning' : '',
                      kingCaptureEvent && piece.team === kingCaptureEvent.fadingTeam && piece.id !== kingCaptureEvent.attacker.id ? 'piece-army-fading' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <PieceView
                      piece={piece}
                      team={team}
                      seed={seed}
                      selected={isSelected?.(piece) ?? false}
                      mirrorAtEdge={display.col === 0}
                      victoryPose={kingCaptureEvent && atCapturedKing && kingCapturePhase === 'victory' && piece.id === kingCaptureEvent.attacker.id ? true : undefined}
                      // Every other living piece — both sides, not just the winning one — turns to
                      // face the camera at the same beat the attacker strikes its own victory pose:
                      // the match is over, so there is no more fog of war left on either side to
                      // preserve. A Trap is the one exception to waiting for that beat: unlike a
                      // soldier (whose real weapon/head are already visible the instant `known`
                      // flips true, `revealed` prop or not — see resolvePieceVisual's opponent
                      // branch), a Trap's resolvePieceVisual branch never looks at `revealed` at
                      // all, so gating it the same way as everything else left it showing the
                      // plain, still-anonymous trap_back sprite for the whole 'dissolve' phase
                      // (the first CLASH_JUMP_MS) before finally unmasking — a piece that was
                      // supposedly already revealed still reading as hidden for half a second.
                      // Its own `resolveTrapVictoryVisual` unmask (dummy head, PieceView.tsx) fires
                      // the instant the capture itself is known instead, no phase gate needed.
                      revealed={
                        kingCaptureEvent &&
                        piece.id !== kingCaptureEvent.attacker.id &&
                        piece.alive &&
                        (piece.kind === 'trap' || kingCapturePhase === 'victory')
                          ? true
                          : undefined
                      }
                    />
                  </div>
                </div>
              )}
              {showClashCloud && (
                <img
                  src="/assets/pieces/cloud2.webp"
                  alt=""
                  className={`board-clash-cloud${clashPhase === 'dissolving' ? ' board-clash-cloud-dissolving' : ''}`}
                />
              )}
            </div>
          );
        })}
        {/* A direct child of .board-grid — a true sibling of every .board-cell above, not nested
            inside any one of them — placed on the same grid via explicit grid-row/grid-column so
            it lines up with the tease piece's own tile exactly. That sibling relationship is the
            whole point: .board-cell doesn't open its own stacking context, so every .board-piece-
            anim across the whole board already competes in one shared pool by z-index (that's how
            row-front-to-back stacking works at all) — a bubble nested inside one specific row's
            piece could therefore only ever outrank that row's own siblings, never a nearer row's,
            no matter how high its z-index went. Giving the whole piece a blanket lift used to be
            the workaround, which is exactly what let an isolated soldier saying something jump in
            front of the row in front of it. This way only the bubble itself needs to outrank
            everything, and the figure underneath it never leaves its own row's place in line. */}
        {tease && teaseDisplayBox.current && (
          <div
            className="board-tease-cell"
            style={{ gridRow: teaseDisplayBox.current.row + 1, gridColumn: teaseDisplayBox.current.col + 1 }}
          >
            <div className="board-tease-bubble">
              {tease.text}
            </div>
          </div>
        )}
      </div>
      {(trapPhase === 'fallen' || trapPhase === 'trap-return') && trapEvent && (
        <div className="trap-warning-banner">
          {trapEvent.attacker.team === team
            ? 'אופס, נפלת לתרגיל פוליטי מלוכלך'
            : 'הופה! הפלת את היריב שלך בפח'}
        </div>
      )}
    </div>
  );
}
