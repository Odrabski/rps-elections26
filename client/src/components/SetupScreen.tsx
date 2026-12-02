import { useEffect, useRef, useState } from 'react';
import { INTRO_START_DELAY_MS, INTRO_WAVE_MS, SETUP_SECONDS, ZONE_ROWS } from 'shared';
import type { ClientGameView, Position, Team } from 'shared';
import { TEAM_THEME } from '../data/theme';
import { gameSeed } from '../data/characterAssets';
import { CountdownRing } from './CountdownRing';
import { ExitButton } from './ExitButton';
import { ExitConfirmDialog } from './ExitConfirmDialog';
import { ScoreHeader } from './ScoreHeader';
import { LockedInOverlay } from './LockedInOverlay';
import { BoardGrid } from './BoardGrid';
import { HowToPlayButton } from './HowToPlayButton';
import { hasSeenSetupIntro, markSetupIntroSeen } from '../utils/rejoin';
import { play } from '../utils/sfx';
import './SetupScreen.css';

type IntroStage = 'hidden' | 'entering' | 'done';

interface SetupScreenProps {
  view: ClientGameView;
  team: Team;
  onPlaceSpecial: (piece: 'king' | 'trap', position: Position) => void;
  onShuffle: () => void;
  onReset: () => void;
  onReady: () => void;
  onExit: () => void;
}

const PULSE_DURATION_MS = 700;
/** The march's own footfall cadence — matches BoardGrid.css's introBodyWobble/introHeadWobble
 *  step length exactly (see the intro effect below), not tuned independently. */
const MARCH_STEP_MS = 300;

export function SetupScreen({ view, team, onPlaceSpecial, onShuffle, onReset, onReady, onExit }: SetupScreenProps) {
  const theme = TEAM_THEME[team];
  const opponent: Team = team === 'red' ? 'blue' : 'red';
  const isReady = view.readiness[team];
  const [zoneStart, zoneEnd] = ZONE_ROWS[team];
  const [pulsePosition, setPulsePosition] = useState<Position | null>(null);
  const [confirmingExit, setConfirmingExit] = useState(false);
  const seed = gameSeed(view);

  // Skips straight to 'done' (no animation, no sound, board just appears fully populated) for a
  // reduced-motion visitor, or a refresh mid-setup — a page reload rejoins the same room (see
  // rejoin.ts) rather than starting a new one, and the intro has already played once for it.
  // Lazy initializer, so this is decided once, before the very first paint, rather than flashing
  // the intro's hidden state first and correcting a frame later.
  const [introStage, setIntroStage] = useState<IntroStage>(() =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches || hasSeenSetupIntro(view.roomCode)
      ? 'done'
      : 'hidden',
  );
  const introDone = introStage === 'done';

  useEffect(() => {
    if (introStage !== 'hidden') return; // already 'done' — the reduced-motion/already-seen skip above
    // Marked the moment the intro is committed to playing, not once it finishes — a refresh
    // partway through should resume at 'done', not replay from the start.
    markSetupIntroSeen(view.roomCode);
    const timers: ReturnType<typeof setTimeout>[] = [];
    timers.push(
      setTimeout(() => {
        setIntroStage('entering');
        play('intro.swoosh');
        // One footfall per wobble cycle — BoardGrid.css's introBodyWobble/introHeadWobble run a
        // fixed 10 iterations of 0.3s (MARCH_STEP_MS) to cover the same INTRO_WAVE_MS the march
        // takes, so this rides the exact same cadence rather than a separately-tuned one. A single
        // shared cue stands in for the whole dozen pieces landing together — one footstep per
        // piece per beat would be an actual stampede.
        for (let at = MARCH_STEP_MS; at < INTRO_WAVE_MS; at += MARCH_STEP_MS) {
          timers.push(setTimeout(() => play('intro.march'), at));
        }
      }, INTRO_START_DELAY_MS),
    );
    timers.push(setTimeout(() => setIntroStage('done'), INTRO_START_DELAY_MS + INTRO_WAVE_MS));
    return () => timers.forEach(clearTimeout);
    // Runs once, off the fixed schedule above — not meant to react to anything else changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ownPieces = view.pieces.filter((p) => p.team === team);
  const ownKing = ownPieces.find((p) => p.kind === 'king');
  const ownTrap = ownPieces.find((p) => p.kind === 'trap');
  const step: 'king' | 'trap' | 'ready' = !ownKing ? 'king' : !ownTrap ? 'trap' : 'ready';

  useEffect(() => {
    if (!pulsePosition) return;
    const timer = setTimeout(() => setPulsePosition(null), PULSE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [pulsePosition]);

  const handleExit = () => setConfirmingExit(true);

  /** A tile can take the next designation only if it's your own piece and still unassigned. */
  const isDesignatable = (actual: Position): boolean => {
    if (!introDone || isReady || step === 'ready') return false;
    if (actual.row < zoneStart || actual.row > zoneEnd) return false;
    const occupant = ownPieces.find((p) => p.position.row === actual.row && p.position.col === actual.col);
    return occupant?.kind === 'unassigned';
  };

  /** A tile holding one of the other side's pieces. Not designatable, but worth a word back —
   *  a silent no-op reads as the game being broken rather than as the tap being wrong. */
  const isOpponentTile = (actual: Position): boolean =>
    view.pieces.some(
      (p) => p.team !== team && p.alive && p.position.row === actual.row && p.position.col === actual.col,
    );

  const [misclick, setMisclick] = useState(false);
  const misclickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (misclickTimer.current) clearTimeout(misclickTimer.current); }, []);

  const handleTileClick = (actual: Position) => {
    // Inert for the length of the march-in intro — including the misclick warning below, not
    // just placement, so a tap during the animation does nothing at all rather than half-reacting.
    if (!introDone) return;
    if (step === 'ready') return;

    if (!isDesignatable(actual)) {
      if (!isOpponentTile(actual)) return;
      play('setup.wrong-side');
      setMisclick(true);
      if (misclickTimer.current) clearTimeout(misclickTimer.current);
      misclickTimer.current = setTimeout(() => setMisclick(false), 2600);
      return;
    }

    setMisclick(false);
    play(step === 'king' ? 'setup.king' : 'setup.trap');
    onPlaceSpecial(step, actual);
    setPulsePosition(actual);
  };

  return (
    <div className="setup-screen">
      {/* The pill rides above the timer, but as an overlay rather than another row: it is absolutely
          positioned inside this wrapper (see .setup-header-stack), so it adds nothing to the flex
          column and the board below stays exactly where it was. The slot it used to occupy under
          the board is now an empty spacer of the same height, which is what holds that. */}
      <div className="setup-header-stack">
        <div className="phase-pill setup-phase-pill" style={{ background: theme.solid }}>
          שלב סידור הלוח
        </div>
        <ScoreHeader
        team={team}
        pieces={view.pieces}
        center={
          <CountdownRing
            // Held at a full ring showing the plain starting number throughout the intro — the
            // real deadline (extended by SETUP_INTRO_MS server-side, see Room.ts) would otherwise
            // read a few seconds over SETUP_SECONDS for this brief window, which the ring's own
            // fraction clamps visually but the digit itself would still show, and counting "62...
            // 61... 60" before settling into the real countdown reads as a glitch rather than the
            // held-steady "nothing's ticking yet" this is going for.
            deadline={introDone ? view.setupDeadline : null}
            totalSeconds={SETUP_SECONDS}
            color={theme.solid}
            size={88}
            numberWeight={500}
            numberSize="2.4rem"
            fallbackLabel={String(SETUP_SECONDS)}
            // Just a number, not a word like GameBoard's "FIGHT" — it should look exactly like the
            // real countdown digit it turns into, not a shrunken placeholder (CountdownRing's
            // default fallbackScale is sized for that longer word).
            fallbackScale={1}
          />
        }
        />
      </div>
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

      <div className="setup-board-area">
        <BoardGrid
          team={team}
          seed={seed}
          getPieceAt={(actual) => view.pieces.find((p) => p.position.row === actual.row && p.position.col === actual.col)}
          isClickable={(actual) => introDone && (isDesignatable(actual) || isOpponentTile(actual))}
          isLegalTarget={isDesignatable}
          onTileClick={handleTileClick}
          pulsePosition={pulsePosition}
          introStage={introStage}
          raiseDuringIntro={!introDone}
        />

        {introDone && !isReady && step !== 'ready' && (
          <div
            className={`setup-onboard-banner${misclick ? ' setup-onboard-banner-warn' : ''}`}
            // The team colours are dropped while correcting, so the warn class's own red isn't
            // fighting an inline style it can't override.
            style={misclick ? undefined : { borderColor: theme.border, color: theme.text }}
          >
            {misclick ? (
              '⚠️ הלו, צריך לבחור מתוך האנשים שלך כאן למטה ולא מהצד השני'
            ) : (
              <>
                {step === 'king' && '👑 בחרו את המלך'}
                {step === 'trap' && '🪤 בחרו את המלכודת'}
              </>
            )}
          </div>
        )}

        {!isReady && step === 'ready' && (
          <div className="setup-onboard-buttons">
            <button type="button" className="btn-primary setup-btn-onboard setup-btn-onboard-start" onClick={onReady}>
              {/* Stroke-only on currentColor, which on .btn-primary is the near-black #1a1a2e. */}
              <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 6.2 18.5 12 9 17.8Z" />
              </svg>
              <span>להתחיל לשחק</span>
            </button>
            <button type="button" className="btn-secondary setup-btn-onboard setup-btn-onboard-shuffle"
              onClick={() => {
                play('setup.shuffle');
                onShuffle();
              }}>
              {/* Two paths crossing, with their arrowheads kept separate so a stroke join can't
                  pull the heads out of shape at this size. */}
              <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 6h3.6l10 12H21M3 18h3.6l2.7-3.2M14.4 9.2 16.6 6H21" />
                <path d="m18.4 3.4 2.6 2.6-2.6 2.6M18.4 15.4l2.6 2.6-2.6 2.6" />
              </svg>
              <span>ערבוב כלי נשק</span>
            </button>
            {/* Hands every piece back its blank slate, so the King and Trap can be picked again.
                No confirmation: nothing is lost that a second tap can't redo, and the whole point
                is that it's quicker than restarting. `step` reads off view.pieces, so the banner
                goes back to asking for the King on its own once the new state lands. */}
            <button type="button" className="btn-secondary setup-btn-onboard setup-btn-onboard-reset"
              onClick={() => {
                play('ui.tap');
                setMisclick(false);
                setPulsePosition(null);
                onReset();
              }}>
              {/* An arc left open at the top right, with the arrowhead closing it — the usual
                  "start over" glyph. */}
              <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20.5 12a8.5 8.5 0 1 1-2.9-6.4" />
                <path d="M20.6 3.6V9h-5.4" />
              </svg>
              <span>איפוס</span>
            </button>
          </div>
        )}
      </div>

      {/* The slot the pill used to fill. Empty now, and kept at exactly its height so the board
          and score-header still land at the same y here as they do on the game board — the
          invariant .phase-pill-spacer exists for over there. */}
      <div className="phase-pill-spacer" />

      <HowToPlayButton />

      {isReady && (
        <LockedInOverlay subtitle="עכשיו, מחכים לצד השני...">
          {!view.readiness[opponent] && (
            <CountdownRing deadline={view.setupDeadline} totalSeconds={SETUP_SECONDS} color={theme.solid} size={56} />
          )}
          <p className="locked-in-hint">
            {view.readiness[opponent] ? 'שני הצדדים מוכנים, המשחק מתחיל...' : 'ברגע שהצד השני יסיים להתארגן נתחיל'}
          </p>
        </LockedInOverlay>
      )}
    </div>
  );
}
