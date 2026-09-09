/**
 * Whether the game makes any sound at all — one switch.
 *
 * There used to be a separate background-music channel alongside this one. The game has no
 * background music left to gate (the lobby's loop was removed outright), and the result screen's
 * win/lose track is sound feedback like a fight's fanfare or a piece's footstep, not a "mood"
 * decision distinct from the rest — so a second channel had nothing left to control that this one
 * doesn't already cover.
 *
 * Kept in its own module rather than in sfx.ts or music.ts because both need it and those two must
 * not import each other — music.ts streams through an <audio> element that sfx.ts's gain node has
 * no control over, which is exactly why they were separate to begin with.
 *
 * Values are cached in memory: `play()` asks whether it is silenced dozens of times a match, and
 * that has no business hitting localStorage each time.
 */

const KEY = {
  // Unchanged from when this was the effects-only channel, so a returning visitor's existing
  // choice carries over as the new single "sound" preference rather than resetting to the default.
  sfx: 'rps-politika:sfx',
  /** Retired. Read once, so someone who muted the game back when it was a single switch opens it
   *  silent rather than sound springing back on. */
  legacyMute: 'rps-politika:muted',
} as const;

function read(key: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : stored === '1';
  } catch {
    // Private mode, or storage blocked. The default is what a first-time visitor gets.
    return fallback;
  }
}

function write(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // The preference just won't survive the tab. Not worth telling anyone about.
  }
}

const legacyMuted = read(KEY.legacyMute, false);

/** Sound is feedback — a tap, a clash, a win — and a game that answers you is worth arriving
 *  switched on, so this defaults true (unless a standing mute from the old single switch says
 *  otherwise). */
let sfxOn = read(KEY.sfx, !legacyMuted);

/** How the splash toggle and the in-game/main-menu switches should all read when they first
 *  appear. */
export function currentSfxOn(): boolean {
  return sfxOn;
}

export function setSfxPref(next: boolean): void {
  sfxOn = next;
  write(KEY.sfx, next);
}

/** Whether anything should currently make a sound at all. */
export function sfxSilenced(): boolean {
  return !sfxOn;
}
