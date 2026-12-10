// The canvas's zoom by wheel and by trackpad pinch (docs/features/ui/macos.md "스크롤"). Pure: no React, so
// scripts/mac-check.ts can test it.
//
// Chromium (WebView2) reports a pinch as a wheel with ctrlKey; WebKit (macOS's WKWebView) reports it as Safari's
// gesture events (gesturestart / gesturechange with a running `scale`) instead. Both end in `zoomAt`.

export type View = { x: number; y: number; zoom: number };

/** `view` zoomed by `factor` around the point (px, py) of the pane, which stays put; the zoom kept in [min, max]. */
export function zoomAt(view: View, factor: number, px: number, py: number, min: number, max: number): View {
  const next = Math.min(max, Math.max(min, view.zoom * factor));
  const k = next / view.zoom;
  return { x: px - (px - view.x) * k, y: py - (py - view.y) * k, zoom: next };
}

/** The zoom factor of a ctrl+wheel (or ⌘+wheel): `deltaMode` 1 counts lines. */
export const wheelFactor = (deltaY: number, deltaMode: number) => Math.pow(2, -(deltaY * (deltaMode === 1 ? 20 : 1)) * 0.002);

/** The factor of one gesturechange: its `scale` runs from 1 at gesturestart, so the step is this one over the last. */
export const gestureFactor = (scale: number, last: number) => (last > 0 && scale > 0 ? scale / last : 1);
