import { useState } from 'react';
import { TIE_BREAK_SECONDS } from 'shared';
import type { ClientPieceView, ClientTieBreakView, RPSHand, Team } from 'shared';
import { CountdownRing } from './CountdownRing';
import { resolveFightVisual, soldierHandAsset, soldierIdkAsset, type BodyFamily } from '../data/characterAssets';
import { pieceSrcSet } from '../utils/pieceSrcset';
import { play } from '../utils/sfx';
import './TieBreakPanel.css';
import './PieceView.css';

interface TieBreakPanelProps {
  tieBreak: ClientTieBreakView;
  pieces: ClientPieceView[];
  team: Team;
  seed: string;
  onPick: (hand: RPSHand, round: number) => void;
}

const HAND_OPTIONS: Array<{ hand: RPSHand; label: string; icon: string }> = [
  { hand: 'rock', label: 'אבן', icon: '/assets/tie-rock.webp' },
  { hand: 'paper', label: 'נייר', icon: '/assets/tie-paper.webp' },
  { hand: 'scissors', label: 'מספריים', icon: '/assets/tie-scissors.webp' },
];

export function TieBreakPanel({ tieBreak, pieces, team, seed, onPick }: TieBreakPanelProps) {
  const attacker = pieces.find((p) => p.id === tieBreak.attackerId);
  const defender = pieces.find((p) => p.id === tieBreak.defenderId);
  // Locked locally the instant you tap, as well as when the server echoes the pick back. The echo
  // alone left the buttons live for the whole round-trip, which is where a second tap could slip
  // through — and if that first tap was the one that caused a repeat, the second landed as your
  // pick for a round you had not been shown yet. Keyed by round so a genuine repeat re-arms them.
  const [localPick, setLocalPick] = useState<{ round: number; hand: RPSHand } | null>(null);
  const pending = localPick?.round === tieBreak.round ? localPick.hand : null;
  const picked = tieBreak.yourPick !== null || pending !== null;
  const pickedLabel = HAND_OPTIONS.find((o) => o.hand === (tieBreak.yourPick ?? pending))?.label;

  // Your own soldier always renders on the left, matching the same convention as the collision
  // cinematic — regardless of which of the two was the original attacker/defender.
  const viewerIsAttacker = attacker?.team === team;
  const mine = viewerIsAttacker ? attacker : defender;
  const opponent = viewerIsAttacker ? defender : attacker;

  // Each piece's own persistent head — real identity, unaffected by the tie itself.
  const mineVisual = mine && resolveFightVisual(mine, seed);
  const opponentVisual = opponent && resolveFightVisual(opponent, seed);

  // Your own body reflects your actual pick once you've made one; the opponent's stays a mystery
  // shrug the whole time you're looking at this panel — the server never tells this client what
  // the opponent picked until the tie itself resolves, so there is nothing to reveal here.
  const mineBody = mine && (tieBreak.yourPick ? soldierHandAsset(mine.team, tieBreak.yourPick) : soldierIdkAsset(mine.team));
  const opponentBody = opponent && soldierIdkAsset(opponent.team);

  return (
    <div className="tiebreak-overlay">
      <div className="tiebreak-card panel">
        {/* Straddles the card's own top edge rather than sitting in the flex flow with everything
            else — the one element on this panel urgent enough to earn a spot ordinary content
            doesn't get. .tiebreak-card's extra padding-top (see CSS) is what keeps the title clear
            of the half that dips back inside. */}
        <div className="tiebreak-timer">
          <CountdownRing
            deadline={tieBreak.deadline}
            totalSeconds={TIE_BREAK_SECONDS}
            color="var(--gold)"
            size={88}
            // The digit doesn't scale with `size` on its own (see CountdownRing) — left at its
            // default it read tiny inside a ring this much bigger than the one it was sized for.
            numberSize="2rem"
          />
        </div>

        <h2 className="tiebreak-title">תיקו!</h2>
        <p className="tiebreak-subheader">בחרו נשק לעימות חוזר</p>

        {/* Keeps its (fixed, CSS-reserved) slot whether or not there's anything to put in it — the
            portraits can be missing entirely, which would otherwise resize the whole card mid-pick.
            DOM order [opponent, vs, mine]: the page is RTL, where the first flex child lands on
            the right — so this order is what actually puts your own soldier on the left. */}
        <div className="tiebreak-portraits">
          {mineBody && mineVisual && opponentBody && opponentVisual && (
            <>
              {/* The opponent's pick is never shown early — always the shrug body (see opponentBody
                  above). */}
              <TieFighter bodyAsset={opponentBody} bodyFamily="idk" headAsset={opponentVisual.headAsset} headId={opponentVisual.headId} />
              <span className="tiebreak-vs">VS</span>
              <TieFighter
                bodyAsset={mineBody}
                bodyFamily={tieBreak.yourPick ? 'weapon' : 'idk'}
                headAsset={mineVisual.headAsset}
                headId={mineVisual.headId}
              />
            </>
          )}
        </div>

        <div className="tiebreak-hand-row">
          {HAND_OPTIONS.map(({ hand, label, icon }) => (
            <button
              key={hand}
              type="button"
              className={`tiebreak-hand-btn${tieBreak.yourPick === hand ? ' tiebreak-hand-selected' : ''}`}
              onClick={() => {
                // The pick is the one moment in a tie-break the player acts, and it had no sound
                // at all — the panel just went quiet until the next cinematic. Its own cue rather
                // than the generic ui.tap, since a weapon pick is a bigger moment than an
                // ordinary button.
                play('tie.pick');
                setLocalPick({ round: tieBreak.round, hand });
                onPick(hand, tieBreak.round);
              }}
              disabled={picked}
            >
              <img src={icon} alt="" className="tiebreak-hand-icon" draggable={false} />
              {label}
            </button>
          ))}
        </div>

        <p className="tiebreak-status">
          {/* No third "both picked" state: every path that records a pick calls
              resolveTieBreakIfReady() before it broadcasts, so a view carrying both picks never
              reaches a client. round=1 marks the original tie (its own reveal already happened
              before this picker ever appears) — the picker itself is always for the *next* pick
              attempt, so it reads one higher: round 1's picker is attempt #2, the first actual
              rematch. */}
          {!picked ? `קרב מספר ${tieBreak.round + 1}` : `נעלת ${pickedLabel}, ממתין לצד השני`}
        </p>
      </div>
    </div>
  );
}

interface TieFighterProps {
  bodyAsset: string;
  /** Which body-art family `bodyAsset` is — the shrug ('idk') is tie-break-only, so it isn't part
   *  of the shared `BodyFamily` type from characterAssets.ts. */
  bodyFamily: BodyFamily | 'idk';
  headAsset: string;
  headId: string;
}

// .tiebreak-fighter's own rendered width (TieBreakPanel.css) — well inside the 320px srcset
// copy's useful range at any ordinary DPR, so there's no reason this pulls the full 512px source.
const TIE_FIGHTER_SIZES = '112px';

export function TieFighter({ bodyAsset, bodyFamily, headAsset, headId }: TieFighterProps) {
  // A separate sizing wrapper, not a second class on .piece-view itself — same pattern
  // FightSequence's FightFigure uses. .piece-view's own `width: 100%` (PieceView.css) needs a
  // *parent* to size against; putting .tiebreak-fighter's width directly on the .piece-view
  // element instead left the two rules fighting over the same property at equal specificity, and
  // PieceView.css (imported after this file) was winning — the fighters were rendering at ~141px,
  // not the intended 90px.
  return (
    <div className="tiebreak-fighter">
      <div className={`piece-view piece-body-${bodyFamily}`}>
        <img
          src={bodyAsset}
          srcSet={pieceSrcSet(bodyAsset)}
          sizes={TIE_FIGHTER_SIZES}
          alt=""
          className="piece-portrait"
          draggable={false}
        />
        <img
          src={headAsset}
          srcSet={pieceSrcSet(headAsset)}
          sizes={TIE_FIGHTER_SIZES}
          alt=""
          className={`piece-mask piece-mask-${headId}`}
          draggable={false}
        />
      </div>
    </div>
  );
}
