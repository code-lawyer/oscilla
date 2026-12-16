import { pair } from './portraits.js';

const TAU = Math.PI * 2;
const { sin, cos, min, max, abs } = Math;
export const period = 16;
export const sharedPose = 13;

function ease(x) {
  const t = max(0, min(1, x));
  return t * t * (3 - 2 * t);
}

export function createCloud() {
  let seed = 875;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const points = [];
  // One sample per cell, with jitter to break up latitude lines.
  const rows = 186;
  for (let row = 0; row < rows; row++) {
    const angle = (row + .5) / rows * 2.655 - 1.088;
    const n = Math.ceil((angle > .36 ? 225 : 317) * cos(angle));
    for (let col = 0; col < n; col++) {
      const t = (col + .5 + .31 * (random() - .5)) / n * 2 - 1;
      const u = 1.3 * t + .72 * t ** 3;
      const v = angle + (random() - .5) * .005;
      const [human, machine] = pair(u, v);
      const spark = random() ** 8;
      const phase = random() * TAU;
      const arm = Math.floor(random() * 3);
      const temple = ease((abs(u) - 1) * 1.1) * ease((abs(v + .09) - .13) * 3.6);
      const border = max(temple, ease((v - .53) * 1.25), ease((-v - .94) * 7));
      const release = random();
      points.push({
        human, machine, phase, spark,
        ring: arm * TAU / 3 + (random() + random() - 1) * .69,
        orbit: (random() + random() - 1) * .40,
        speed: .40 + random() * .53,
        loose: release < .052 ? 1 : border * .36 * release ** 8,
        shed: border * (1 - release) ** 3,
        lag: .62 * random() + .38 * (human.x * .58 + .5),
        energy: .64 + .36 * random(),
        size: 1.15 + .92 * random() + .93 * spark,
      });
    }
  }
  return points;
}

// Alpha coverage at fractional coordinates keeps subpixel lights stable.
function dot(data, width, height, x, y, size, alpha) {
  if (alpha < .014 || x < 0 || y < 0 || x + size >= width || y + size >= height) return;
  const endX = x + size, endY = y + size;
  for (let j = Math.floor(y); j < endY; j++) {
    const h = min(j + 1, endY) - max(j, y);
    for (let i = Math.floor(x); i < endX; i++) {
      const w = min(i + 1, endX) - max(i, x);
      const offset = 4 * (i + j * width) + 3;
      data[offset] += (255 - data[offset]) * h * w * alpha;
    }
  }
}

function glow(data, width, height, x, y, radius, alpha) {
  if (alpha < .05) return;
  const x0 = max(0, Math.floor(x - radius));
  const x1 = min(width, x + radius);
  const y0 = max(0, Math.floor(y - radius));
  const y1 = min(height, y + radius);
  const r2 = radius * radius;
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const f = 1 - ((i + .5 - x) ** 2 + (j + .5 - y) ** 2) / r2;
      if (f <= 0) continue;
      const offset = 4 * (j * width + i) + 3;
      data[offset] += (255 - data[offset]) * alpha * f * f * f;
    }
  }
}

// Each point keeps its identity. It can leave either surface, travel on its
// own orbit, and settle at the same facial landmark on the other surface.
export function paint(points, buffer, seconds) {
  const { data, width, height } = buffer;
  const t = seconds % period;
  const split = ease((t - 10.5) / 2) * ease((16 - t) / 2.3);
  const yaw = -.355 * cos(t * TAU / period) * (1 - split);
  const c = cos(yaw), s = sin(yaw);
  const pitch = .055 * sin(t * TAU / period) * (1 - split);
  const scale = width / 580;
  for (let i = 3; i < data.length; i += 4) data[i] = 0;
  for (const p of points) {
    const swap = (p.human.x < 0 ? 12.04 : 13.95) + p.human.x * 1.46;
    const returning = (t - swap - (p.lag - .5) * .27) / .55;
    const machine = t >= 5.15 && returning < 0;
    const q = machine ? p.machine : p.human;
    const scatter = min(ease((t - 2.02 - p.lag * 1.12) / 1.63), ease((8.13 - t - p.lag * 1.12) / 1.63));
    const flight = max(p.loose, scatter, ease(1 - abs(returning)), p.shed * (.13 + .11 * sin(seconds * 2 + p.phase)));
    const drift = sin(p.phase + seconds * 1.31);
    const z = q.z * c - q.x * s;
    const facing = q.nz * c - q.nx * s;
    let x = q.x * c + (q.z - .31) * s;
    let y = q.y - z * pitch;
    const fade = ease((facing + .16) * 4.3);
    const rim = max(0, 1 - abs(facing) * 3.7);
    let alpha = (q.intensity + .38 * rim) * fade * p.energy * (.96 + .12 * drift);
    let size = p.size * (1 + .13 * z) * (q.y > .4 ? .89 : 1);
    let depth = z;
    if (flight > 0) {
      const a = seconds * p.speed + p.phase;
      const b = p.ring + seconds * .47 + a * 2;
      const r = .91 + .46 * cos(b) + p.orbit;
      const wx = 1.24 * r * cos(a) + .19 * sin(b);
      const wy = .70 * r * sin(a) + .42 * sin(b);
      const wz = .72 * cos(b) + .47 * sin(a);
      const wind = flight * (1 - flight) * 1.6;
      x += (wx - x) * flight - wind * sin(a);
      y += (wy - y) * flight + wind * cos(a);
      depth += (wz - depth) * flight;
      const brightness = (.11 + p.spark * 1.02) * (.76 + .39 * wz) * (1 + .43 * drift);
      alpha += (brightness - alpha) * flight;
      size += (.75 + p.spark * (1.14 + .61 * wz) - size) * flight;
    }
    const zoom = 177 * (1 + .058 * depth);
    const px = 290 + x * zoom + .3 * drift;
    const py = 254 - y * zoom + .30 * sin(p.phase - seconds);
    alpha *= ease(min(px, py, 580 - px, 500 - py) / 42);
    if (p.spark > .6 && flight > .22) {
      glow(data, width, height, (px + size / 2) * scale, (py + size / 2) * scale,
        2.32 * size * scale, alpha * p.spark * flight * .39);
    }
    dot(data, width, height, px * scale, py * scale, size * scale, min(1, alpha));
  }
}

if (typeof document !== 'undefined') {
  const canvas = document.querySelector('.display canvas');
  const ctx = canvas.getContext('2d');
  if (ctx) mount(canvas, ctx);
}

function mount(canvas, ctx) {
  const button = document.getElementById('motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const points = createCloud();
  let buffer;
  let running = !reduced.matches;
  let visible = false;
  let elapsed = sharedPose;
  let last = 0;
  let frame;

  function draw() {
    paint(points, buffer, elapsed);
    ctx.putImageData(buffer, 0, 0);
  }
  function tick(now) {
    if (now - last >= 1000 / 30 - 1) {
      elapsed += min(now - last, 80) / 1000;
      last = now;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }

  function sync() {
    cancelAnimationFrame(frame);
    button.classList.toggle('paused', !running);
    button.setAttribute('aria-label', running ? button.dataset.pause : button.dataset.play);
    if (running && visible && !document.hidden) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function resize() {
    const dpr = min(window.devicePixelRatio || 1, 2);
    const width = min(1280, max(1, Math.round(canvas.clientWidth * dpr)));
    if (buffer?.width === width) return;
    canvas.width = width;
    canvas.height = Math.round(width * 500 / 580);
    buffer = ctx.createImageData(canvas.width, canvas.height);
    buffer.data.fill(255);
    draw();
  }

  resize();
  document.querySelector('.still').hidden = true;
  button.hidden = false;
  button.addEventListener('click', () => { running = !running; sync(); });
  reduced.addEventListener('change', () => {
    running = !reduced.matches;
    if (!running) {
      elapsed = sharedPose;
      draw();
    }
    sync();
  });
  document.addEventListener('visibilitychange', sync);
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(canvas);
  sync();
}
