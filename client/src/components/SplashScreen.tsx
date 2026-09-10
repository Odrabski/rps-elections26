import { useEffect, useState } from 'react';
import { currentSfxOn } from '../utils/audioPrefs';
import { play, preload, prefetch, setSfxOn } from '../utils/sfx';
import { trackSoundOff } from '../utils/analytics';
import { AudioToggle } from './AudioToggle';
import './SplashScreen.css';

/** The art deserves a beat even on a fast connection, so the loader never flashes past. */
const MIN_LOADING_MS = 1400;
/** ...and never holds the player hostage to a stalled request either. */
const MAX_LOADING_MS = 7000;
const FADE_OUT_MS = 400;

/** What "loaded" actually means: the two images the very next screen paints. Everything else the
 *  game needs is fetched later, when a match starts (see utils/preloadAssets). */
const MENU_ART = ['/assets/background.webp', '/assets/logo.webp'];

interface SplashScreenProps {
  onDone: () => void;
}

function loadImage(src: string): Promise<void> {
  return new Promise((resolve) => {
    const img = new Image();
    // Resolve on failure too: a missing image is the menu's problem to render around, not a reason
    // to strand someone on the splash.
    img.onload = img.onerror = () => resolve();
    img.src = src;
  });
}

/**
 * Sits over everything while the menu's art loads, then offers the way in.
 *
 * The press matters beyond navigation: browsers refuse to start an AudioContext until the user has
 * interacted, so this is the gesture that lets the game make any sound at all. That is why the
 * sound toggle lives here rather than in a settings screen — the moment the player says "start" is
 * the only moment their choice can actually be acted on.
 */
export function SplashScreen({ onDone }: SplashScreenProps) {
  const [ready, setReady] = useState(false);
  const [fadingOut, setFadingOut] = useState(false);
  const [soundOn, setSoundOn] = useState(currentSfxOn);

  useEffect(() => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        setReady(true);
      }
    };
    const floor = new Promise((r) => setTimeout(r, MIN_LOADING_MS));
    void Promise.all([...MENU_ART.map(loadImage), floor]).then(finish);
    // Whatever happens to those requests, the button appears.
    const ceiling = setTimeout(finish, MAX_LOADING_MS);
    return () => clearTimeout(ceiling);
  }, []);

  // Warms the play button's own click cue as soon as it's about to appear — not on the click
  // itself. play() never sounds a cue's first, uncached play (see sfx.ts), and this button's tap
  // is structurally the very first thing any session ever plays: nothing could have warmed it
  // before now, so without this the button was reliably silent on every visit.
  useEffect(() => {
    if (ready) prefetch('team.pick');
  }, [ready]);

  useEffect(() => {
    if (!fadingOut) return;
    const timer = setTimeout(onDone, FADE_OUT_MS);
    return () => clearTimeout(timer);
  }, [fadingOut, onDone]);

  const start = () => {
    if (fadingOut) return;
    // All three inside the click: the browser grants audio permission to the gesture itself, not
    // to code that runs a moment later.
    setSfxOn(soundOn);
    preload();
    // Same click sound every main-menu button uses (see HomeScreen's startTeamPick), not the
    // generic ui.tap — this is the first of those buttons a player ever presses.
    play('team.pick');
    setFadingOut(true);
  };

  return (
    <div className={`splash-screen${fadingOut ? ' splash-screen-fading' : ''}`}>
      {/* Sits in the open stretch of path below the logo, where the art is deliberately empty. */}
      <div className="splash-controls">
        {ready ? (
          <>
            <button type="button" className="splash-play" onClick={start} aria-label="התחילו לשחק">
              <img src="/assets/play.webp" alt="" />
            </button>
            <div className="splash-toggles">
              <AudioToggle
                label="סאונד"
                on={soundOn}
                onToggle={() => {
                  if (soundOn) trackSoundOff();
                  setSoundOn(!soundOn);
                }}
              />
            </div>
          </>
        ) : (
          <div className="splash-loader">
            <span className="splash-spinner" />
            <span className="splash-loading-text">טוען...</span>
          </div>
        )}
      </div>
    </div>
  );
}

