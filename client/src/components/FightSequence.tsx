import { useEffect, useState } from 'react';
import type { ClientPieceView, Team } from 'shared';
import {
  FIGHT_BEAT_MS as BEAT_MS,
  FIGHT_STANDOFF_MS as STANDOFF_MS,
  FIGHT_CLASH_MS as CLASH_MS,
  FIGHT_CLOUD_MS as CLOUD_MS,
  FIGHT_REVEAL_MS,
  FIGHT_SEQUENCE_MS,
  TIE_SEQUENCE_MS,
} from 'shared';
import { headWinPhrase, resolveFightVisual, type FightVisual } from '../data/characterAssets';
import { TEAM_THEME } from '../data/theme';
import { pieceSrcSet } from '../utils/pieceSrcset';
import { play, playClip, prefetchClip } from '../utils/sfx';
import './FightSequence.css';
import './PieceView.css';

// Re-exported so GameBoard can pick the right overlay-dismiss duration per event type — a tie's
// reveal is shown for much less time than a decisive win's, since there's nothing more to read
// once you've seen "תיקו!".
export { FIGHT_SEQUENCE_MS, TIE_SEQUENCE_MS };

interface FightSequenceProps {
  attacker: ClientPieceView;
  defender: ClientPieceView;
  outcome: 'attacker-wins' | 'defender-wins' | 'tie';
  seed: string;
  viewerTeam: Team;
}

type Phase = 'intro' | 'standoff' | 'clash' | 'cloud' | 'reveal';

const COUNT_LABELS = ['3', '2', '1', 'FIGHT'];

/**
 * How long after the reveal the winner's name is called.
 *
 * The trumpet is 1.75s and starts decaying around 0.95s in, so the voice enters right at 1.0s —
 * over the start of the ringing tail rather than after silence, which is how a herald actually
 * sounds, while starting as soon as that tail begins rather than waiting further into it.
 *
 * Not sized to fit inside FIGHT_REVEAL_MS (3.6s) — the call is fire-and-forget (see the constant's
 * own comment in shared/src/constants.ts) and is allowed to keep playing after the reveal ends, so
 * a name longer than the remaining window (LAZIMI, 3.84s, real recording — see
 * tools/build-winner-calls.mjs) just finishes audibly over the next turn or two instead of being
 * cut off.
 */
const WIN_CALL_DELAY_MS = 1000;

export function FightSequence({ attacker, defender, outcome, seed, viewerTeam }: FightSequenceProps) {
  const [phase, setPhase] = useState<Phase>('intro');
  const [beat, setBeat] = useState(0);

  const attackerVisual = resolveFightVisual(attacker, seed);
  const defenderVisual = resolveFightVisual(defender, seed);

  /*
   * Everything the schedule below needs, reduced to plain strings.
   *
   * `attacker` and `defender` are pieces looked up out of `view.pieces`, which is re-parsed from
   * JSON on every server broadcast — so they arrive as fresh objects several times a second while
   * a cinematic plays, even though nothing about the two combatants can change for the life of one
   * fight. Depending on the objects meant each of those broadcasts tore down all ~15 timers and
   * rescheduled the sequence from beat 0 while `phase`/`beat` stayed where they were: the countdown
   * rewound and "FIGHT" fired twice. GameBoard's dismiss timer is keyed on `activeEvent`, whose
   * identity does *not* change, so it kept the original deadline and ended the overlay mid-standoff
   * — the clash never played. A repeat tie-break hit this every single time, because the bot's next
   * pick always broadcasts inside that window.
   */
  const attackerHeadId = attackerVisual.headId;
  const defenderHeadId = defenderVisual.headId;
  const winnerHeadId = outcome === 'attacker-wins' ? attackerHeadId : defenderHeadId;
  const winnerTeam = outcome === 'attacker-wins' ? attacker.team : defender.team;

  useEffect(() => {
    // The reveal is ~6s away; fetching both now means the announcement is decoded and ready.
    prefetchClip(`win.${attackerHeadId}`);
    prefetchClip(`win.${defenderHeadId}`);

    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let i = 1; i <= 3; i++)
      timers.push(
        setTimeout(() => {
          setBeat(i);
          // The last beat is COUNT_LABELS[3] — "FIGHT" — so the announcer lands with the word.
          if (i === 3) play('fight.start');
        }, BEAT_MS * i),
      );
    timers.push(setTimeout(() => setPhase('standoff'), BEAT_MS * 4));
    timers.push(setTimeout(() => setPhase('clash'), BEAT_MS * 4 + STANDOFF_MS));
    const cloudAt = BEAT_MS * 4 + STANDOFF_MS + CLASH_MS;
    timers.push(setTimeout(() => setPhase('cloud'), cloudAt));
    // A scuffle, not one hit: punches land right through the cloud beat, at gaps random enough
    // that no two fights sound alike. Scheduled from the top level so they sit in `timers` and
    // stop with everything else if the fight unmounts — a punch arriving over the reveal would
    // read as someone else's audio. The samples run 0.31-0.62s, so at these gaps they overlap,
    // which is what makes it a brawl rather than a metronome.
    // The cutoff is short of CLOUD_MS on purpose: these samples run up to 0.65s, so a punch
    // started at the very end of the beat is still ringing well into the reveal and lands on top
    // of the flourish. Stopping ~200ms early lets the last blow finish inside the cloud.
    for (let at = 0; at < CLOUD_MS - 200; at += 185 + Math.random() * 115) {
      timers.push(setTimeout(() => play('fight.punch'), cloudAt + at));
    }
    const revealAt = BEAT_MS * 4 + STANDOFF_MS + CLASH_MS + CLOUD_MS;
    timers.push(
      setTimeout(() => {
        setPhase('reveal');
        // Sounded here, with the words appearing. GameBoard used to play it when the whole
        // sequence ended instead — fine for an abstract sting, but a voice saying "you win"
        // arriving 3.6s after YOU WIN is on screen reads as someone else's audio.
        // Each side hears its own flourish, but both then hear the same name — the winner is the
        // winner whichever end of it you are on.
        if (outcome !== 'tie') {
          play(winnerTeam === viewerTeam ? 'fight.win-fanfare' : 'fight.lose-fanfare');
        }
      }, revealAt),
    );
    // The name lands after the flourish rather than under it — a herald plays first, *then*
    // announces. Scheduled from the top level, not nested inside the reveal's own callback, so it
    // is in `timers` and gets cleared if the fight unmounts mid-sequence.
    timers.push(
      setTimeout(() => {
        if (outcome === 'tie') return;
        // Announce who won by name — both players hear the same call, since the face on screen
        // is the same for both (the disguise head is seeded per piece, not per viewer). Falls
        // back to the old win/lose sting only if the clip somehow hasn't loaded.
        if (!playClip(`win.${winnerHeadId}`)) {
          play(winnerTeam === viewerTeam ? 'fight.win' : 'fight.lose');
        }
      }, revealAt + WIN_CALL_DELAY_MS),
    );
    return () => timers.forEach(clearTimeout);
  }, [attackerHeadId, defenderHeadId, winnerHeadId, winnerTeam, outcome, viewerTeam]);

  // The viewer's own soldier always renders on the left in the standoff/clash arena, regardless
  // of whether they were the attacker or defender in this particular clash.
  const viewerIsAttacker = attacker.team === viewerTeam;
  const leftVisual = viewerIsAttacker ? attackerVisual : defenderVisual;
  const rightVisual = viewerIsAttacker ? defenderVisual : attackerVisual;

  if (phase === 'intro') {
    // EXPERIMENT: the comic-book red/blue split screen — see fight-comic-* in FightSequence.css.
    // Kept here rather than behind a flag since this whole branch exists only to try it.
    //
    // Viewer-relative, like the rest of this component: the background art comes in a matched
    // pair (red-left/blue-right and its mirror, blue-left/red-right — see
    // .fight-comic-intro-red/-blue in the CSS), so "my own side on the left" holds here too
    // instead of the screen sometimes putting the viewer's own soldier on the right.
    return (
      <div className={`fight-comic-intro fight-comic-intro-${viewerTeam}`}>
        <div className="fight-comic-bg" />
        <div className="fight-comic-side fight-comic-side-left">
          <div className="fight-comic-anim fight-comic-anim-left">
            {/* Left is always the viewer's own soldier (see leftVisual above), so its team is
                always viewerTeam — a team-specific class here (e.g. for opacity) doesn't need its
                own lookup. */}
            <img src={leftVisual.headAsset} alt="" className={`fight-comic-head team-${viewerTeam}`} />
            <div className="fight-comic-name">{leftVisual.headName}</div>
          </div>
        </div>
        <div className="fight-comic-side fight-comic-side-right">
          <div className="fight-comic-anim fight-comic-anim-right">
            <img
              src={rightVisual.headAsset}
              alt=""
              className={`fight-comic-head team-${viewerTeam === 'red' ? 'blue' : 'red'}`}
            />
            <div className="fight-comic-name">{rightVisual.headName}</div>
          </div>
        </div>
        <div className="fight-comic-countdown">{COUNT_LABELS[beat]}</div>
      </div>
    );
  }

  if (phase === 'reveal') {
    // A tie has no reveal screen of its own — the weapon picker (TieBreakPanel) is the "reveal"
    // instead, so GameBoard's dismiss timer (TIE_SEQUENCE_MS, effectively 0 reveal time) unmounts
    // this overlay right as the clash-cloud beat finishes, before this branch would ever paint.
    if (outcome === 'tie') return null;

    const attackerWon = outcome === 'attacker-wins';
    const winner = attackerWon ? attacker : defender;
    const winnerTheme = TEAM_THEME[winner.team as Team];
    const winnerVisual = attackerWon ? attackerVisual : defenderVisual;
    const loserVisual = attackerWon ? defenderVisual : attackerVisual;
    return (
      <div className="fight-sequence">
        <div className="fight-reveal">
          {/* No "YOU WIN"/"YOU LOST" line any more. The winner's own name is announced aloud and
              printed under the figures, which says the same thing without a second heading over
              it — and each side already hears its own flourish. */}
          <div className="fight-figure-pair">
            <div className="fight-figure-winner">
              <FightFigure visual={winnerVisual} tiltHead sizesAttr="180px" />
            </div>
            {/* The one who lost, small and drained of colour beside the winner, fading out over
                the length of the reveal. Rendered second but placed to the winner's side in CSS,
                so it reads as being left behind rather than as a second contender. */}
            <div
              className="fight-figure-loser"
              aria-hidden="true"
              // Sized to the reveal itself rather than a fixed number, so the two can't drift
              // apart: gone just before the winner is, never lingering into the next screen.
              style={{ animationDuration: `${Math.round(FIGHT_REVEAL_MS * 0.92)}ms` }}
            >
              <FightFigure visual={loserVisual} sizesAttr="94px" />
            </div>
          </div>
          <div className="fight-result-text" style={{ color: winnerTheme.text }}>
            {winnerVisual.headName.toUpperCase()}
          </div>
          {/* The winner's own surname, not the bloc — "<NAME> ניצח/ניצחה" (headWinPhrase,
              characterAssets.ts), gendered per the actual person behind the portrait. */}
          <div className="fight-result-subtext">{headWinPhrase(winnerHeadId)}</div>
        </div>
      </div>
    );
  }

  const clashing = phase === 'clash' || phase === 'cloud';
  const inCloud = phase === 'cloud';

  return (
    <div className="fight-sequence">
      <div className="fight-arena">
        <div
          className={[
            'fight-figure',
            'fight-figure-left',
            clashing ? 'fight-figure-clash-left' : '',
            inCloud ? 'fight-figure-hidden' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <FightFigure visual={leftVisual} sizesAttr="130px" />
        </div>

        {inCloud && (
          <img
            src="/assets/pieces/cloud2.webp"
            srcSet={pieceSrcSet('/assets/pieces/cloud2.webp')}
            sizes="238px"
            alt=""
            className="fight-cloud"
          />
        )}

        <div
          className={[
            'fight-figure',
            'fight-figure-right',
            clashing ? 'fight-figure-clash-right' : '',
            inCloud ? 'fight-figure-hidden' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <FightFigure visual={rightVisual} sizesAttr="130px" />
        </div>
      </div>
    </div>
  );
}

/**
 * FightFigure's three call sites (below) render at 130px (clash/standoff), 180px (reveal winner)
 * and 94px (reveal loser) — all well inside the 320px srcset copy's useful range at ordinary DPRs,
 * despite an older comment elsewhere claiming this cinematic needs the 512px originals at
 * "216-238 CSS px": that number describes two *different*, unrelated elements that don't go
 * through this component at all — the standalone countdown-screen VS heads (`fight-comic-head`,
 * 260px) and the clash cloud graphic (`fight-cloud`, 238px) — not any actual character figure.
 * `sizesAttr` is required specifically so a caller can't forget it and silently fall back to
 * full-res.
 */
function FightFigure({ visual, tiltHead, sizesAttr }: { visual: FightVisual; tiltHead?: boolean; sizesAttr: string }) {
  // Always the front-facing weapon body — resolveFightVisual only ever runs for an actual battle,
  // which always has a known hand (see its own doc comment).
  return (
    <div className="piece-view piece-body-weapon">
      <img
        src={visual.bodyAsset}
        srcSet={pieceSrcSet(visual.bodyAsset)}
        sizes={sizesAttr}
        alt=""
        className="piece-portrait"
        draggable={false}
      />
      <img
        src={visual.headAsset}
        srcSet={pieceSrcSet(visual.headAsset)}
        sizes={sizesAttr}
        alt=""
        className={[
          'piece-mask',
          `piece-mask-${visual.headId}`,
          tiltHead ? 'fight-head-tilt' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        draggable={false}
      />
    </div>
  );
}
