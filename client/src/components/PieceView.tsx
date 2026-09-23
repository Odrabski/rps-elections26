import type { ClientPieceView, Team } from 'shared';
import {
  resolvePieceVisual,
  resolveRevealedSoldierVisual,
  resolveTrapVictoryVisual,
  resolveVictoryPoseVisual,
} from '../data/characterAssets';
import { pieceSrcSet } from '../utils/pieceSrcset';
import './PieceView.css';

interface PieceViewProps {
  piece: ClientPieceView;
  team: Team;
  seed: string;
  selected?: boolean;
  /** True when this tile is the board's rightmost on-screen column. The revealed rock/scissors
   * back sprites hold their weapon out far enough to one side that, mirrored or not, the sprite
   * would spill past the board's edge there — flipping it horizontally in that one column keeps
   * the outstretched arm pointing back in toward the board instead. */
  mirrorAtEdge?: boolean;
  /** True when rendering the victory pose during a king-capture reveal. */
  victoryPose?: boolean;
  /** True for the rest of the winning army during that same reveal — front and head, like an
   *  opponent's soldier already looks once revealed, instead of its owner's usual back view. A
   *  trap gets its own unmasking instead (see resolveTrapVictoryVisual) since it has no weapon to
   *  show. Every revealed head tilts side to side for as long as this is on. Ignored (victoryPose
   *  wins) for the attacker itself. */
  revealed?: boolean;
  /** Shows this head instead of whatever the resolved visual would otherwise use — everything
   *  else about the piece (body, name, bodyFamily) stays as the normal resolver's own call. For
   *  the setup intro's whack-a-mole pop-up (BoardGrid.tsx) specifically: a popped opponent piece's
   *  body is already exactly the same hidden-disguise body every unrevealed piece renders, only
   *  the face itself needs to be swappable to something other than that piece's own real head. */
  headOverride?: { asset: string; id: string };
}

/** Only these two revealed-back sprites (per team) have the off-center weapon-arm that can spill
 * past the board edge — paper's held sprite stays centered enough not to need this. */
const EDGE_MIRROR_ASSET_RE = /_(?:rock|scissors)_x\.webp$/;

/**
 * The board's own rendered size for the shared `pieceSrcSet` helper (utils/pieceSrcset.ts).
 *
 * The source files are 512x512 but a figure is painted at ~98 CSS px on a phone and ~185 on a
 * desktop — measured, not estimated. Decoding 58 of them at full size costs tens of megabytes of
 * resident bitmap, on exactly the devices least able to spare it.
 *
 * A phone at DPR 3 needs ~295px and takes the 320w copy; a desktop at DPR 2 needs ~370 and keeps
 * the original. `sizes` is measured to match the CSS above — get it wrong in the generous
 * direction and every device just takes the big file, which is only the status quo.
 */
const BOARD_SIZES = '(max-width: 600px) 23vw, 185px';

export function PieceView({ piece, team, seed, selected, mirrorAtEdge, victoryPose, revealed, headOverride }: PieceViewProps) {
  const revealedTrap = Boolean(revealed) && piece.kind === 'trap';
  const revealedSoldier = Boolean(revealed) && piece.kind === 'soldier' && Boolean(piece.hand);
  const resolved = victoryPose
    ? resolveVictoryPoseVisual(piece, seed)
    : revealedTrap
      ? resolveTrapVictoryVisual(piece)
      : revealedSoldier
        ? resolveRevealedSoldierVisual(piece, seed)
        : resolvePieceVisual(piece, team, seed);
  const { asset, bodyFamily, crown, name } = resolved;
  const maskAsset = headOverride ? headOverride.asset : resolved.maskAsset;
  const maskId = headOverride ? headOverride.id : resolved.maskId;
  const isMine = piece.team === team;
  const mirrored = Boolean(mirrorAtEdge) && EDGE_MIRROR_ASSET_RE.test(asset);

  return (
    <div
      className={[
        'piece-view',
        `team-${piece.team}`,
        isMine ? 'piece-mine' : '',
        piece.alive ? '' : 'piece-dead',
        selected ? 'piece-selected' : '',
        // Your own not-yet-designated pieces read as "not decided yet" during setup — King, Trap,
        // and (once both exist) the rest of the soldiers each snap to full color the moment
        // they're actually assigned a role.
        isMine && piece.kind === 'unassigned' ? 'piece-unassigned-dim' : '',
        victoryPose ? 'piece-victory-pose' : '',
        revealedTrap || revealedSoldier ? 'piece-revealed-tilt' : '',
        bodyFamily ? `piece-body-${bodyFamily}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      title={name}
    >
      <img
        src={asset}
        srcSet={pieceSrcSet(asset)}
        sizes={BOARD_SIZES}
        alt={name}
        className={['piece-portrait', mirrored ? 'piece-portrait-mirrored' : ''].filter(Boolean).join(' ')}
        draggable={false}
        decoding="async"
      />
      {maskAsset && (
        <img
          src={maskAsset}
          srcSet={pieceSrcSet(maskAsset)}
          sizes={BOARD_SIZES}
          alt=""
          className={['piece-mask', maskId ? `piece-mask-${maskId}` : ''].filter(Boolean).join(' ')}
          draggable={false}
          decoding="async"
        />
      )}
      {crown && (
        /* Sits over the head rather than in it — same left/shift/scale conventions as the mask
           above, so it rides the per-portrait head corrections and the nod keyframes instead of
           drifting off a wobbling head. Rendered after the mask so it paints on top of it. */
        <img
          src="/assets/pieces/crown.webp"
          srcSet={pieceSrcSet('/assets/pieces/crown.webp')}
          sizes={BOARD_SIZES}
          alt=""
          className="piece-crown"
          draggable={false}
          decoding="async"
        />
      )}
    </div>
  );
}
