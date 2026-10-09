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
      // stop() fires 'ended' exactly the same as actually reaching the end of the buffer does —
      // there is no way to tell the two apart from the event itself. Comparing against nodeRef is
      // what tells them apart: an intentional stop (below, or stopSong) clears it *before* calling
      // stop(), so by the time this fires the node it belongs to is no longer the current one, and
      // a stray "finished" is never mistaken for a real one. Without this, React StrictMode's
      // dev-only double-invoke (mount → cleanup → mount) called stop() on the first copy, which
      // fired 'ended' immediately and showed the replay link the instant the screen opened.
      if (nodeRef.current !== node) return;
      setEnded(true);
      nodeRef.current = null;
    };
    return () => {
      if (nodeRef.current === node) {
        nodeRef.current = null;
        node.stop();
      }
    };
    // Deliberately once per mount: `winner` is fixed for the life of this screen (a rematch/new
    // game unmounts it entirely), so there is nothing to re-run this for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stopped the instant either action is taken, rather than waiting on the unmount this screen is
  // about to get anyway: "back to lobby" unmounts locally right away regardless, but a rematch
  // (propose or accept) only unmounts once the server round-trip actually lands — without this the
  // song would keep playing audibly for that gap instead of cutting the moment you act. Clearing
  // nodeRef before stop() is what keeps this from being mistaken for a natural finish (see above).
  const stopSong = () => {
    const node = nodeRef.current;
    if (!node) return;
    nodeRef.current = null;
    node.stop();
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
      if (nodeRef.current !== node) return;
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
        <div className={`gameover-emoji${won ? ' gameover-emoji-shine' : ''}`}>{won ? '🏆' : '🏳️'}</div>
        <h1 className="gradient-heading">{won ? 'קולולו! ניצחת' : 'הפסדתם'}</h1>
        <p className="gameover-detail" style={{ color: theme.text }}>
          {detail}
        </p>
        {/* An incoming offer replaces the ordinary action row outright rather than just relabeling
            one button — accepting and declining are both full decisions here, not a rematch attempt
            and an unrelated exit that happen to be sitting next to each other. */}
        {theyOffered && <p className="gameover-invite-heading">הוזמנת למשחק חוזר!</p>}
        <div className="gameover-actions">
          {theyOffered ? (
            <>
              {/* First in the DOM, which in this RTL layout puts it at the start of the words —
                  same slot "לך הביתה" holds below, since declining is also a way out of this
                  screen. Sends the same onBackToLobby a plain exit does: the server's own detach
                  is what actually clears the offer and tells the other side, so declining needs no
                  message of its own. */}
              <button
                type="button"
                className="gameover-decline-btn btn-with-icon"
                onClick={() => {
                  stopSong();
                  play('piece.select');
                  onBackToLobby();
                }}
              >
                <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
                <span>לסרב</span>
              </button>
              <button
                type="button"
                className="gameover-accept-btn btn-with-icon"
                onClick={() => {
                  stopSong();
                  onRematch();
                }}
              >
                <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 12.5l4.5 4.5L19 7" />
                </svg>
                <span>לאשר</span>
              </button>
            </>
          ) : (
            <>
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
                disabled={iOffered || opponentGone}
              >
                {/* Replaces a 🔁, which rendered as a coloured emoji at whatever the device's font
                    decided — this takes the button's own near-black ink like every other button glyph. */}
                <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20.4 12a8.4 8.4 0 1 1-2.7-6.2" />
                  <path d="M20.7 4.3v4.4h-4.4" />
                </svg>
                <span>סבב נוסף?</span>
              </button>
            </>
          )}
        </div>
        {/* Reserves its line the same way the replay link below does, so the panel doesn't jump as
            this text comes and goes between its states: nothing pending, I'm waiting on them, or
            whoever was waiting on (or invited by) is simply gone. theyOffered has its own heading
            above instead of a line here — it's a decision, not a status to read. */}
        {!vsBot && !theyOffered && (
          <p className={`gameover-rematch-status${iOffered || opponentGone ? '' : ' gameover-rematch-status-hidden'}`}>
            {opponentGone
              ? 'הצד השני פרש מהזירה הפוליטית'
              : iOffered
                ? `ממתין לאישור הצד השני למשחק חוזר${'.'.repeat(dotCount)}`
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
