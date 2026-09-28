import { play } from '../utils/sfx';
import { pieceSrcSet } from '../utils/pieceSrcset';
import './ExitConfirmDialog.css';

interface ExitConfirmDialogProps {
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Replaces the native window.confirm() both the setup and in-game exit buttons used to show —
 * that dialog can't be styled at all, which read as a jarring system alert next to everything
 * else in the game. Same "לפרוש מהחיים הפוליטיים?" question, but dressed like the rest of the UI.
 *
 * DOM order is [כן, לא] — the page is RTL, so the first flex child lands on the right, which is
 * where כן sits in the reference design; לא takes the left.
 */
export function ExitConfirmDialog({ onConfirm, onCancel }: ExitConfirmDialogProps) {
  return (
    <div className="exit-confirm-overlay" onClick={onCancel}>
      <div className="exit-confirm-panel" onClick={(e) => e.stopPropagation()}>
        <img
          src="/assets/pieces/crown.webp"
          srcSet={pieceSrcSet('/assets/pieces/crown.webp')}
          sizes="84px"
          alt=""
          className="exit-confirm-crown"
        />
        <p className="exit-confirm-text">
          לפרוש מהחיים
          <br />
          הפוליטיים?
        </p>
        <div className="exit-confirm-actions">
          <button
            type="button"
            className="exit-confirm-yes"
            onClick={() => {
              play('piece.select');
              onConfirm();
            }}
          >
            כן
          </button>
          <button
            type="button"
            className="exit-confirm-no"
            onClick={() => {
              play('piece.select');
              onCancel();
            }}
          >
            לא
          </button>
        </div>
      </div>
    </div>
  );
}
