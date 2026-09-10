/**
 * The result track (win/lose) plays once when a match ends, then shows a replay button.
 *
 * Deliberately one <audio> element rather than the Web Audio graph the effects use — these run a
 * couple of minutes' worth of decode at full quality, and streaming avoids holding that as a
 * resident AudioBuffer on devices already tight on memory (see the splash skip in App.tsx).
 *
 * Silence is decided by the single sound preference in audioPrefs, shared with the effects, but
 * applied separately here — this element is not in the graph their gain node controls, so
 * silencing it means pausing it.
 */

import { sfxSilenced } from './audioPrefs';

export type Track = 'win' | 'lose';

const SOURCES: Record<Track, string> = {
  win: '/sfx/loop.win.mp3',
  lose: '/sfx/loop.lose.mp3',
};

const VOLUME: Record<Track, number> = { win: 0.44, lose: 0.4 };

let el: HTMLAudioElement | null = null;
let current: Track | null = null;
let awaitingGesture = false;
let onEnded: (() => void) | null = null;

/** Silenced by the single sound preference being off — see audioPrefs, which both this and sfx.ts
 *  read so neither has to know about the other. */
function muted(): boolean {
  return sfxSilenced();
}

function element(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!el) {
    el = new Audio();
    // Nothing is fetched until a track is chosen, so the home screen pays for none of this and the
    // result tracks are only pulled once a game has actually ended.
    el.preload = 'none';
    el.addEventListener('ended', () => {
      if (onEnded) onEnded();
    });
  }
  return el;
}

function playWhenAllowed(a: HTMLAudioElement): void {
  void a.play().catch(() => {
    // Expected, not exceptional on a rejoin or a fast rematch: the browser may not have seen a
    // gesture yet in this particular tab lifetime. Retries on every gesture from here, not just
    // the next one — a single retry that also gets rejected (a stricter in-app browser, one that
    // needs more than one gesture to grant it) used to give up silently for the rest of that
    // playthrough, with nothing left watching for the gesture that would have unlocked it.
    if (awaitingGesture) return;
    awaitingGesture = true;
    const retry = () => {
      if (!current || muted()) return;
      void a
        .play()
        .then(() => {
          awaitingGesture = false;
          window.removeEventListener('pointerdown', retry);
          window.removeEventListener('keydown', retry);
        })
        .catch(() => {
          // Still no good — stay armed and wait for the next one.
        });
    };
    window.addEventListener('pointerdown', retry);
    window.addEventListener('keydown', retry);
  });
}

/**
 * Switches to a track, or to silence with null. Asking for the one already playing does nothing,
 * so this is safe to call straight from a render-driven effect.
 */
export function setTrack(next: Track | null): void {
  const a = element();
  if (!a || next === current) return;
  current = next;

  if (!next) {
    a.pause();
    return;
  }

  a.src = SOURCES[next];
  a.volume = VOLUME[next];
  // Each one starts from its beginning rather than wherever the last was cut off.
  a.currentTime = 0;
  if (!muted()) playWhenAllowed(a);
}

/** Register a callback to fire when a result track (win/lose) ends. */
export function setMusicEndedCallback(cb: (() => void) | null): void {
  onEnded = cb;
}

/** Syncs this element's own playback to the shared sound preference — pausing or resuming
 *  whatever result track might currently be playing. The preference itself is written by whichever
 *  control the player used (sfx.ts's setSfxOn); this only keeps this element in step with it, and
 *  is a separate call rather than importing sfx.ts, which would make the two modules import each
 *  other. */
export function setMusicOn(next: boolean): void {
  const a = element();
  if (!a) return;
  if (!next) a.pause();
  else if (current) playWhenAllowed(a);
}
