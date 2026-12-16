import { android, EYES, ARM, wrist, elbow } from './android.js';
import { articulate, ease, sculpture } from './figures.js';

const { sin, cos, abs, min, max, sqrt, PI } = Math;
const tau = 2 * PI;
export const period = 30;
export const stillTime = 24;

export function createCloud() {
  let seed = 917;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const stone = sculpture(), robot = android();
  const base = stone.filter(p => p.y > 323 && p.x > 261 + (p.y - 323) * .045);
  const capacity = stone.length - robot.length;
  for (let i = 0; i < capacity; i++) robot.push(base[Math.floor(i * base.length / capacity)]);
  // Preserve a few actual positions through the interval between figures.
  // The others travel independently, with the same phase, orbit and light.
  const cell = p => Math.floor(p.x / 4) + Math.floor(p.y / 4) * 160;
  const memory = new Map();
  for (const [i, p] of robot.entries()) {
    if (p.l > .41 && random() < .038) memory.set(cell(p), i);
  }
  const paired = new Map(), reserved = new Set();
  for (const p of stone) {
    const index = memory.get(cell(p));
    if (index === undefined || p.l < .28) continue;
    memory.delete(cell(p));
    paired.set(p, robot[index]);
    reserved.add(index);
  }
  const travelling = robot.filter((_, i) => !reserved.has(i));
  const points = [];
  function particle() {
    const spark = random() ** 8;
    const stream = random() < .58;
    const r = stream ? .07 + random() ** .86 * .85 : sqrt(random()) * .87;
    const spread = random() + random() + random() - 1.5;
    return {
      phase: random() * tau,
      speed: .066 + random() * .105 + .061 * spark,
      spark, r, stream,
      turn: stream ? (random() < .5 ? 0 : PI) + r * 3.4 + spread * .96 : random() * tau,
      lag: random(),
      energy: .56 + random() * .58,
      jitterX: random() - .5, jitterY: random() - .5,
      size: 1.06 + .65 * random() + .54 * spark,
    };
  }
  // Loose motes keep moving even when the sculpture is fully assembled.
  for (let i = 0; i < 3000; i++) {
    const p = particle();
    p.stream = false;
    if (i % 3 === 0) p.speed *= -.64;
    p.turn = random() * tau;
    p.r = sqrt(random()) * .79;
    points.push(p);
  }
  const loose = points.length;
  let next = 0;
  for (const human of stone) {
    const p = particle();
    p.kept = paired.has(human);
    p.human = human;
    p.machine = paired.get(human) ?? travelling[next++];
    p.fray = random() ** 5;
    points.push(p);
  }
  return { points, loose };
}

function dot(data, width, height, x, y, size, alpha) {
  if (alpha < .012 || x < 0 || y < 0 || x + size >= width || y + size >= height) return;
  const endX = x + size, endY = y + size;
  for (let j = Math.floor(y); j < endY; j++) {
    const h = min(j + 1, endY) - max(j, y);
    for (let i = Math.floor(x); i < endX; i++) {
      const w = min(i + 1, endX) - max(i, x);
      const k = 4 * (i + j * width) + 3;
      data[k] += (255 - data[k]) * h * w * alpha;
    }
  }
}

function glow(data, width, height, x, y, r, alpha) {
  const x0 = max(0, Math.floor(x - r)), x1 = min(width, x + r);
  const y0 = max(0, Math.floor(y - r)), y1 = min(height, y + r);
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const f = 1 - ((i + .5 - x) ** 2 + (j + .5 - y) ** 2) / (r * r);
      if (f <= 0) continue;
      const k = 4 * (j * width + i) + 3;
      data[k] += (255 - data[k]) * alpha * f * f * f;
    }
  }
}

// Travel to the first figure, release, gather again and lift the gaze.
// Switch surfaces only while the travelling points are entirely in flight.
export function flight(t, lag) {
  if (t < 16) return 1 - ease((t - 3.38 - 1.68 * lag) / 2.97)
    + ease((t - 11.83 - 1.52 * lag) / 2.63);
  return 1 - ease((t - 16 - 1.54 * lag) / 2.46)
    + ease((t - 25.24 - 1.54 * lag) / 2.96);
}

// The nearer forearm casts a soft shadow across the far arm as the hand
// moves away from the chin. Work in the local space of its tapered shell.
function shadow(p, [c, s, u, v]) {
  if (p.x > 177 || p.y > 266 || p.z > 110) return 1;
  const x = (p.x - u) * c + (p.y - v) * s - elbow[0];
  const y = (p.y - v) * c - (p.x - u) * s - elbow[1];
  const dx = wrist[0] - elbow[0], dy = wrist[1] - elbow[1];
  const t = max(0, min(1, (x * dx + y * dy) / (dx * dx + dy * dy)));
  const r = 20 - 9 * t;
  return .04 + .96 * ease(((x - t * dx) ** 2 + (y - t * dy) ** 2 - r * r) / 340);
}

// Stage coordinates use the backing-store pixels of the full viewport.
// Only the destination, never the orbital field, follows the letter on scroll.
export function paint(cloud, buffer, seconds, stage) {
  const { width, height, data } = buffer;
  const { points, loose } = cloud;
  const t = seconds % period;
  const { cx = width / 2, cy = height / 2, size = min(width, height),
    pixel = 1, presence = 1 } = stage ?? {};
  const k = size / 552;
  const machine = t >= 16;
  const { bones, eye } = articulate(t);
  const sway = .029 * sin(seconds * .68);
  const pitch = .021 * cos(seconds * .49);
  const centerX = width / 2 + (cx - width / 2) * .87;
  const centerY = min(height * .68, height / 2 + (cy - height / 2) * .72);
  const span = max(width * .64, min(width, height) * .89);
  const tilt = -.28 + .14 * sin(seconds * .34);
  const ct = cos(tilt), st = sin(tilt);
  const bridge = ease((t - 13) / 5);
  const gleam = ease((t - 12.7) / 1.9) * ease((19.25 - t) / 2);
  const limit = presence > 0 ? points.length : loose;
  // Transparent white. A single typed array fill avoids allocating per frame.
  new Uint32Array(data.buffer, data.byteOffset, width * height).fill(0x00ffffff);
  for (let i = 0; i < limit; i++) {
    const p = points[i];
    const ambient = i < loose;
    const drift = sin(seconds * 1.32 + p.phase);
    let x = 0, y = 0, a = 0, d = 0, shine = 0;
    let fly = 1, trailX = 0, trailY = 0;
    if (!ambient) {
      const remnant = p.kept && t >= 10 && t < 24;
      const q = machine ? p.machine : p.human;
      const lag = .66 * p.lag + .34 * (1 - q.y / 544);
      const stone = q.y > 333 && q.x > 264;
      const shed = stone && !p.kept ? p.fray * (.09 + .084 * drift) : 0;
      fly = remnant ? 0 : max(flight(t, lag), shed);
      if (fly < 1) {
        const [c, s, u, v] = bones[q.part];
        let X = q.x * c - q.y * s + u, Y = q.x * s + q.y * c + v;
        let light = machine && !q.part ? q.l * shadow(q, bones[ARM]) : q.l;
        let z = q.z - 70;
        if (remnant && t > 13 && t < 18) {
          X = p.human.x + (p.machine.x - p.human.x) * bridge;
          Y = p.human.y + (p.machine.y - p.human.y) * bridge;
          light = p.human.l + (p.machine.l - p.human.l) * bridge;
          z = p.human.z - 70 + (p.machine.z - p.human.z) * bridge;
        }
        x = cx + (X - 225 + z * sway + p.jitterX * 1.28 + drift * .37) * k;
        y = cy + (Y - 255 + z * pitch + p.jitterY * 1.28 + .35 * cos(seconds + p.phase)) * k;
        a = light * p.energy * (1.12 + drift * .13);
        d = (p.size + .15) * k;
        if (stone) a *= .86 + .14 * drift;
        if (remnant && gleam > 0) {
          const pulse = gleam * (.74 + .26 * drift);
          a += pulse * .72;
          d += .61 * k * pulse;
          shine = .46 * pulse;
        } else if (q.part === EYES) {
          a *= eye;
          d *= 1.28;
          shine = eye * .24;
        } else if (p.spark > .91 && light > .45) {
          shine = a * .36;
        }
      }
      // A short tangent behind the brightest travellers gives a sense of
      // direction. Derive it from the same orbit, independent of frame rate.
      if (p.spark > .83 && fly > 0 && fly < 1) {
        trailX = fly - flight(t - .016, lag);
        if (shed >= fly) trailX = 0;
      }
    }
    if (fly > 0) {
      const w = seconds * p.speed * (ambient ? .46 : 1);
      const rot = w + p.turn;
      const depth = .5 + .5 * sin(w * 2 + p.phase);
      const r = p.r * (.89 + .19 * depth);
      let sx, sy;
      if (p.stream) {
        const a = rot + .42 * sin(w + p.phase);
        const rx = span * r * cos(a);
        const ry = span * r * sin(a) * (.43 + .12 * depth);
        sx = centerX + rx * ct - ry * st;
        sy = centerY + ry * ct + rx * st;
      } else {
        sx = width * (.5 + r * cos(rot));
        sy = height * (.5 + r * sin(rot));
      }
      const wind = fly * (1 - fly) * (.71 + .42 * drift);
      const dx = sx - x, dy = sy - y;
      if (trailX) {
        const arc = (1 - 2 * fly) * (.71 + .42 * drift);
        trailY = (dy + dx * arc) * trailX;
        trailX *= dx - dy * arc;
      }
      x += dx * fly - dy * wind;
      y += dy * fly + dx * wind;
      const star = p.spark * (.37 + .63 * depth);
      const power = (ambient ? .30 : .072) + star * (ambient ? 1.72 : 1.02);
      const diameter = (.7 + star * (ambient ? 2.12 : 1.26)) * pixel;
      a += (power * (.84 + .43 * drift) - a) * fly;
      d += (diameter - d) * fly;
      shine += (star * .44 - shine) * fly;
    }
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    a = min(1, a) * (ambient ? 1 : presence);
    // Use soft edges around the letter and controls. No orbit is clipped
    // at a text boundary and a bright point never washes out a word.
    if (stage?.text) {
      const margin = 78 * pixel;
      const gap = max(stage.text[0] - x, x - stage.text[2], stage.text[1] - y, y - stage.text[3]);
      const word = .24 + .76 * ease((gap + 26 * pixel) / margin);
      const prose = .31 + .69 * ease(min(y - stage.top, stage.bottom - y) / margin + .32);
      a *= min(word, prose);
    }
    const luminous = a;
    if (shine > .115) glow(data, width, height, x, y, d * 3.2, shine * luminous);
    if (trailX && luminous > .15) {
      for (let j = 1; j <= 5; j++) {
        const back = j / 6;
        dot(data, width, height, x - d * .5 - trailX * back, y - d * .5 - trailY * back,
          d * .83, luminous * .42 * (1 - back));
      }
    }
    dot(data, width, height, x - d * .5, y - d * .5, d, luminous);
  }
}

if (typeof document !== 'undefined') {
  const canvas = document.querySelector('#field');
  const ctx = canvas.getContext('2d');
  if (ctx) mount(canvas, ctx);
}

function mount(canvas, ctx) {
  const destination = document.querySelector('.display');
  const letter = document.querySelector('.letter');
  const words = document.querySelector('.words');
  const button = document.getElementById('motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const cloud = createCloud();
  let buffer, stage, frame;
  let running = !reduced.matches;
  let elapsed = running ? 0 : stillTime;
  let dirty = true, last = 0;

  function layout() {
    const width = max(1, canvas.clientWidth), height = max(1, canvas.clientHeight);
    const scale = min(devicePixelRatio || 1, 2, sqrt(2300000 / (width * height)));
    const w = max(1, Math.round(width * scale)), h = max(1, Math.round(height * scale));
    if (!buffer || buffer.width !== w || buffer.height !== h) {
      canvas.width = w;
      canvas.height = h;
      buffer = ctx.createImageData(w, h);
    }
    const box = destination.getBoundingClientRect();
    const text = words.getBoundingClientRect();
    const hero = letter.getBoundingClientRect();
    stage = {
      cx: (box.left + box.width / 2) * scale,
      cy: (box.top + box.height / 2) * scale,
      size: min(box.height, box.width * 1.24) * scale,
      pixel: scale * min(1, .55 + width / 2300),
      presence: ease(min(box.bottom, height - box.top) / max(1, box.height * .64)),
      top: hero.top * scale, bottom: hero.bottom * scale,
      text: [text.left * scale, text.top * scale, text.right * scale, text.bottom * scale],
    };
    dirty = false;
  }

  function render(now) {
    frame = undefined;
    if (document.hidden) return;
    const delta = now - last;
    // Only the few permanent lights move behind the long-form copy.
    const due = running && delta >= (stage?.presence === 0 ? 1000 / 15 : 1000 / 30) - 1;
    if (dirty || due) {
      if (dirty) layout();
      if (due) {
        elapsed += min(delta, 90) / 1000;
        last = now;
      }
      paint(cloud, buffer, elapsed, stage);
      ctx.putImageData(buffer, 0, 0);
    }
    if (running) frame = requestAnimationFrame(render);
  }

  function refresh() {
    dirty = true;
    if (!document.hidden && frame === undefined) frame = requestAnimationFrame(render);
  }

  function sync() {
    cancelAnimationFrame(frame);
    frame = undefined;
    button.classList.toggle('paused', !running);
    button.setAttribute('aria-label', running ? button.dataset.pause : button.dataset.play);
    last = performance.now();
    if (!document.hidden && (dirty || running)) frame = requestAnimationFrame(render);
  }

  last = performance.now();
  render(last);
  document.querySelector('.still').hidden = true;
  button.hidden = false;
  button.addEventListener('click', () => { running = !running; sync(); });
  reduced.addEventListener('change', () => {
    running = !reduced.matches;
    if (!running) {
      elapsed = stillTime;
      dirty = true;
    }
    sync();
  });
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('scroll', refresh, { passive: true });
  window.addEventListener('resize', refresh);
  const observer = new ResizeObserver(refresh);
  for (const node of [canvas, destination, letter, words]) observer.observe(node);
  sync();
}
