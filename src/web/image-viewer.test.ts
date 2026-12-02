import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampPan,
  clampZoom,
  computeActualScale,
  MAX_ZOOM,
  MIN_ZOOM,
  zoomAtPoint,
} from "./image-viewer.js";

test("clampZoom bounds zoom scale and guards non-finite or non-positive inputs", () => {
  assert.equal(clampZoom(1), 1);
  assert.equal(clampZoom(0.05), MIN_ZOOM);
  assert.equal(clampZoom(20), MAX_ZOOM);
  assert.equal(clampZoom(0), 1);
  assert.equal(clampZoom(-2), 1);
  assert.equal(clampZoom(Number.NaN), 1);
});

test("clampPan centers at scale <= 1 and bounds pan to scaled overflow", () => {
  const metrics = { baseWidth: 600, baseHeight: 400, stageWidth: 800, stageHeight: 600 };

  assert.deepEqual(clampPan(120, -80, 1, metrics), { tx: 0, ty: 0 });
  assert.deepEqual(clampPan(120, -80, 0.5, metrics), { tx: 0, ty: 0 });

  // At 2x: 1200x800 inside 800x600 => maxX = 200, maxY = 100
  assert.deepEqual(clampPan(300, -150, 2, metrics), { tx: 200, ty: -100 });
  assert.deepEqual(clampPan(40, 25, 2, metrics), { tx: 40, ty: 25 });

  // Zero-sized metrics (e.g. jsdom) never produce NaN
  assert.deepEqual(
    clampPan(50, 50, 2, { baseWidth: 0, baseHeight: 0, stageWidth: 0, stageHeight: 0 }),
    { tx: 0, ty: 0 },
  );
});

test("zoomAtPoint anchors zoom around pointer offset and resets pan when returning to fit", () => {
  const metrics = { baseWidth: 800, baseHeight: 600, stageWidth: 800, stageHeight: 600 };

  // Zoom from 1x to 2x around point (100, -50) relative to stage center:
  // rawTx = 100 - (100 - 0) * 2 = -100, rawTy = -50 - (-50 - 0) * 2 = 50
  // maxX = (1600 - 800)/2 = 400, maxY = (1200 - 600)/2 = 300
  assert.deepEqual(zoomAtPoint({ scale: 1, tx: 0, ty: 0 }, 2, 100, -50, metrics), {
    scale: 2,
    tx: -100,
    ty: 50,
  });

  // Zooming back to 1x resets pan to origin
  assert.deepEqual(zoomAtPoint({ scale: 2, tx: -100, ty: 50 }, 1, 100, -50, metrics), {
    scale: 1,
    tx: 0,
    ty: 0,
  });
});

test("computeActualScale returns native pixel ratio for large images and 2x fallback otherwise", () => {
  assert.equal(computeActualScale(2400, 1200, 800, 400), 3);
  assert.equal(computeActualScale(10000, 10000, 500, 500), MAX_ZOOM);
  // Already displayed at native resolution (<= 1.05x) -> toggle target is 2x
  assert.equal(computeActualScale(400, 300, 400, 300), 2);
  // Missing intrinsic dimensions (e.g. SVG or jsdom) -> safe 2x fallback
  assert.equal(computeActualScale(0, 0, 0, 0), 2);
});
