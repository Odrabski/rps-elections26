/**
 * Sound effects.
 *
 * The clips are Kenney's CC0 game-audio packs (kenney.nl) — public domain, no attribution, free
 * for commercial use. Sources and the id-to-file mapping live in tools/sfx-manifest.json, and
 * tools/build-sfx.sh converts them into the mp3s under public/sfx.
 *
 * The surface is deliberately one `play(name)` call and the names describe *events* rather than
 * sounds, so re-cutting a clip never touches game code.
 *
 * Nothing here throws into a caller: audio is decoration, and a browser that refuses it (autoplay
 * policy, no output device, an old WebView) must never take a move with it.
 */

import { setSfxPref, sfxSilenced } from './audioPrefs';

/** Every cue, and how many numbered variants each has on disk. Frequent cues get several so a
 *  sound heard 40-80 times a game doesn't wear a hole in the player. */
const CUES = {
  'ui.tap': 1,
  'ui.error': 1,
  'team.pick': 1,
  'lobby.opponent-joined': 1,
  'setup.king': 1,
  'setup.trap': 1,
  'setup.wrong-side': 1,
  'setup.shuffle': 1,
  'setup.begin': 1,
  // The setup screen's own soldier march-in intro.
  'intro.swoosh': 1,
  // One shared footfall per wobble cycle, standing in for the whole dozen marching pieces at
  // once — see SetupScreen's own MARCH_STEP_MS. A few variants since it repeats ~9 times a game.
  'intro.march': 3,
  'piece.select': 4,
  'move.step': 2,
  'move.opponent': 2,
  'clash.impact': 1,
  'fight.fanfare': 1,
  'fight.throw': 1,
  // Ten, because they land three or four to a fight and a repeat inside one scuffle is
  // instantly audible.
  'fight.punch': 10,
  'fight.start': 1,
  'fight.win-fanfare': 1,
  'fight.lose-fanfare': 1,
  'fight.win': 1,
  'fight.lose': 1,
  'fight.tie': 1,
  'tie.pick': 1,
  'trap.spring': 1,
  'king.captured': 1,
  'king.crown': 1,
  'result.win': 1,
  'result.lose': 1,
} as const;

export type Sfx = keyof typeof CUES;

/** Per-cue gain. The clips come from different packs at different levels, and the loud ones are
 *  the ones you hear most — trimming here is easier than re-cutting the files. */
const GAIN: Partial<Record<Sfx, number>> = {
  'fight.start': 0.85,
  'piece.select': 0.5,
  'move.step': 0.45,
  'move.opponent': 0.45,
  // Punchy and close by design (kenney_impact-sounds' concrete footsteps) — trimmed down since it
  // repeats every 300ms for most of the intro and has no other cue playing over it to blend into.
  'intro.march': 0.5,
  'ui.tap': 0.5,
  'setup.wrong-side': 0.6,
  'setup.shuffle': 0.7,
  'clash.impact': 0.8,
  'fight.fanfare': 0.7,
  'fight.win-fanfare': 0.3,
  // Several overlap inside the cloud beat, so each one sits below where a single hit would.
  'fight.punch': 0.5,
  // Half level, deliberately: the loser's flourish should register without competing with the
  // announcement of who beat them.
  'fight.lose-fanfare': 0.5,
  'king.captured': 0.9,
};

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
/** Decoded clips, keyed by file stem. Populated lazily; a cue that hasn't loaded yet is skipped
 *  rather than delayed, since a late sound is worse than none. */
const buffers = new Map<string, AudioBuffer>();
const loading = new Set<string>();
/** The variant each cue played last, so the next pick can avoid it — see play(). */
const lastStem = new Map<string, string>();
/** Winner calls kept between fights. Four covers the current fight's two and the one before it,
 *  so a rematch against the same pieces still plays instantly. */
const MAX_CACHED_WIN_CALLS = 4;

/** Silenced by the "צלילים" channel being off — set on the splash, or from the speaker menu. Read
 *  through audioPrefs rather than cached here, so a change takes effect immediately. */
function silenced(): boolean {
  return sfxSilenced();
}

/** Turns the effects channel on or off, from either place that offers the choice. Muting through
 *  the gain node rather than tearing the context down: it has to survive being switched back on
 *  mid-match, and re-creating it there would need another user gesture. */
export function setSfxOn(next: boolean): void {
  setSfxPref(next);
  if (master) master.gain.value = next ? 1 : 0;
  if (next) void preload();
}

/**
 * Browsers refuse to start an AudioContext before a user gesture, so this runs lazily on the first
 * sound rather than at import — by which point a click has always happened. A context created too
 * early lands 'suspended' and stays there.
 */
function audio(): { ctx: AudioContext; master: GainNode } | null {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
      master = ctx.createGain();
      master.gain.value = silenced() ? 0 : 1;
      master.connect(ctx.destination);
    } catch {
      ctx = null;
      return null;
    }
  }
  // Returning from a backgrounded tab leaves the context suspended; without this every later
  // sound is silently dropped.
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  return master ? { ctx, master } : null;
}

function fileStems(name: Sfx): string[] {
  const count = CUES[name];
  return count === 1 ? [name] : Array.from({ length: count }, (_, i) => `${name}.${i + 1}`);
}

async function loadClip(stem: string): Promise<void> {
  if (buffers.has(stem) || loading.has(stem)) return;
  const a = audio();
  if (!a) return;
  loading.add(stem);
  try {
    const res = await fetch(`/sfx/${stem}.mp3`);
    if (!res.ok) return;
    // decodeAudioData is the one place Safari still wants the callback form, so it's promisified
    // rather than awaited directly.
    const bytes = await res.arrayBuffer();
    const buf = await new Promise<AudioBuffer>((resolve, reject) =>
      a.ctx.decodeAudioData(bytes, resolve, reject),
    );
    buffers.set(stem, buf);
  } catch {
    // A clip that won't load simply stays silent.
  } finally {
    loading.delete(stem);
  }
}

/**
 * Warms the cache. Called on the first interaction rather than at startup: it has no business
 * competing with the splash art for a visitor who may never press anything.
 *
 * All 40 stems, deliberately. Decoded they come to roughly 5.5MB of Float32 — far more than the
 * 124KB they weigh on disk — but `play()` will not sound a clip it has to fetch first (a cue that
 * lands 200ms after the moment reads as a glitch), so anything left out here is silent the first
 * time it happens. For one-shot cues like king.captured that first time is the only one that
 * matters. The winner calls are the exception and stay out of this sweep: there are 30 of them,
 * any match needs two, and prefetchClip pulls those seconds ahead of the reveal.
 */
export function preload(): void {
  if (silenced()) return;
  for (const name of Object.keys(CUES) as Sfx[]) for (const stem of fileStems(name)) void loadClip(stem);
}

/**
 * The winner announcements ("BIBI WINS"), one file per portrait.
 *
 * Deliberately outside CUES: there are 30 of them and any given match can only ever need a
 * handful, so preloading them all would cost 252KB for two seconds of audio. Instead FightSequence
 * prefetches just the two portraits actually in the ring, seconds before the reveal needs them.
 */
export function prefetchClip(stem: string): void {
  if (silenced()) return;
  // Drop the calls from earlier fights first. Two are wanted per fight and each is ~300KB decoded,
  // so across a long session of rematches this map would otherwise creep toward the weight of every
  // clip in the game put together.
  if (buffers.size > 0) {
    const stale = [...buffers.keys()].filter((k) => k.startsWith('win.') && k !== stem);
    while (stale.length > MAX_CACHED_WIN_CALLS) {
      const drop = stale.shift();
      if (drop) buffers.delete(drop);
    }
  }
  void loadClip(stem);
}

/**
 * Warms one cue ahead of the moment it will actually be needed — for the one cue that is, itself,
 * the very first thing any session ever plays (the splash's own play button, see SplashScreen).
 * play() deliberately never sounds a cue on its first, uncached call (see there), which means that
 * particular tap would otherwise be silent on every single visit: nothing has requested this cue
 * before, so it can never be warm by the time of the very interaction that starts the game.
 */
export function prefetch(name: Sfx): void {
  if (silenced()) return;
  for (const stem of fileStems(name)) void loadClip(stem);
}

/**
 * Same warm-up as prefetch(), but ignores the current mute state — for the splash's own start
 * button specifically (see SplashScreen), which is the one place `prefetch`'s silenced() gate
 * defeats its own purpose: a *returning* visitor whose stored preference is muted has that gate
 * true when this runs, so the cue is never warmed — and their "start with sound" click, a moment
 * later, calls play() before the async decode preload() kicks off there can possibly finish,
 * landing silent on the one click whose whole point is turning sound on. Decoding a few KB ahead
 * of time costs nothing if they stay muted (play() still checks silenced() before ever using it),
 * so there's no reason to gate this one warm-up the way every other prefetch call is.
 */
export function prefetchIgnoringMute(name: Sfx): void {
  for (const stem of fileStems(name)) void loadClip(stem);
}

/**
 * Plays a clip by filename stem. Returns null if it isn't loaded yet, so the caller can fall back
 * to an ordinary cue rather than have the moment pass in silence — the same "a late sound is worse
 * than none" rule play() follows. Returns the playing node itself (truthy) on success, rather than
 * a bare boolean, so a caller that needs to know when a long clip finishes (the result screen's own
 * track, `.onended`) or stop it early (leaving mid-playback) can — see GameOverScreen.
 */
export function playClip(stem: string, gain = 1): AudioBufferSourceNode | null {
  if (silenced()) return null;
  try {
    const a = audio();
    if (!a) return null;
    const buf = buffers.get(stem);
    if (!buf) {
      void loadClip(stem);
      return null;
    }
    const src = a.ctx.createBufferSource();
    src.buffer = buf;
    const g = a.ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(a.master);
    src.start();
    return src;
  } catch {
    return null;
  }
}

export function play(name: Sfx): void {
  if (silenced()) return;
  try {
    const a = audio();
    if (!a) return;
    let stems = fileStems(name);
    // Don't repeat the variant just played. Uniform random draws collide far more often than
    // people expect — four punches from eight samples repeat about 40% of the time, and inside a
    // single scuffle that is instantly audible. Only applied from three variants up: with two,
    // excluding the last one is strict alternation, which is its own kind of obvious.
    if (stems.length >= 3) {
      const previous = lastStem.get(name);
      const fresh = stems.filter((s) => s !== previous);
      if (fresh.length > 0) stems = fresh;
    }
    const stem = stems[Math.floor(Math.random() * stems.length)];
    lastStem.set(name, stem);
    const buf = buffers.get(stem);
    if (!buf) {
      // First time for this cue: fetch it now so the *next* one is instant. Deliberately not
      // played on arrival — a sound that lands 200ms after the tap reads as a glitch.
      void loadClip(stem);
      return;
    }
    const src = a.ctx.createBufferSource();
    src.buffer = buf;
    const gain = a.ctx.createGain();
    gain.gain.value = GAIN[name] ?? 1;
    src.connect(gain);
    gain.connect(a.master);
    src.start();
  } catch {
    // A sound failing is never worth interrupting the game for.
  }
}
