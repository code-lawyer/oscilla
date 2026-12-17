import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { beat, layerRange, project, relayState } from '../public/particles.js';

test('three veils partition the complete particle buffer even at the wide-screen cap', () => {
  for (const count of [17500, 38880, 51799, 51800]) {
    let offset = 0;
    for (let layer = 0; layer < 3; layer++) {
      const [first, end] = layerRange(count, layer);
      assert.equal(first, offset);
      assert.ok(end > first && end <= count);
      offset = end;
    }
    assert.equal(offset, count);
  }
});

test('two distinct peaks settle into darkness with variable spacing', () => {
  assert.ok(beat(0) > 0.9);
  assert.ok(beat(0.4) > 0.45 && beat(0.4) < beat(0));
  assert.ok(beat(0.22) < beat(0.4));
  assert.ok(beat(1.5) < 0.01);
  assert.ok(beat(2.96) < 0.5);
});

test('light leaves the letter, crosses the crystal, reappears and fades', () => {
  assert.equal(relayState(-1).incoming, 0);
  assert.equal(relayState(3).incoming, 1);
  assert.equal(relayState(3).outgoing, 0);
  assert.equal(relayState(5.7).travel, 1);
  assert.ok(relayState(5.7).echo > 0.95);
  assert.equal(relayState(9.5).incoming, 0);
  assert.equal(relayState(9.5).outgoing, 1);
  assert.equal(relayState(9.5).exit, 1);
  assert.equal(relayState(14).outgoing, 0);
});

test('the rotating prism stays inside its aperture and the no-script frame is present', () => {
  for (let t = 0; t < 90; t += 0.5) {
    const vertices = project(t, 0.5, -0.5, 312, 284, 165);
    assert.equal(vertices.length, 12);
    for (const { p: [x, y] } of vertices) {
      assert.ok(Math.hypot(x - 312, y - 284) < 170);
    }
  }
  const png = readFileSync(new URL('../site/portrait.png', import.meta.url));
  assert.equal(png.readUInt32BE(16), 624);
  assert.equal(png.readUInt32BE(20), 568);
  assert.ok(png.length > 5000);
});
