import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCloud, paint, period, sharedPose } from '../public/particles.js';
import { poster } from '../site/poster.mjs';

const points = createCloud();
const width = 580, height = 500;
function frame(time) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  paint(points, { width, height, data }, time);
  return data.filter((_, i) => i % 4 === 3);
}

function average(pixels, region) {
  let total = 0, count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (region(x, y)) {
        total += pixels[y * width + x];
        count++;
      }
    }
  }
  return total / count;
}

test('the same cloud carries both surfaces and crosses the display between portraits', () => {
  const human = frame(0), flight = frame(5.15), robot = frame(8.5);
  const edge = x => x < 110 || x > 470;
  const center = (x, y) => x > 165 && x < 415 && y > 95 && y < 388;
  assert.ok(points.every(p => p.human.x * p.machine.x >= 0));
  for (const face of [human, robot]) {
    assert.ok(average(flight, edge) > 5 * average(face, edge));
    assert.ok(average(face, center) > 3 * average(flight, center));
  }
  // At the switch between targets the positions are entirely orbital.
  // At the cycle boundary the head and the surrounding field keep moving.
  for (const time of [5.15, period]) {
    const before = frame(time - .0001), after = frame(time + .0001);
    let delta = 0;
    for (let i = 0; i < before.length; i++) delta += Math.abs(before[i] - after[i]);
    assert.ok(delta / before.length < 1);
  }
});

test('the shared pose has a mechanical lens beside a human eye at the same level', () => {
  const pixels = frame(sharedPose);
  function contrast(center) {
    const radius = (x, y) => Math.hypot(x - center, y - 259);
    const inner = average(pixels, (x, y) => radius(x, y) > 14 && radius(x, y) < 24);
    const outer = average(pixels, (x, y) => radius(x, y) > 28 && radius(x, y) < 38);
    return inner - outer;
  }
  assert.ok(contrast(349) > 80);
  assert.ok(contrast(231) < 50);
  const png = poster();
  assert.equal(png.readUInt32BE(16), width);
  assert.equal(png.readUInt32BE(20), height);
  assert.equal(png[25], 0); // grayscale
});
