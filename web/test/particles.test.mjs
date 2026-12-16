import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCloud, flight, paint, period, stillTime } from '../public/particles.js';
import { articulate } from '../public/figures.js';
import { ARM, HEAD, elbow, wrist } from '../public/android.js';
import { poster } from '../site/poster.mjs';

const cloud = createCloud();
const width = 1000, height = 640;
const stage = { cx: 712, cy: 315, size: 552, pixel: 1 };

function frame(t, presence = 1) {
  const data = new Uint8ClampedArray(width * height * 4);
  paint(cloud, { data, width, height }, t, { ...stage, presence });
  return data;
}

function brightness(data, x, y, w, h) {
  let sum = 0;
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) sum += data[(j * width + i) * 4 + 3];
  }
  return sum / (w * h);
}

function difference(a, b) {
  let delta = 0;
  for (let i = 3; i < a.length; i += 4) delta += Math.abs(a[i] - b[i]);
  return delta / (width * height);
}

test('both sculptures use the same particles and keep shared points in place', () => {
  const movers = cloud.points.slice(cloud.loose);
  assert.ok(movers.length > 35000);
  for (const target of ['human', 'machine']) {
    assert.equal(new Set(movers.map(p => p[target])).size, movers.length);
    for (const p of movers) {
      const { x, y, z, l } = p[target];
      assert.ok([x, y, z, l].every(Number.isFinite));
    }
  }
  const memory = movers.filter(p => p.kept);
  assert.ok(memory.length > 100 && memory.length < movers.length / 40);
  for (const { human, machine } of memory) {
    assert.ok(Math.hypot(human.x - machine.x, human.y - machine.y) < 6);
  }
});

test('the field reaches every corner, assembles twice and loops without a cut', () => {
  assert.equal(period, 30);
  const opening = frame(0), human = frame(9), between = frame(16), machine = frame(19.75);
  for (const sky of [opening, between]) {
    for (const x of [0, width - 120]) {
      for (const y of [0, height - 100]) assert.ok(brightness(sky, x, y, 120, 100) > .8);
    }
    for (const figure of [human, machine]) {
      assert.ok(brightness(figure, 550, 60, 305, 475) > 2.8 * brightness(sky, 550, 60, 305, 475));
      assert.ok(brightness(sky, 0, 0, 350, height) > 2 * brightness(figure, 0, 0, 350, height));
    }
  }
  for (const t of [16, period]) {
    for (const lag of [0, .5, 1]) assert.equal(flight(t, lag), 1);
    assert.ok(difference(frame(t - .0001), frame(t + .0001)) < .15);
  }
});

test('the gaze rises first, the palm leaves the chin and the eyes light up last', () => {
  const seated = articulate(19.5), lifting = articulate(20.25), reaching = articulate(22);
  const awake = articulate(stillTime);
  assert.notDeepEqual(lifting.bones[HEAD], seated.bones[HEAD]);
  assert.deepEqual(lifting.bones[ARM], seated.bones[ARM]);
  assert.notDeepEqual(reaching.bones[ARM], seated.bones[ARM]);
  assert.equal(reaching.eye, 0);
  assert.equal(awake.eye, 1);
  const [c, s, u, v] = awake.bones[ARM];
  const [x, y] = wrist;
  const length = Math.hypot(x - elbow[0], y - elbow[1]);
  assert.ok(Math.abs(Math.hypot(x * c - y * s + u - elbow[0], x * s + y * c + v - elbow[1]) - length) < .001);
  const before = frame(19.75), after = frame(stillTime);
  assert.ok(brightness(after, 491, 232, 82, 60) > brightness(before, 491, 232, 82, 60) + 25);
  assert.ok(brightness(after, 558, 146, 76, 71) < brightness(before, 558, 146, 76, 71) / 3);
});

test('the article retains drifting lights without the figure and the fallback is grayscale', () => {
  const a = frame(9, 0), b = frame(11, 0);
  assert.ok(difference(a, b) > .1);
  assert.ok(brightness(a, 550, 60, 305, 475) < 3);
  const png = poster();
  assert.equal(png.readUInt32BE(16), 616);
  assert.equal(png.readUInt32BE(20), 560);
  assert.equal(png[25], 0);
});
