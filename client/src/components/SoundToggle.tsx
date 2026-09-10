import { useState } from 'react';
import { currentSfxOn } from '../utils/audioPrefs';
import { play, setSfxOn } from '../utils/sfx';
import { trackSoundOff } from '../utils/analytics';
import './SoundToggle.css';

/**
 * The in-game sound icon — shown only once a match exists (see App.tsx), for muting mid-game
 * without leaving the board. A single switch rather than a menu: there is only one sound
 * preference now (see audioPrefs), so a dropdown would have nothing left to hold. setSfxOn alone
 * is enough to mute a result track already playing on the gameover screen too — it's on the same
 * shared gain node as every other cue now (see GameOverScreen), not a separate <audio> element
 * that needed its own explicit sync.
 */
export function SoundToggle() {
  const [on, setOn] = useState(currentSfxOn);

  const toggle = () => {
    const next = !on;
    setSfxOn(next);
    setOn(next);
    // Switching on confirms itself with the very sound it just enabled (the same click every
    // board piece uses); switching off can't, and doesn't need to.
    if (next) play('piece.select');
    else trackSoundOff();
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="סאונד"
      className="sound-toggle"
      onClick={toggle}
    >
      <span className="sound-toggle-icon">{on ? '🔊' : '🔇'}</span>
    </button>
  );
}
