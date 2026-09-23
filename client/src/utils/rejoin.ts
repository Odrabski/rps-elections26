import type { Team } from 'shared';

const STORAGE_KEY = 'rps-politika-session';

export interface StoredSession {
  roomCode: string;
  token: string;
  team: Team;
}

// sessionStorage, not localStorage: it's scoped to this one tab, so a page refresh rejoins
// the same game, but opening a second tab doesn't silently hijack the first tab's session
// (localStorage is shared across all tabs of the same origin and did exactly that).
export function loadSession(): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: StoredSession): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage failures (private browsing, quota, etc.) — rejoin just won't work.
  }
}

export function clearSession(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

const INTRO_SEEN_KEY = 'rps-politika-intro-seen';

/** Whether the setup screen's one-time "soldiers march onto the board" intro has already played
 * for this room in this tab — a page refresh mid-setup rejoins the same room (see loadSession
 * above) but shouldn't replay the animation a second time. Keyed by room code, not just a bare
 * flag, so a genuinely new match still gets its own intro. sessionStorage for the same reason as
 * the session itself: scoped to this tab, not shared across tabs. */
export function hasSeenSetupIntro(roomCode: string): boolean {
  try {
    return sessionStorage.getItem(INTRO_SEEN_KEY) === roomCode;
  } catch {
    return false;
  }
}

export function markSetupIntroSeen(roomCode: string): void {
  try {
    sessionStorage.setItem(INTRO_SEEN_KEY, roomCode);
  } catch {
    // Ignore storage failures — worst case the intro replays once.
  }
}
