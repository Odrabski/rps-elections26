import { useEffect, useRef, useState } from 'react';
import type { GameEvent, Team } from 'shared';
import { TEAM_THEME } from '../data/theme';
import { GameOverEffects } from './GameOverEffects';
import { setMusicEndedCallback } from '../utils/music';
import { play } from '../utils/sfx';
import './GameOverScreen.css';

interface GameOverScreenProps {
  winner: Team;
  you: Team;
  /** Why the game ended — changes the detail line (e.g. no-moves-left vs. a captured king). */
  reason: GameEvent | null;
  onRematch: () => void;
  onBackToLobby: () => void;
}

export function GameOverScreen({ winner, you, reason, onRematch, onBackToLobby }: GameOverScreenProps) {
  const theme = TEAM_THEME[winner];
  const won = winner === you;
  // Whether the automatic loop (see music.ts) has played through once — the replay link stays
  // reserved-but-invisible until then, on both the win and the lose screen alike, so there is
  // never a moment where tapping it would double up on the loop still playing underneath.
  const [musicEnded, setMusicEnded] = useState(false);
  // While a manual replay is playing — disables the link so a second tap can't start a
  // second, overlapping copy of the same clip.
  const [replaying, setReplaying] = useState(false);
  const replayAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setMusicEndedCallback(() => setMusicEnded(true));
    return () => setMusicEndedCallback(null);
  }, []);

  // Stops a replay left running if the player leaves the screen mid-playback (rematch, home).
  useEffect(() => () => replayAudioRef.current?.pause(), []);

  const replay = () => {
    if (replaying) return;
    setReplaying(true);
    const audio = new Audio(won ? '/sfx/loop.win.mp3' : '/sfx/loop.lose.mp3');
    audio.volume = won ? 0.44 : 0.4;
    audio.addEventListener('ended', () => setReplaying(false));
    replayAudioRef.current = audio;
    void audio.play();
  };

  // No sting here any more: the result screen has its own looping track (see music.ts), and a
  // one-shot on top of it fired at exactly the moment the loop started.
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
          <button type="button" className="btn-primary btn-with-icon" onClick={onRematch}>
            {/* Replaces a 🔁, which rendered as a coloured emoji at whatever the device's font
                decided — this takes the button's own near-black ink like every other button glyph. */}
            <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20.4 12a8.4 8.4 0 1 1-2.7-6.2" />
              <path d="M20.7 4.3v4.4h-4.4" />
            </svg>
            <span>סבב נוסף?</span>
          </button>
        </div>
        {/* Always mounted, not just once musicEnded — a link that pops in out of nowhere shifts
            the panel taller under it; reserving the line from the start keeps the buttons above
            it still. Invisible rather than unusable until the loop actually finishes, then a
            plain text link (not another button — this is a minor, optional replay, not a third
            action competing with "לך הביתה"/"סבב נוסף?" above it), disabled again for as long as
            a replay it started is still playing. */}
        <button
          type="button"
          className={`gameover-replay-link${musicEnded ? '' : ' gameover-replay-link-hidden'}`}
          disabled={!musicEnded || replaying}
          onClick={replay}
        >
          לשמוע שוב?
        </button>
      </div>
    </div>
  );
}
