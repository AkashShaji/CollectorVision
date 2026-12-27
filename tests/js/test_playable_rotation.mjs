// Camera rotation.
import assert from "node:assert/strict";

import {
  cleanRotation, drawRotated, nextRotation, previewScale, rotatedSize, toCameraPoint,
} from "../../examples/web_scanner/playable/camera-rotation.mjs";
import { test } from "./playable_fixtures.mjs";

// Records where a point of the source ends up on the target canvas.
function project(degrees, sourceWidth, sourceHeight, px, py) {
  const canvas = rotatedSize(sourceWidth, sourceHeight, degrees);
  let origin = [0, 0];
  let angle = 0;
  let result;
  drawRotated({
    canvas,
    save() {}, restore() {},
    translate(x, y) { origin = [x, y]; },
    rotate(radians) { angle = radians; },
    drawImage(_source, _sx, _sy, sw, sh, dx, dy, dw, dh) {
      const x = dx + (px / sw) * dw;
      const y = dy + (py / sh) * dh;
      result = [
        origin[0] + x * Math.cos(angle) - y * Math.sin(angle),
        origin[1] + x * Math.sin(angle) + y * Math.cos(angle),
      ].map((value) => Math.round(value) + 0); // + 0 turns -0 into 0
    },
  }, {}, sourceWidth, sourceHeight, degrees);
  return result;
}

test("a bad stored rotation falls back to none", () => {
  for (const value of [null, "", "45", "-90", 360, "abc", undefined]) assert.equal(cleanRotation(value), 0);
  assert.equal(cleanRotation("270"), 270);
});

test("four presses come back to the start", () => {
  assert.deepEqual([0, 90, 180, 270].map(nextRotation), [90, 180, 270, 0]);
});

test("the camera's top left corner moves clockwise", () => {
  assert.deepEqual(project(0, 1280, 720, 0, 0), [0, 0]);
  assert.deepEqual(project(90, 1280, 720, 0, 0), [720, 0]);
  assert.deepEqual(project(180, 1280, 720, 0, 0), [1280, 720]);
  assert.deepEqual(project(270, 1280, 720, 0, 0), [0, 1280]);
});

test("a tap on the turned picture lands on the same spot of the camera's", () => {
  for (const degrees of [0, 90, 180, 270]) {
    const { width, height } = rotatedSize(1000, 500, degrees);
    const [x, y] = project(degrees, 1000, 500, 200, 400);
    const point = toCameraPoint(x / width, y / height, degrees);
    assert.ok(Math.abs(point.x - 0.2) < 1e-9 && Math.abs(point.y - 0.8) < 1e-9, `${degrees}`);
  }
});

test("a sideways picture is shown whole", () => {
  assert.equal(previewScale(800, 300, 720, 1280, 90), 300 / 1280);
  assert.equal(previewScale(800, 300, 1280, 720, 180), 800 / 1280);
});
