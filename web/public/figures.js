import { relief } from './relief.js';
import { elbow, wrist, neck, HEAD, EYES, ARM, PALM, DIGIT } from './android.js';

export function sculpture() {
  const bytes = atob(relief);
  let i = 0;
  const byte = () => bytes.charCodeAt(i++);
  const word = () => byte() + 256 * byte();
  const points = [];
  for (let y = 0; i < bytes.length; y++) {
    for (let span = byte(); span > 0; span--) {
      const first = word(), end = word();
      for (let x = first; x < end; x++) {
        const z = (byte() - 108) * 1.5;
        points.push({ x: (x + .5) * 1.6, y: (y + .5) * 1.6, z, l: byte() / 184, part: 0 });
      }
    }
  }
  return points;
}

export function ease(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

// Projected rigid rotations, in parent space. The fingers follow the hand,
// the hand follows the forearm. One matrix per joint, never one per sample.
function turn([x, y], a, [c, s, u, v] = [1, 0, 0, 0]) {
  const C = Math.cos(a), S = Math.sin(a);
  const dx = x - x * C + y * S, dy = y - x * S - y * C;
  return [c * C - s * S, s * C + c * S, u + dx * c - dy * s, v + dx * s + dy * c];
}

export function articulate(t) {
  const rise = ease((t - 19.66) / 3.62);
  const reach = ease((t - 20.27) / 3.28);
  const open = ease((t - 20.78) / 2.48);
  const bones = [];
  bones[0] = [1, 0, 0, 0];
  bones[HEAD] = bones[EYES] = turn(neck, rise * 1.045);
  bones[ARM] = turn(elbow, -1.045 * reach);
  bones[PALM] = turn(wrist, -.76 * open, bones[ARM]);
  for (let i = 0; i < 4; i++) {
    const joint = [121 + 5 * i, 118 + 1.9 * i];
    bones[DIGIT + i] = turn(joint, -(.83 + i * .105) * open, bones[PALM]);
  }
  return { bones, eye: ease((t - 22.16) / .91) };
}
