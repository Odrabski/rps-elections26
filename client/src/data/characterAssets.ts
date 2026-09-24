import {
  HIDDEN_BODY_ASSET,
  HIDDEN_HEAD_POOL,
  VICTORY_POSE_ASSET,
  KING_ASSET,
  KING_LABEL,
  SOLDIER_BACK_ASSET,
  SOLDIER_BACK_EXPOSED_ASSET,
  SOLDIER_BARE_BACK_ASSET,
  SOLDIER_HAND_ASSET,
  SOLDIER_IDK_ASSET,
  TRAP_ASSET,
  TRAP_HEAD_ASSET,
} from 'shared';
import type { ClientPieceView, RPSHand, Team } from 'shared';

/** A stable per-match identifier for seeding the disguise-head shuffle — the same for every
 * client all match long (the room code never changes; the setup deadline is set once, fresh,
 * when setup begins, and is never touched again), but different from one game to the next. */
export function gameSeed(view: { roomCode: string; setupDeadline: number | null }): string {
  return `${view.roomCode}:${view.setupDeadline ?? 0}`;
}

/** An opponent's soldier once its weapon is revealed to this viewer — front-facing, team + held hand. */
export function soldierHandAsset(team: Team, hand: RPSHand): string {
  return `/assets/pieces/${SOLDIER_HAND_ASSET[team][hand]}`;
}

/** The tie weapon-picker's "no pick yet" placeholder — a shrugging, headless body per team. */
export function soldierIdkAsset(team: Team): string {
  return `/assets/pieces/${SOLDIER_IDK_ASSET[team]}`;
}

/** Your own soldier, back-facing — `exposed` once that piece has actually fought. */
function soldierBackAsset(team: Team, hand: RPSHand, exposed: boolean): string {
  const table = exposed ? SOLDIER_BACK_EXPOSED_ASSET : SOLDIER_BACK_ASSET;
  return `/assets/pieces/${table[team][hand]}`;
}

// A tiny seeded PRNG (mulberry32) so the per-game head shuffle below is reproducible from the
// same seed on every client/render, without the server needing to track or send it explicitly.
function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates, seeded — same seed always produces the same permutation. */
function seededShuffle<T>(arr: T[], seed: string): T[] {
  const rand = mulberry32(hashString(seed));
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** A piece's fixed slot number (0-13) — every piece id is `${team}-piece-${index}`, regardless
 * of what role it ends up designated as. */
function pieceSlotIndex(id: string): number {
  const match = id.match(/-(\d+)$/);
  return match ? Number(match[1]) : 0;
}

/**
 * A per-piece disguise head from the team's rank-and-file pool. `seed` identifies the current
 * game (see `gameSeed` below) — the pool is shuffled once per (team, game) and each of the
 * team's 14 piece slots claims one shuffled entry, so a team whose pool is exactly 14 heads
 * (coalition) shows every single one exactly once per game; a smaller pool (opposition) cycles
 * through evenly instead of repeating unevenly the way a plain hash could.
 */
function hiddenHeadAsset(team: Team, id: string, seed: string): { asset: string; id: string } {
  const pool = shuffledPool(team, seed);
  const file = pool[pieceSlotIndex(id) % pool.length];
  return { asset: `/assets/pieces/${file}`, id: file.replace(/\.\w+$/, '') };
}

/**
 * The shuffle is deterministic in `(team, seed)` and both are fixed for an entire match — yet
 * `hiddenHeadAsset` runs once per piece per render, so the board was paying for ~28 identical
 * Fisher-Yates passes and 28 throwaway arrays every single time it redrew. Cached by that key
 * instead. Growth is bounded by seeds seen this session (one per match), each holding one small
 * array, so there's nothing here worth evicting.
 */
const shuffledPoolCache = new Map<string, readonly string[]>();

function shuffledPool(team: Team, seed: string): readonly string[] {
  const key = `${seed}:${team}`;
  const cached = shuffledPoolCache.get(key);
  if (cached) return cached;
  // Seeded with the cache key itself, exactly as before — same key in, same permutation out.
  const pool = seededShuffle(HIDDEN_HEAD_POOL[team], key);
  shuffledPoolCache.set(key, pool);
  return pool;
}

/** A piece's head portrait, regardless of ownership — used where a face is wanted even for
 * your own soldier (e.g. the tie-break popup), which otherwise never shows a face on the board. */
export function pieceHeadAsset(piece: ClientPieceView, seed: string): string {
  return hiddenHeadAsset(piece.team, piece.id, seed).asset;
}

/** Corrected display name per head portrait — keyed by the full headId (with its co_/op_
 * prefix). Falls back to the raw prefix-stripped, upper-cased filename for any id not listed
 * here, so a newly added portrait never ends up with a blank name. */
const HEAD_DISPLAY_NAME: Record<string, string> = {
  co_aryederi: 'DERI',
  co_asher: 'ASHER',
  co_bengvir: 'BEN-GVIR',
  co_bibi: 'BIBI',
  co_goldknopf: 'GOLDKNOPF',
  co_karii: 'KARHI',
  co_katz: 'KATZ',
  co_levin: 'LEVIN',
  co_miriregev: 'REGEV',
  co_rottman: 'ROTHMAN',
  co_saar: 'SAAR',
  co_smotrich: 'SMOTRICH',
  co_strook: 'STROOK',
  co_taly: 'GOTTLIEB',
  op_abas: 'ABBAS',
  op_bennet: 'BENNETT',
  op_bennygantz: 'GANTZ',
  op_efrat: 'RAYTEN',
  op_gadi: 'EISENKOT',
  op_gilad: 'KARIV',
  op_keren: 'TERNER',
  op_lapid: 'LAPID',
  op_lazimi: 'LAZIMI',
  op_liberman: 'LIEBERMAN',
  op_merav: 'BEN-ARI',
  op_tropper: 'TROPPER',
  op_ronen: 'RONEN',
  op_tibi: 'TIBI',
  op_yairgolan: 'GOLAN',
  op_yoaz: 'YOAZ',
};

function headDisplayName(headId: string): string {
  return HEAD_DISPLAY_NAME[headId] ?? headId.replace(/^(co_|op_)/, '').toUpperCase();
}

/** Each portrait's real surname in Hebrew, and whether the person behind it is a woman — for the
 *  fight reveal's "<NAME> ניצח/ניצחה" line (FightSequence.tsx), replacing the old generic
 *  "ניצחון לקואליציה/לאופוזיציה". `fem` defaults to false (ניצח) where unmarked below.
 *
 *  co_strook, op_tropper and op_ronen are unconfirmed guesses (spelling and gender both) — ask
 *  before trusting those three if it matters. */
const HEAD_HEBREW_NAME: Record<string, { name: string; fem?: boolean }> = {
  co_aryederi: { name: 'דרעי' },
  co_asher: { name: 'אשר' },
  co_bengvir: { name: 'בן גביר' },
  co_bibi: { name: 'נתניהו' },
  co_goldknopf: { name: 'גולדקנופף' },
  co_karii: { name: 'קרעי' },
  co_katz: { name: 'כץ' },
  co_levin: { name: 'לוין' },
  co_miriregev: { name: 'רגב', fem: true },
  co_rottman: { name: 'רוטמן' },
  co_saar: { name: 'סער' },
  co_smotrich: { name: 'סמוטריץ׳' },
  co_strook: { name: 'שטרוק' },
  co_taly: { name: 'גוטליב', fem: true },
  op_bennet: { name: 'בנט' },
  op_lapid: { name: 'לפיד' },
  op_yairgolan: { name: 'גולן' },
  op_liberman: { name: 'ליברמן' },
  op_lazimi: { name: 'לזימי', fem: true },
  op_gadi: { name: 'איזנקוט' },
  op_tropper: { name: 'טרופר' },
  op_bennygantz: { name: 'גנץ' },
  op_keren: { name: 'טרנר', fem: true },
  op_efrat: { name: 'רייטן', fem: true },
  op_gilad: { name: 'קריב' },
  op_ronen: { name: 'רונן' },
  op_yoaz: { name: 'הנדל' },
  op_merav: { name: 'בן ארי', fem: true },
};

/** "<NAME> ניצח"/"<NAME> ניצחה" for whichever portrait just won a fight — see HEAD_HEBREW_NAME.
 *  Falls back to the plain (transliterated) display name for a portrait not listed there, so a
 *  newly added one never renders blank. */
export function headWinPhrase(headId: string): string {
  const entry = HEAD_HEBREW_NAME[headId];
  const name = entry?.name ?? headDisplayName(headId);
  return `${name} ${entry?.fem ? 'ניצחה' : 'ניצח'}`;
}

export interface FightVisual {
  bodyAsset: string;
  headAsset: string;
  headId: string;
  headName: string;
}

/**
 * Both combatants in the pre-fight face-off get the full front-facing body + head reveal,
 * regardless of ownership — a deliberate exception to the normal "your own soldier never shows
 * a face" rule, since this cinematic is a one-off spectacle, not part of the board's fog of war.
 * Only ever called for 'battle' events, which are always soldier-vs-soldier (king-capture and
 * trap-trigger resolve as separate event types before a 'battle' could occur), so `hand` is
 * always set.
 */
export function resolveFightVisual(piece: ClientPieceView, seed: string): FightVisual {
  const head = hiddenHeadAsset(piece.team, piece.id, seed);
  return {
    bodyAsset: soldierHandAsset(piece.team, piece.hand as RPSHand),
    headAsset: head.asset,
    headId: head.id,
    headName: headDisplayName(head.id),
  };
}

/**
 * Which body art `asset` is, grouped by collar/neckline framing rather than by exact file — a
 * head positioned correctly on one doesn't necessarily sit right on another (see `piece-body-*`
 * classes in PieceView.tsx and the per-character `.piece-mask-<id>.piece-body-*` overrides they
 * enable in PieceView.css). The victory-pose flag body is deliberately not one of these: it
 * already has its own dedicated override (`.piece-victory-pose .piece-mask`), so resolvers that
 * return it leave this field unset rather than growing a fourth case here.
 */
export type BodyFamily = 'hidden' | 'weapon';

export interface PieceVisual {
  asset: string;
  /** A head layered over `asset`'s neckline — only set for unrevealed pieces. */
  maskAsset?: string;
  /** The head portrait's filename stem (e.g. "op_lazimi") — lets CSS target per-portrait sizing. */
  maskId?: string;
  /** Which body-art family `asset` belongs to — see `BodyFamily`. Unset for the victory pose. */
  bodyFamily?: BodyFamily;
  /** Draw the crown over the head. Only a King, and only once the match has revealed it. */
  crown?: boolean;
  name: string;
}

/**
 * The single source of truth for how to render a piece — used by PieceView, combat/tie UI
 * alike. King (crowned, per-team) and Trap (a neutral wooden decoy) are always shown as
 * themselves. A soldier's rendering is viewer-relative: your own soldiers stand back-to-camera
 * and show their real weapon from the start (an "exposed" variant once that piece has actually
 * fought), while an opponent's soldier only shows its weapon, front-facing, once revealed by an
 * actual 1:1 fight — moving alone doesn't reveal it. Until an opponent piece is revealed to this
 * viewer, it renders as a headless decoy body wearing its real (persistent) head, so a hidden
 * King/Trap/soldier are indistinguishable from one another, but not anonymous.
 */
export function resolvePieceVisual(piece: ClientPieceView, viewerTeam: Team, seed: string): PieceVisual {
  const known = piece.kind !== undefined;
  const isMine = piece.team === viewerTeam;

  if (known && piece.kind === 'soldier' && piece.hand) {
    if (isMine) {
      return { asset: soldierBackAsset(piece.team, piece.hand, piece.revealed), name: 'חייל' };
    }
    const head = hiddenHeadAsset(piece.team, piece.id, seed);
    return {
      asset: soldierHandAsset(piece.team, piece.hand),
      maskAsset: head.asset,
      maskId: head.id,
      bodyFamily: 'weapon',
      name: 'חייל',
    };
  }
  if (known && piece.kind === 'king') {
    // Revealed — which only happens once the match is over (combat.ts revealSpecials) — the King
    // drops the anonymous back-facing sprite and shows the politician it was all along, crowned.
    // Same deterministic head the disguise used, so the face does not change at the reveal: this
    // is the moment you find out that face *was* the King, not a swap to somebody else.
    if (piece.revealed) {
      const head = hiddenHeadAsset(piece.team, piece.id, seed);
      return {
        asset: `/assets/pieces/${HIDDEN_BODY_ASSET[piece.team]}`,
        maskAsset: head.asset,
        maskId: head.id,
        bodyFamily: 'hidden',
        crown: true,
        name: KING_LABEL,
      };
    }
    return { asset: `/assets/pieces/${KING_ASSET[piece.team]}`, name: KING_LABEL };
  }
  if (known && piece.kind === 'trap') {
    return { asset: `/assets/pieces/${TRAP_ASSET}`, name: 'מלכודת' };
  }
  if (known && piece.kind === 'unassigned') {
    return { asset: `/assets/pieces/${SOLDIER_BARE_BACK_ASSET[piece.team]}`, name: '' };
  }
  const head = hiddenHeadAsset(piece.team, piece.id, seed);
  return {
    asset: `/assets/pieces/${HIDDEN_BODY_ASSET[piece.team]}`,
    maskAsset: head.asset,
    maskId: head.id,
    bodyFamily: 'hidden',
    name: '',
  };
}

/** The one-off "victory" body a soldier wears at the instant it captures the enemy King — a
 *  raised-flag pose in the team's own color, real face on top since the match is over and
 *  everyone is revealed by now. */
export function resolveVictoryPoseVisual(piece: ClientPieceView, seed: string): PieceVisual {
  const head = hiddenHeadAsset(piece.team, piece.id, seed);
  return {
    asset: `/assets/pieces/${VICTORY_POSE_ASSET[piece.team]}`,
    maskAsset: head.asset,
    maskId: head.id,
    name: 'חייל',
  };
}

/** The rest of the winning army at that same moment — every other living soldier on the
 *  attacker's side (the attacker itself wears the victory pose instead, see above). Ordinarily a
 *  player's own soldiers stay back-to-camera for the whole match (see resolvePieceVisual's isMine
 *  branch) — this is the one moment that stops applying to them too: the match is over, the whole
 *  board is revealed regardless of side, so there is no more fog of war left to preserve. Front
 *  and head, exactly like an opponent's soldier already looks once revealed by a fight. */
export function resolveRevealedSoldierVisual(piece: ClientPieceView, seed: string): PieceVisual {
  const head = hiddenHeadAsset(piece.team, piece.id, seed);
  return {
    asset: soldierHandAsset(piece.team, piece.hand as RPSHand),
    maskAsset: head.asset,
    maskId: head.id,
    bodyFamily: 'weapon',
    name: 'חייל',
  };
}

/** The trap's own unmasking at that same moment. Every other hidden piece already shows its real
 *  (persistent) head even in disguise — a trap is the one exception, always faceless (see
 *  resolvePieceVisual's trap branch) since it isn't a real person. At the reveal it keeps the same
 *  headless decoy body any hidden piece wears, but finally gets a face of its own: its wooden dummy
 *  head, team-agnostic like the trap itself rather than one of the real per-piece portraits. */
export function resolveTrapVictoryVisual(piece: ClientPieceView): PieceVisual {
  return {
    asset: `/assets/pieces/${HIDDEN_BODY_ASSET[piece.team]}`,
    maskAsset: `/assets/pieces/${TRAP_HEAD_ASSET}`,
    maskId: 'traphead',
    bodyFamily: 'hidden',
    name: 'מלכודת',
  };
}
