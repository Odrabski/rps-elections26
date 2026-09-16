import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  HIDDEN_BODY_ASSET,
  HIDDEN_HEAD_POOL,
  SOLDIER_HAND_ASSET,
  SOLDIER_IDK_ASSET,
  VICTORY_POSE_ASSET,
} from 'shared';
import type { RPSHand, Team } from 'shared';
import { copyText } from '../utils/clipboard';
import './PieceView.css';
import './HeadPositionEditor.css';

type BodyFamily = 'hidden' | 'weapon' | 'idk' | 'victory';

const TABS: Array<{ family: BodyFamily; label: string }> = [
  { family: 'hidden', label: 'תחפושת סמויה' },
  { family: 'weapon', label: 'חשיפה (אבן/נייר/מספריים)' },
  { family: 'idk', label: 'תיקו (משיכת כתפיים)' },
  { family: 'victory', label: 'תנוחת ניצחון' },
];

const HANDS: RPSHand[] = ['rock', 'paper', 'scissors'];

/** Every value this tool can move, always in the same units the real CSS now uses (see the
 *  proportional-shift conversion in PieceView.css) — % for position/size, deg for rotation. */
interface MaskValues {
  widthPercent: number;
  shiftX: number;
  shiftY: number;
  rotate: number;
}

function bodyAssetFor(family: BodyFamily, team: Team, hand: RPSHand): string {
  if (family === 'hidden') return HIDDEN_BODY_ASSET[team];
  if (family === 'idk') return SOLDIER_IDK_ASSET[team];
  if (family === 'victory') return VICTORY_POSE_ASSET[team];
  return SOLDIER_HAND_ASSET[team][hand];
}

/** The exact selector the generated CSS block should target for this family — matching how
 * PieceView.css is actually structured (see the `piece-body-*` classes added alongside this tool
 * and the pre-existing `.piece-victory-pose .piece-mask` rule). */
function selectorFor(family: BodyFamily, headId: string, opponentWins: boolean): string {
  if (family === 'hidden') return `.piece-mask-${headId}`;
  if (family === 'weapon') return `.piece-mask-${headId}.piece-body-weapon`;
  if (family === 'idk') return `.piece-mask-${headId}.piece-body-idk`;
  // Victory pose has no per-character selector today — .piece-victory-pose .piece-mask is one
  // shared rule for every character. Same specificity as this new one (two classes each), so
  // pasting it *after* the existing rule in the file is what makes it win.
  return opponentWins
    ? `.piece-victory-pose:not(.piece-mine) .piece-mask-${headId}`
    : `.piece-victory-pose .piece-mask-${headId}`;
}

function formatCss(selector: string, v: MaskValues): string {
  const lines = [
    `${selector} {`,
    `  width: ${round(v.widthPercent)}%;`,
    `  --mask-shift-x: ${round(v.shiftX)}%;`,
    `  --mask-shift-y: ${round(v.shiftY)}%;`,
  ];
  if (Math.abs(v.rotate) > 0.01) lines.push(`  --mask-rotate: ${round(v.rotate)}deg;`);
  lines.push('}');
  return lines.join('\n');
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Reads whatever's *actually* cascading onto this exact element right now — the live CSS, for
 *  this exact selector combination — rather than keeping a parallel table the tool would have to
 *  stay in sync with by hand. */
function readCurrentValues(mask: HTMLElement): MaskValues {
  const maskStyle = getComputedStyle(mask);
  const container = mask.parentElement;
  const containerWidth = container ? parseFloat(getComputedStyle(container).width) : NaN;
  const maskWidth = parseFloat(maskStyle.width);
  return {
    widthPercent: containerWidth ? (maskWidth / containerWidth) * 100 : 48.4,
    shiftX: parseFloat(maskStyle.getPropertyValue('--mask-shift-x')) || 0,
    shiftY: parseFloat(maskStyle.getPropertyValue('--mask-shift-y')) || 0,
    rotate: parseFloat(maskStyle.getPropertyValue('--mask-rotate')) || 0,
  };
}

const PREVIEW_WIDTH = 280; // Large and constant across every tab — correctness no longer depends
// on matching each context's real pixel size now that the shifts are proportional (see PieceView.css).

/** Every fix "saved" this session, keyed by selector so re-saving the same character+family
 *  replaces its own entry instead of piling up duplicates. Persisted to localStorage — purely a
 *  per-browser convenience (surviving a reload/navigation away), not shared or synced anywhere;
 *  this tool never writes PieceView.css itself. */
const STORAGE_KEY = 'head-editor-saved-fixes';

function loadSavedFixes(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function persistSavedFixes(fixes: Record<string, string>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fixes));
  } catch {
    // Full/blocked storage — the fixes still live in memory for the rest of this session.
  }
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/css' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function HeadPositionEditor() {
  const [team, setTeam] = useState<Team>('blue');
  const [headId, setHeadId] = useState<string>(HIDDEN_HEAD_POOL.blue[0].replace(/\.\w+$/, ''));
  const [family, setFamily] = useState<BodyFamily>('hidden');
  const [hand, setHand] = useState<RPSHand>('rock');
  const [opponentWins, setOpponentWins] = useState(false);

  const [values, setValues] = useState<MaskValues | null>(null);
  const maskRef = useRef<HTMLImageElement | null>(null);
  const [savedFixes, setSavedFixes] = useState<Record<string, string>>(loadSavedFixes);

  const pool = HIDDEN_HEAD_POOL[team].map((f) => f.replace(/\.\w+$/, ''));
  const bodyAsset = bodyAssetFor(family, team, hand);

  // Re-read the live cascaded values whenever `values` goes back to null (see the selection
  // setters below) — *not* directly off team/headId/etc. Reading straight off a selection change
  // would run before that change's own render had cleared the *previous* selection's edited inline
  // style, and pick up those leftover numbers instead of the new head's actual CSS-authored ones.
  // Going through null first forces one render with no inline override in between, so this effect
  // always reads the stylesheet's own cascade, never a stale edit.
  useEffect(() => {
    if (values !== null) return;
    const el = maskRef.current;
    if (!el) return;
    setValues(readCurrentValues(el));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, team, headId, family, hand, opponentWins]);

  const select = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setValues(null);
  };
  const selectTeam = select(setTeam);
  const selectHeadId = select(setHeadId);
  const selectFamily = select(setFamily);
  const selectHand = select(setHand);
  const selectOpponentWins = select(setOpponentWins);

  const nudge = (dx: number, dy: number) => {
    setValues((v) => (v ? { ...v, shiftX: round(v.shiftX + dx), shiftY: round(v.shiftY + dy) } : v));
  };
  const nudgeWidth = (d: number) => {
    setValues((v) => (v ? { ...v, widthPercent: round(v.widthPercent + d) } : v));
  };
  const nudgeRotate = (d: number) => {
    setValues((v) => (v ? { ...v, rotate: round(v.rotate + d) } : v));
  };
  const resetValues = () => {
    const el = maskRef.current;
    if (el) setValues(readCurrentValues(el));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 0.1;
    if (e.key === 'ArrowLeft') { nudge(-step, 0); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { nudge(step, 0); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { nudge(0, -step); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { nudge(0, step); e.preventDefault(); }
  };

  // Applied directly on the .piece-mask element itself, not a wrapper: a custom property *directly
  // declared* on an element (which is exactly what the per-character .piece-mask-<id> CSS rule
  // does) always wins over one merely inherited from an ancestor, regardless of specificity — so
  // an override on a parent would silently do nothing. Inline style on the element itself is the
  // one thing guaranteed to outrank the stylesheet rule.
  const maskStyle: CSSProperties | undefined = values
    ? ({
        width: `${values.widthPercent}%`,
        '--mask-shift-x': `${values.shiftX}%`,
        '--mask-shift-y': `${values.shiftY}%`,
        '--mask-rotate': `${values.rotate}deg`,
      } as CSSProperties)
    : undefined;

  const bodyClass =
    family === 'victory' ? `piece-view piece-victory-pose${opponentWins ? '' : ' piece-mine'}` : `piece-view piece-body-${family}`;

  const selector = selectorFor(family, headId, opponentWins);
  const cssBlock = values ? formatCss(selector, values) : '';

  const saveFix = () => {
    if (!cssBlock) return;
    setSavedFixes((prev) => {
      const next = { ...prev, [selector]: cssBlock };
      persistSavedFixes(next);
      return next;
    });
  };
  const removeFix = (sel: string) => {
    setSavedFixes((prev) => {
      const next = { ...prev };
      delete next[sel];
      persistSavedFixes(next);
      return next;
    });
  };
  const clearFixes = () => {
    setSavedFixes({});
    persistSavedFixes({});
  };

  const savedSelectors = Object.keys(savedFixes);
  const allFixesCss = savedSelectors.map((sel) => savedFixes[sel]).join('\n\n');
  const isSaved = selector in savedFixes && savedFixes[selector] === cssBlock;

  return (
    <div className="head-editor">
      <header className="head-editor-header">
        <h1>עורך מיקום ראשים</h1>
        <p>כלי פיתוח בלבד — לא חלק מהמשחק. הערכים נקראים ישירות מ-PieceView.css הנוכחי.</p>
      </header>

      <div className="head-editor-body">
        <aside className="head-editor-sidebar">
          <div className="head-editor-team-toggle">
            <button type="button" className={team === 'blue' ? 'active' : ''} onClick={() => selectTeam('blue')}>
              קואליציה
            </button>
            <button type="button" className={team === 'red' ? 'active' : ''} onClick={() => selectTeam('red')}>
              אופוזיציה
            </button>
          </div>

          <div className="head-editor-grid">
            {pool.map((id) => (
              <button
                key={id}
                type="button"
                className={`head-editor-thumb${id === headId ? ' active' : ''}`}
                onClick={() => selectHeadId(id)}
              >
                <img src={`/assets/pieces/${id}.webp`} alt={id} />
                <span>{id}</span>
              </button>
            ))}
          </div>
        </aside>

        <main className="head-editor-main">
          <div className="head-editor-tabs">
            {TABS.map((t) => (
              <button
                key={t.family}
                type="button"
                className={t.family === family ? 'active' : ''}
                onClick={() => selectFamily(t.family)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {family === 'weapon' && (
            <div className="head-editor-hand-row">
              {HANDS.map((h) => (
                <button key={h} type="button" className={h === hand ? 'active' : ''} onClick={() => selectHand(h)}>
                  {h}
                </button>
              ))}
            </div>
          )}

          {family === 'victory' && (
            <div className="head-editor-hand-row">
              <button type="button" className={!opponentWins ? 'active' : ''} onClick={() => selectOpponentWins(false)}>
                אני מנצח/ת
              </button>
              <button type="button" className={opponentWins ? 'active' : ''} onClick={() => selectOpponentWins(true)}>
                היריב מנצח
              </button>
            </div>
          )}

          <div className="head-editor-preview-frame" tabIndex={0} onKeyDown={onKeyDown}>
            <div className="head-editor-preview" style={{ width: PREVIEW_WIDTH }}>
              <div className={bodyClass}>
                <img src={`/assets/pieces/${bodyAsset}`} alt="" className="piece-portrait" />
                <img
                  ref={maskRef}
                  src={`/assets/pieces/${headId}.webp`}
                  alt=""
                  className={`piece-mask piece-mask-${headId}`}
                  style={maskStyle}
                />
              </div>
            </div>
          </div>

          {values && (
            <div className="head-editor-controls">
              <div className="head-editor-nudge-pad">
                <span />
                <button type="button" aria-label="up" onClick={() => nudge(0, -0.5)}>↑</button>
                <span />
                <button type="button" aria-label="left" onClick={() => nudge(-0.5, 0)}>←</button>
                <button type="button" aria-label="reset" onClick={resetValues} title="חזרה לערך הנוכחי מה-CSS">⟲</button>
                <button type="button" aria-label="right" onClick={() => nudge(0.5, 0)}>→</button>
                <span />
                <button type="button" aria-label="down" onClick={() => nudge(0, 0.5)}>↓</button>
                <span />
              </div>

              <div className="head-editor-fields">
                <label>
                  shift-x %
                  <input
                    type="number"
                    step="0.1"
                    value={values.shiftX}
                    onChange={(e) => setValues((v) => (v ? { ...v, shiftX: Number(e.target.value) } : v))}
                  />
                </label>
                <label>
                  shift-y %
                  <input
                    type="number"
                    step="0.1"
                    value={values.shiftY}
                    onChange={(e) => setValues((v) => (v ? { ...v, shiftY: Number(e.target.value) } : v))}
                  />
                </label>
                <label>
                  width %
                  <input
                    type="number"
                    step="0.1"
                    value={values.widthPercent}
                    onChange={(e) => setValues((v) => (v ? { ...v, widthPercent: Number(e.target.value) } : v))}
                  />
                </label>
                <label>
                  rotate deg
                  <input
                    type="number"
                    step="0.5"
                    value={values.rotate}
                    onChange={(e) => setValues((v) => (v ? { ...v, rotate: Number(e.target.value) } : v))}
                  />
                </label>
              </div>

              <div className="head-editor-steppers">
                <div>
                  width
                  <button type="button" onClick={() => nudgeWidth(-0.5)}>−</button>
                  <button type="button" onClick={() => nudgeWidth(0.5)}>+</button>
                </div>
                <div>
                  rotate
                  <button type="button" onClick={() => nudgeRotate(-1)}>−</button>
                  <button type="button" onClick={() => nudgeRotate(1)}>+</button>
                </div>
              </div>

              <pre className="head-editor-output">{cssBlock}</pre>
              <div className="head-editor-actions">
                <button type="button" className="head-editor-copy" onClick={() => copyText(cssBlock)}>
                  העתקת ה-CSS הזה
                </button>
                <button
                  type="button"
                  className={`head-editor-save${isSaved ? ' saved' : ''}`}
                  onClick={saveFix}
                  disabled={isSaved}
                >
                  {isSaved ? '✓ נשמר ברשימה' : 'שמירת התיקון הזה לרשימה'}
                </button>
              </div>
              {family === 'victory' && (
                <p className="head-editor-note">
                  אין עדיין חוקים ספציפיים לדמות בתנוחת הניצחון — יש להדביק את זה *אחרי* .piece-victory-pose
                  .piece-mask הקיים בקובץ, לא לפניו (אותה ספציפיות — מי שמאוחר יותר מנצח).
                </p>
              )}
            </div>
          )}
        </main>
      </div>

      {savedSelectors.length > 0 && (
        <section className="head-editor-saved-panel">
          <h2>כל התיקונים שנשמרו ({savedSelectors.length})</h2>
          <p>הדביקו את כל הבלוק הזה ב-PieceView.css בבת אחת — לא צריך להעתיק כל דמות בנפרד.</p>
          <ul className="head-editor-saved-list">
            {savedSelectors.map((sel) => (
              <li key={sel}>
                <code>{sel}</code>
                <button type="button" onClick={() => removeFix(sel)} aria-label="הסרה">
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <pre className="head-editor-output">{allFixesCss}</pre>
          <div className="head-editor-actions">
            <button type="button" className="head-editor-copy" onClick={() => copyText(allFixesCss)}>
              העתקת הכל
            </button>
            <button
              type="button"
              className="head-editor-save"
              onClick={() => downloadText('piece-mask-fixes.css', allFixesCss)}
            >
              הורדה כקובץ .css
            </button>
            <button type="button" className="head-editor-clear" onClick={clearFixes}>
              ניקוי הרשימה
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
