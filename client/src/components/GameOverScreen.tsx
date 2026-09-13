import { useEffect, useRef, useState } from 'react';
import type { GameEvent, Team } from 'shared';
import { TEAM_THEME } from '../data/theme';
import { GameOverEffects } from './GameOverEffects';
import { play, playClip } from '../utils/sfx';
import './GameOverScreen.css';

interface GameOverScreenProps {
  winner: Team;
  you: Team;
  /** Why the game ended — changes the detail line (e.g. no-moves-left vs. a captured king). */
  reason: GameEvent | null;
  onRematch: () => void;
  onBackToLobby: () => void;
  /** A bot has nobody to negotiate with — rematch stays the one-click action it always was.
   *  Only a human-vs-human room ever sets rematchOffer at all (see Room.ts). */
  vsBot: boolean;
  /** The team currently waiting on the other side to accept a rematch, or null when no offer is
   *  outstanding. Mirrors GameState.rematchOffer. */
  rematchOffer: Team | null;
  /** False once the opponent's socket has actually closed — proposing a rematch to someone who
   *  isn't there anymore would just leave the button waiting forever, so this heads it off before
   *  the click rather than after. */
  opponentConnected: boolean;
}

/** win/lose, as gain values on the shared sfx graph — same numbers the old <audio>-element
 *  version used (see the removed music.ts). */
const RESULT_GAIN = { win: 0.44, lose: 0.4 };

export function GameOverScreen({
  winner,
  you,
  reason,
  onRematch,
  onBackToLobby,
  vsBot,
  rematchOffer,
  opponentConnected,
}: GameOverScreenProps) {
  const theme = TEAM_THEME[winner];
  const won = winner === you;
  const opponent: Team = you === 'red' ? 'blue' : 'red';
  const opponentGone = !vsBot && !opponentConnected;
  const iOffered = !vsBot && !opponentGone && rematchOffer === you;
  const theyOffered = !vsBot && !opponentGone && rematchOffer === opponent;

  // A negotiation that was live and then wasn't — either side leaving cancels it (see Room.ts's
  // detach) — reads as "cancelled" rather than silently reverting to the plain button. Once shown,
  // it stays: whoever left is gone for good, there's no third offer coming to un-cancel it.
  const [cancelled, setCancelled] = useState(false);
  const prevOfferRef = useRef(rematchOffer);
  useEffect(() => {
    if (prevOfferRef.current !== null && rematchOffer === null) setCancelled(true);
    prevOfferRef.current = rematchOffer;
  }, [rematchOffer]);

  // The waiting side's own ellipsis loader (". / .. / ...") — CSS alone can't cycle discrete text
  // content smoothly across browsers, so this just ticks a small counter on an interval that only
  // ever runs while actually waiting.
  const [dotCount, setDotCount] = useState(1);
  useEffect(() => {
    if (!iOffered) return;
    const id = setInterval(() => setDotCount((d) => (d % 3) + 1), 500);
    return () => clearInterval(id);
  }, [iOffered]);
  // Two different victory tracks, one coin-flip pick per game-over screen — rolled once via a lazy
  // initializer (not on every render) so a re-render never swaps the track out from under a replay
  // already in progress. Losing still only has the one track.
  const [stem] = useState(() => (won ? (Math.random() < 0.5 ? 'loop.win' : 'loop.win2') : 'loop.lose'));
  const gain = won ? RESULT_GAIN.win : RESULT_GAIN.lose;
  // Whether the automatic play-through has finished — the replay link stays reserved-but-invisible
  // until then, on both the win and the lose screen alike, so there is never a moment where tapping
  // it would double up on the copy still playing underneath.
  const [ended, setEnded] = useState(false);
  // While a manual replay is playing — disables the link so a second tap can't start a second,
  // overlapping copy of the same clip.
  const [replaying, setReplaying] = useState(false);
  const nodeRef = useRef<AudioBufferSourceNode | null>(null);

  // Treated as a sound effect (see sfx.ts's playClip), not the separate streamed <audio> element
  // this used to be: GameBoard prefetches both loop.win and loop.lose the moment a match actually
  // starts (see there), seconds to minutes before either could be needed, so by the time this
  // screen mounts the clip is already decoded and this starts instantly — no fetch to wait on, and
  // no separate "is autoplay allowed yet" question either, since the same AudioContext every other
  // sfx cue already plays through was resumed by the match's very first tap.
  useEffect(() => {
    const node = playClip(stem, gain);
    if (!node) return;
    nodeRef.current = node;
    node.onended = () => {
      setEnded(true);
      nodeRef.current = null;
    };
    return () => {
      // Only stop a copy still genuinely playing — calling stop() on one that already finished
      // (onended already fired, nodeRef cleared) throws.
      nodeRef.current?.stop();
      nodeRef.current = null;
    };
    // Deliberately once per mount: `winner` is fixed for the life of this screen (a rematch/new
    // game unmounts it entirely), so there is nothing to re-run this for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stopped the instant either action is taken, rather than waiting on the unmount this screen is
  // about to get anyway: "back to lobby" unmounts locally right away regardless, but a rematch
  // (propose or accept) only unmounts once the server round-trip actually lands — without this the
  // song would keep playing audibly for that gap instead of cutting the moment you act.
  const stopSong = () => {
    nodeRef.current?.stop();
    nodeRef.current = null;
  };

  const replay = () => {
    if (replaying) return;
    setReplaying(true);
    const node = playClip(stem, gain);
    if (!node) {
      // Didn't have the gesture/buffer this instant — don't leave the link stuck disabled forever.
      setReplaying(false);
      return;
    }
    nodeRef.current = node;
    node.onended = () => {
      setReplaying(false);
      nodeRef.current = null;
    };
  };

  const detail =
    // Only the opponent ever sees a resignation: exiting resigns and then leaves, which clears the
    // room and puts the resigner on the home screen before this could render. If exit ever stops
    // leaving, this needs its losing half back.
    reason?.type === 'resigned'
      ? 'היריב שלך פרש מהחיים הפוליטיים'
      : reason?.type === 'no-moves-left'
        ? won
          ? 'ליריב שלך אין יותר אפשרויות לזוז'
          : 'סונדלת, אין לך יותר אפשרויות לזוז'
        : won
          ? 'העפת את המלך מכיסא השלטון וניצחת בבחירות'
          : `${theme.label} מצאה את המלך\nולקחה את הבחירות`;

  return (
    <div className="gameover-screen">
      <GameOverEffects winner={winner} won={won} />
      <div className="gameover-panel panel">
        <div className="gameover-emoji">{won ? '🏆' : '🏳️'}</div>
        <h1 className="gradient-heading">{won ? 'קולולו! ניצחת' : 'הפסדתם'}</h1>
        <p className="gameover-detail" style={{ color: theme.text }}>
          {detail}
        </p>
        <div className="gameover-actions">
          <button
            type="button"
            className="btn-secondary btn-with-icon"
            onClick={() => {
              stopSong();
              play('piece.select');
              onBackToLobby();
            }}
          >
            {/* First in the DOM, which in this RTL layout puts it at the start of the words. */}
            <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3.2 11.2 12 4l8.8 7.2" />
              <path d="M5.6 9.8V20h12.8V9.8" />
              <path d="M9.8 20v-5.2h4.4V20" />
            </svg>
            <span>לך הביתה</span>
          </button>
          <button
            type="button"
            className="btn-primary btn-with-icon"
            onClick={() => {
              stopSong();
              onRematch();
            }}
            disabled={iOffered || cancelled || opponentGone}
          >
            {/* Replaces a 🔁, which rendered as a coloured emoji at whatever the device's font
                decided — this takes the button's own near-black ink like every other button glyph. */}
            <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20.4 12a8.4 8.4 0 1 1-2.7-6.2" />
              <path d="M20.7 4.3v4.4h-4.4" />
            </svg>
            {/* The opponent's own offer is standing there waiting on this exact click to accept
                it — "יאללה" says that plainly, instead of leaving up the same "סבב נוסף?" a fresh
                proposal would show. */}
            <span>{theyOffered ? 'יאללה' : 'סבב נוסף?'}</span>
          </button>
        </div>
        {/* Reserves its line the same way the replay link below does, so the panel doesn't jump
            as this text comes and goes between the four states: nothing pending, I'm waiting on
            them, they're waiting on me, or whoever was waiting left. */}
        {!vsBot && (
          <p
            className={[
              'gameover-rematch-status',
              iOffered || theyOffered || cancelled || opponentGone ? '' : 'gameover-rematch-status-hidden',
              // Only the live incoming offer blinks — it's the one state that's actually asking
              // for a click, the others (waiting, cancelled, gone) are just status to read.
              theyOffered ? 'gameover-rematch-status-blink' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {cancelled
              ? 'הצד השני ביטל את ההזמנה'
              : opponentGone
                ? 'הצד השני פרש מהזירה הפוליטית'
                : iOffered
                  ? `ממתין לאישור הצד השני למשחק חוזר${'.'.repeat(dotCount)}`
                  : theyOffered
                    ? 'הצד השני מציע משחק חוזר'
                    : ''}
          </p>
        )}
        {/* Always mounted, not just once ended — a link that pops in out of nowhere shifts the
            panel taller under it; reserving the line from the start keeps the buttons above it
            still. Invisible rather than unusable until the loop actually finishes, then a plain
            text link (not another button — this is a minor, optional replay, not a third action
            competing with "לך הביתה"/"סבב נוסף?" above it), disabled again for as long as a replay
            it started is still playing. */}
        <button
          type="button"
          className={`gameover-replay-link${ended ? '' : ' gameover-replay-link-hidden'}`}
          disabled={!ended || replaying}
          onClick={replay}
        >
          לשמוע שוב?
        </button>
      </div>
    </div>
  );
}
