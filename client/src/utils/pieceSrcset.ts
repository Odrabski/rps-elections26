/**
 * Builds the `srcset` value pairing a piece-art asset's 320px copy (tools/build-piece-sprites.sh)
 * with its 512px original — the browser picks whichever actually covers the element's rendered
 * size at its own DPR, rather than every caller always paying for the full-res source regardless
 * of how small it's shown.
 *
 * Originally PieceView-only (the board), but the same 320px copies cover several other surfaces
 * that render the same art smaller than the board does — the tie-break panel (~112px), menu
 * peekers (~132px), and the fight cinematic's smaller beats (~94-130px) — so this lives here
 * rather than duplicated per component. The fight cinematic's *larger* elements (the VS intro
 * heads, the reveal's winner figure — 216-260px) still need the 512px original outright; callers
 * pick their own `sizes` and don't have to use this for those.
 */
export function pieceSrcSet(asset: string): string {
  const small = asset.replace('/assets/pieces/', '/assets/pieces/320/');
  return `${small} 320w, ${asset} 512w`;
}
