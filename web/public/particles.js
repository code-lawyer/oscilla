const { sin, cos, min, max, exp, abs, PI, hypot, floor, sqrt, pow } = Math;
const clamp = (x) => max(0, min(1, x));
function ease(x) {
  const v = clamp(x);
  return v * v * (3 - 2 * v);
}
const bell = (x) => exp(-x * x);
const blend = (a, b, k) => a + (b - a) * k;
export function layerRange(count, layer) {
  const bounds = [0, 0.51, 0.83, 1];
  return [floor(bounds[layer] * count), floor(bounds[layer + 1] * count)];
}
export function relayState(u) {
  const at = 5.7;
  return {
    incoming: ease(u / 0.84) * ease((6.12 - u) / 0.47),
    travel: ease((u - 0.33) / (at - 0.33)),
    echo: bell((u - at) / 0.54) + 0.34 * bell((u - at - 0.92) / 0.89),
    outgoing: ease((u - at + 0.32) / 0.56) * ease((13.6 - u) / 3.8),
    exit: ease((u - at) / 3.6),
  };
}
export function beat(t) {
  // Smoothly speed up or slow down without resetting the beat phase.
  const p = t / 2.96 + 0.155 + 0.088 * sin(0.31 * t) + 0.039 * sin(0.57 * t);
  const q = p - floor(p);
  return (
    (0.91 + 0.09 * cos(0.54 * t)) *
    (bell((q - 0.155) / 0.056) +
      (0.51 + 0.08 * sin(t * 0.35)) * bell((q - 0.306 - 0.009 * sin(t * 0.53)) / 0.079))
  );
}
const PHI = (1 + sqrt(5)) / 2;
const VERTS = [
  [-1, PHI, 0],
  [1, PHI, 0],
  [-1, -PHI, 0],
  [1, -PHI, 0],
  [0, -1, PHI],
  [0, 1, PHI],
  [0, -1, -PHI],
  [0, 1, -PHI],
  [PHI, 0, -1],
  [PHI, 0, 1],
  [-PHI, 0, -1],
  [-PHI, 0, 1],
].map(([x, y, z]) => {
  const len = hypot(x, y, z);
  return [x / len, y / len, z / len];
});

const FACES = [
  [0, 11, 5],
  [0, 5, 1],
  [0, 1, 7],
  [0, 7, 10],
  [0, 10, 11],
  [1, 5, 9],
  [5, 11, 4],
  [11, 10, 2],
  [10, 7, 6],
  [7, 1, 8],
  [3, 9, 4],
  [3, 4, 2],
  [3, 2, 6],
  [3, 6, 8],
  [3, 8, 9],
  [4, 9, 5],
  [2, 4, 11],
  [6, 2, 10],
  [8, 6, 7],
  [9, 8, 1],
];

const EDGES = [];
{
  const seen = new Set();
  for (const [a, b, c] of FACES) {
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const k = u < v ? `${u}-${v}` : `${v}-${u}`;
      if (!seen.has(k)) {
        seen.add(k);
        EDGES.push([u, v]);
      }
    }
  }
}

export function project(t, dx, dy, X, Y, R) {
  let a = 0.36 + sin(t * 0.194) * 0.24 + dy * 0.26,
    b = 0.34 + t * 0.129 + sin(t * 0.24) * 0.117 + dx * 0.38,
    c = 0.13 + 0.12 * cos(t * 0.142);
  const ca = cos(a),
    sa = sin(a),
    cb = cos(b),
    sb = sin(b),
    cc = cos(c),
    sc = sin(c);
  return VERTS.map(([x, y, z]) => {
    const l = x * cb + z * sb,
      m = z * cb - x * sb,
      v = y * ca - m * sa;
    const h = l * cc - v * sc,
      k = l * sc + v * cc,
      d = y * sa + m * ca;
    const r = (R * 5) / (5 - d);
    return { x: h, y: k, z: d, p: [X + h * r, Y + k * r] };
  });
}

if (typeof document !== 'undefined') {
  const canvas = document.querySelector('#field');
  const ctx = canvas?.getContext('2d', { alpha: false });
  if (ctx) mount(canvas, ctx);
}
function mount(canvas, ctx) {
  // CSS coordinates, raster scale K, prism centre X,Y and radius R, signature ox,oy.
  const sky = document.createElement('canvas'),
    g = sky.getContext('2d', { alpha: false });
  let W,
    H,
    K,
    X,
    Y,
    R,
    S,
    ox,
    oy,
    opacity,
    prose,
    image,
    density,
    layoutDirty = true;
  let seed = 81775;
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const normal = () => sqrt(-2 * Math.log(max(Number.EPSILON, rand()))) * cos(rand() * PI * 2);
  const dust = Array.from({ length: 540 }, () => [rand(), rand(), rand(), rand() * 6, rand()]);
  const beads = Array.from({ length: 51800 }, () => [
    rand(),
    normal() * 0.43,
    normal(),
    rand() ** 4,
    rand() * 6.28,
    rand(),
    rand() < 0.06 ? 1 : 0,
  ]);
  const point = (x, y) => [x, y];
  function glow(c, x, y, r, l) {
    if (l < 0.001 || r <= 0) return;
    let f = c.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, 'rgba(255,255,255,' + clamp(l) + ')');
    f.addColorStop(0.25, 'rgba(255,255,255,' + clamp(l * 0.52) + ')');
    f.addColorStop(0.6, 'rgba(255,255,255,' + clamp(l * 0.105) + ')');
    f.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = f;
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  function line(c, a, b, width, alpha) {
    if (alpha < 0.002) return;
    c.beginPath();
    c.moveTo(...a);
    c.lineTo(...b);
    c.lineWidth = width;
    c.strokeStyle = 'rgba(255,255,255,' + clamp(alpha) + ')';
    c.stroke();
  }
  function flare(c, x, y, r, l) {
    glow(c, x, y, r * 11, l * 0.136);
    glow(c, x, y, r * 3, l * 0.52);
    glow(c, x, y, r * 1.15, l * 1.6);
    for (let s of [-1, 1]) {
      line(c, [x, y], [x + s * 5 * r, y], 0.52, l * 0.4);
      line(c, [x, y], [x, y + s * 3 * r], 0.45, l * 0.3);
    }
  }
  function ray(c, a, b, width, strength) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      len = hypot(dx, dy);
    if (len < 1 || strength < 0.001) return;
    c.save();
    c.translate(...a);
    c.rotate(Math.atan2(dy, dx));
    const gr = c.createLinearGradient(0, 0, len, 0);
    for (const [s, v] of [
      [0, 0],
      [0.08, 0.65],
      [0.24, 1],
      [0.63, 0.37],
      [1, 0],
    ])
      gr.addColorStop(s, 'rgba(255,255,255,' + v * strength + ')');
    c.strokeStyle = gr;
    for (const f of [0.08, 0.35, 0.85, 1.8, 3.8]) {
      c.globalAlpha = 0.055 + 0.33 * exp(-f * 2);
      c.lineWidth = max(0.5, width * f);
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(len, 0);
      c.stroke();
    }
    c.restore();
  }
  function pathY(u, t, j) {
    const p = u - X / W,
      m = W < 770,
      a = S * (m ? 0.187 : 0.19),
      f = m ? 6 : 8.1;
    if (j === 2) return H * 0.78 + S * (0.115 * sin(7 * u + t * 0.125) + 0.05 * cos(11 * u - t * 0.21));
    const sway = a * (sin(t * 0.18 + j * 3.5) * 0.39 + sin(p * 4.2 + t * 0.21) * 0.2);
    return (
      Y +
      sway +
      (j === 0
        ? a * (-sin(p * f + t * 0.131 + 0.16) - p * 0.66 + 0.25 * cos(p * 14 - t * 0.16))
        : a * (0.87 * sin(p * f * 0.86 - t * 0.16 + 0.28) - 0.2 * cos(p * 12 + t * 0.19) - p * 0.33))
    );
  }
  const haze = document.createElement('canvas'),
    soft = haze.getContext('2d');
  const yarn = Array.from({ length: 108 }, () => [normal() * 0.43, rand(), rand() * 6.28, rand()]);
  function silk(t, mx, my) {
    // Sparse curved fibres. Their cross section shares the veil's motion.
    g.save();
    g.globalCompositeOperation = 'source-over';
    const steps = 110,
      width = W / steps;
    for (let j = 0; j < 2; j++) {
      const curve = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        curve.push([
          pathY(u, t, j) + my * S * 0.033 * sin(3 * u),
          S * (0.153 + 0.043 * sin(11 * u + 0.21 * t + j * 3)),
          0.9 + 0.39 * cos(6.15 * u + t * (j === 1 ? -0.138 : 0.172) + j * 2.62 + mx * 0.21),
          u * 8.3 - t * 0.219 + j * 1.85,
        ]);
      }
      const w = sky.width,
        h = sky.height;
      for (let i = j * 54; i < j * 54 + 54; i++) {
        const [v, k, phase] = yarn[i];
        const power =
          (0.017 + 0.11 * k ** 3) *
          bell(v * 1.47) *
          (j === 0 ? 1 : 0.65) *
          (W < 770 ? 0.42 : 1) *
          opacity *
          K;
        let a = 0,
          b = 0;
        for (let s = 0; s <= steps; s++) {
          const [base, rib, twist, p] = curve[s],
            u = s / steps,
            x = s * width;
          const r = v + 0.044 * sin(phase + s * 0.064 - t * 0.17) + 0.016 * cos(s * 0.19 + phase + t * 0.3);
          const y = base + rib * (r * twist + 0.169 * sin(4.2 * r + p));
          const guard =
            0.15 +
            0.85 *
              ease((max(0, x - prose.right, prose.left - x) + max(0, y - prose.bottom, prose.top - y)) / 110);
          const limit =
            0.15 + 0.85 * ease((y - 45) / 113) * ease((max(prose.bottom + R, Y + R * 1.65) - y) / 130);
          const l = power * guard * limit * (0.38 + 0.62 * pow(sin(6 * u + t * 0.22 + j), 2));
          let first = Math.ceil(((s - 1) * w) / steps),
            end = Math.ceil((s * w) / steps);
          if (s > 0 && max(b, l) > 0.002) {
            for (let px = first; px < end; px++) {
              const q = (px * steps) / w - s + 1;
              const yy = blend(a, y * K, q),
                iy = floor(yy);
              if (iy < 0 || iy >= h - 1) continue;
              const offset = iy * w + px,
                weight = blend(b, l, q);
              density[offset] += weight * (1 - yy + iy);
              density[offset + w] += weight * (yy - iy);
            }
          }
          a = y * K;
          b = l;
        }
      }
    }
    g.restore();
  }
  function weave(t, mx, my) {
    const w = sky.width,
      h = sky.height,
      buf = image.data;
    density.fill(0);
    const count = floor(min(beads.length, max(17500, W * 27)));
    // Thin each layer in place when the viewport is slow. Preserve its relative
    // brightness and keep the remaining grains on their original trajectories.
    const fraction = [1, 0.79, 0.58, 0.42][quality];
    const exposure = (1.3 + 0.38 * K) * min(1.16, W / 760 + 0.35) * min(2.12, K ** 1.25) / fraction ** 0.72;
    const n = 360;
    const left = prose.left * K,
      right = prose.right * K,
      top = prose.top * K,
      bottom = prose.bottom * K;
    for (let j = 0; j < 3; j++) {
      const gain = j === 2 ? 0.16 + 0.06 * (1 - opacity) : opacity * (j === 0 ? 1 : 0.54);
      if (gain < 0.005) continue;
      const [first, limit] = layerRange(count, j);
      const end = first + floor((limit - first) * fraction);
      const table = new Float32Array((n + 2) * 5);
      for (let i = 0; i < n + 2; i++) {
        const u = i / n,
          k = i * 5;
        const theta = 6.15 * u + t * (j === 1 ? -0.138 : 0.172) + j * 2.62 + mx * 0.21;
        table[k] = (pathY(u, t, j) + my * S * 0.033 * sin(3 * u)) * K;
        table[k + 1] = S * K * (0.153 + 0.043 * sin(11 * u + 0.21 * t + j * 3)) * (j === 2 ? 0.85 : 1);
        table[k + 2] = 0.9 + 0.39 * cos(theta);
        table[k + 3] = u * 8.3 - t * 0.219 + j * 1.85;
        table[k + 4] = 0.54 + 0.46 * pow(cos(theta * 0.78 + 1), 2);
      }
      const dt = t * (j === 1 ? -0.009 : 0.012);
      for (let i = first; i < end; i++) {
        let [u, v, z, b, p, d, free] = beads[i];
        u += dt * (0.6 + d * 0.72) + sin(t * 0.21 + p) * 0.004;
        u -= floor(u);
        const k = floor(u * n) * 5,
          q = u * n - floor(u * n),
          rib = table[k + 1] + q * (table[k + 6] - table[k + 1]);
        const twist = table[k + 2] + q * (table[k + 7] - table[k + 2]),
          phase = table[k + 3] + q * (table[k + 8] - table[k + 3]);
        const fall = free ? sin(t * 0.33 + p) * 0.5 : 0,
          off = v + fall;
        const yy =
          table[k] +
          q * (table[k + 5] - table[k]) +
          rib * (off * twist + 0.169 * sin(4.2 * off + phase) + z * (0.018 + 0.094 * abs(v) + free * 0.19));
        const xx = u * w;
        if (yy < 1 || yy > h - 2 || xx > w - 2) continue;
        const dx = max(0, left - xx, xx - right),
          dy = max(0, top - yy, yy - bottom);
        const guard =
          (0.21 + 0.79 * ease((dx + dy) / (W < 770 ? 46 * K : 98 * K))) *
          (j === 2
            ? 1
            : 0.15 +
              0.85 * ease((yy / K - 45) / 113) * ease((max(prose.bottom + R, Y + R * 1.65) - yy / K) / 130));
        const strength =
          gain *
          guard *
          table[k + 4] *
          (0.73 + 0.27 * sin(t * (0.65 + d) + p)) *
          (0.8 + 0.2 * cos(phase + v * 2));
        const val = (0.138 + 1.42 * b) * strength * exposure;
        const idx = floor(yy) * w + floor(xx),
          fx = xx - floor(xx),
          fy = yy - floor(yy);
        density[idx] += val * (1 - fx) * (1 - fy);
        density[idx + 1] += val * fx * (1 - fy);
        density[idx + w] += val * (1 - fx) * fy;
        density[idx + w + 1] += val * fx * fy;
        if (b > 0.87) {
          const a = val * (b - 0.87) * 2.9;
          density[idx - 1] += a * 0.45;
          density[idx - w] += a * 0.45;
          density[idx + w + 1] += a * 0.25;
          density[idx + w] += a * 0.6;
          density[idx + 1] += a * 0.6;
          density[idx] += a;
        }
      }
    }
    if (opacity > 0.001) silk(t, mx, my);
    const pixels = new Uint32Array(buf.buffer);
    for (let i = 0; i < density.length; i++) {
      const l = density[i];
      pixels[i] = l === 0 ? 0xff000000 : 0xff000000 + floor((221 * l) / (1 + l)) * 65793;
    }
    g.putImageData(image, 0, 0);
    if (opacity > 0.001) {
      // Separate low resolution scattering pass for a subtle glow around the folds.
      const scale = 6;
      if (W < scale || H < scale) return;
      if (haze.width !== floor(W / scale) || haze.height !== floor(H / scale)) {
        haze.width = floor(W / scale);
        haze.height = floor(H / scale);
      }
      soft.drawImage(sky, 0, 0, haze.width, haze.height);
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.41;
      g.drawImage(haze, 0, 0, W, H);
      g.restore();
    }
    g.save();
    g.globalCompositeOperation = 'source-over';
    for (const [x, y, z, p, k] of dust) {
      const sx = ((x + 0.012 * sin(p + t * 0.13) + 1) % 1) * W,
        sy = ((y + t * (0.003 + z * 0.011)) % 1) * H;
      let l = (0.09 + 0.52 * z ** 3) * (0.68 + 0.32 * cos(t * 0.63 + p));
      if (sx < prose.right && sx > prose.left && sy > prose.top && sy < prose.bottom) l *= 0.34;
      if (z > 0.965) glow(g, sx, sy, 4.5 + k * 3, l * 0.27);
      g.fillStyle = 'rgba(255,255,255,' + l + ')';
      g.beginPath();
      g.arc(sx, sy, 0.28 + z ** 4 * 1.07, 0, 6.284);
      g.fill();
    }
    g.restore();
  }
  // Both optical transforms sample a small area around the prism. Limit the source
  // rectangle before rotating it so each facet needn't composite the entire sky.
  function sampleGlass() {
    const left = max(0, X - 2 * R), top = max(0, Y - 2 * R);
    const width = min(W, X + 2 * R) - left, height = min(H, Y + 2 * R) - top;
    const sx = sky.width / W, sy = sky.height / H;
    ctx.drawImage(sky, left * sx, top * sy, width * sx, height * sy, left, top, width, height);
  }

  function crystal(t, pulse, echo, mx, my) {
    const pts = project(t, mx, my, X, Y, R),
      C = ctx;
    const faces = FACES.map((f) => {
      const [a, b, c] = f.map((i) => pts[i]);
      // The centre of each regular face points along its outward normal.
      const ux = a.x + b.x + c.x,
        uy = a.y + b.y + c.y,
        uz = a.z + b.z + c.z,
        l = hypot(ux, uy, uz);
      const x = ux / l,
        y = uy / l,
        z = uz / l;
      const fres = pow(1 - abs(z), 2.5),
        sun = clamp(-0.662 * x - 0.376 * y + 0.648 * z);
      const glint = pow(sun, 36);
      return { a: a.p, b: b.p, c: c.p, x, y, z, glint, fres };
    }).sort((a, b) => a.z - b.z);
    const gain = 0.75 + 0.38 * pulse + 0.43 * echo;
    glow(C, X, Y, R * 1.6, (0.045 + 0.055 * pulse + 0.095 * echo) * opacity);
    // Light leaving an illuminated facet changes direction with the face normal.
    for (let f of faces) {
      const k = ease((f.z - 0.14) / 0.38) * ease((-f.x + 0.2) / 0.8);
      if (k < 0.01) continue;
      const angle = 0.48 + f.y * 0.64 + f.x * 0.18;
      const a = [X - R * f.x * 0.28, Y - R * f.y * 0.28];
      for (let i = 0; i < 3; i++) {
        const u = angle + i * 0.065,
          l = R * (2.35 + i * 0.48 + 0.15 * sin(t * 0.28));
        ray(
          C,
          a,
          [X + l * cos(u), Y + l * sin(u)],
          i === 0 ? R * 0.078 : R * 0.015,
          (0.068 + 0.07 * pulse + 0.14 * echo) * k * opacity,
        );
      }
    }
    for (const f of faces) {
      const { x, y, z, a, b, c, fres, glint } = f;
      if (z < 0.159) continue;
      C.save();
      C.beginPath();
      C.moveTo(...a);
      C.lineTo(...b);
      C.lineTo(...c);
      C.closePath();
      C.clip();
      const scale = 1.035 + 0.21 * (1 - z);
      const shift = R * (0.2 + 0.21 * (1 - z));
      C.save();
      C.translate(X - x * shift, Y - y * shift);
      C.transform(scale + x * x * 0.19, x * y * 0.23, x * y * 0.21, scale + y * y * 0.21, 0, 0);
      C.translate(-X, -Y);
      C.globalAlpha = opacity;
      sampleGlass();
      C.restore();
      C.globalAlpha = opacity;
      C.fillStyle = 'rgba(0,0,0,' + (0.28 + 0.26 * (1 - z)) + ')';
      C.fill();
      // Secondary reflection from an opposing internal facet.
      C.save();
      C.translate(X, Y);
      C.rotate(0.48 + x * 0.52);
      C.scale(1, -0.85);
      C.translate(-X + x * R * 0.65, -Y + y * R * 0.61);
      C.globalCompositeOperation = 'screen';
      C.globalAlpha = opacity * (0.12 + 0.36 * fres);
      sampleGlass();
      C.restore();
      const lift = clamp(0.48 - 0.31 * x - 0.4 * y + 0.1 * z);
      const spec = gain * (0.034 + 0.13 * lift ** 3 + 0.31 * fres + 0.27 * glint);
      const grad = C.createLinearGradient(...a, (b[0] + c[0]) / 2, (b[1] + c[1]) / 2);
      for (const [u, l] of [
        [0, 1],
        [0.14, 0.57],
        [0.72, 0.07],
        [1, 0.36],
      ]) {
        grad.addColorStop(u, 'rgba(255,255,255,' + clamp(l * spec) + ')');
      }
      C.fillStyle = grad;
      C.fill();
      const band = C.createLinearGradient(X + R * (x - y), Y - R, X - R * x, Y + R);
      const k = 0.5 + 0.32 * sin(4 * x + 3 * y + t * 0.26);
      const gloss = (0.028 + 0.21 * glint + 0.06 * fres) * gain;
      for (let [pos, l] of [
        [-0.16, 0],
        [-0.014, 0.68],
        [0, 1],
        [0.008, 0.07],
        [0.15, 0],
      ])
        band.addColorStop(k + pos, 'rgba(255,255,255,' + l * gloss + ')');
      C.fillStyle = band;
      C.fill();
      C.restore();
    }
    for (const [i, j] of EDGES) {
      const a = pts[i],
        b = pts[j];
      const z = (a.z + b.z) / 2,
        x = (a.x + b.x) / 2,
        y = (a.y + b.y) / 2;
      const light =
        0.05 + 0.5 * pow(clamp(0.5 - x * 0.5 - y * 0.4), 2) + 0.13 * sin(x * 7 + y * 6 + t * 0.14);
      const front = ease((z + 0.42) / 0.71);
      const alpha = opacity * gain * (0.027 + 0.043 * (1 - front) + front * max(0.014, light));
      const glint = pow(clamp(-0.8 * x - 0.76 * y + 0.48 * z), 14);
      line(C, a.p, b.p, 0.88, alpha);
      line(C, a.p, b.p, 3, alpha * 0.14);
      if (z > -0.14) {
        const progress = 0.5 + 0.45 * sin(t * 0.32 + i);
        const middle = [blend(a.p[0], b.p[0], progress), blend(a.p[1], b.p[1], progress)];
        const strength = (glint + 0.37 * pow(clamp(0.74 + 0.26 * cos(i + t * 0.46)), 12)) * opacity * gain;
        const grad = C.createLinearGradient(...a.p, ...b.p);
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(progress, 'rgba(255,255,255,' + clamp(strength) + ')');
        grad.addColorStop(1, 'transparent');
        C.strokeStyle = grad;
        C.lineWidth = 1.1;
        C.beginPath();
        C.moveTo(...a.p);
        C.lineTo(...b.p);
        C.stroke();
        glow(C, ...middle, R * 0.12, 0.105 * strength);
      }
    }
    for (let a of pts) {
      const l = clamp(0.4 - 0.38 * a.x - 0.48 * a.y + 0.3 * a.z);
      const shine = opacity * gain * pow(l, 3) * ease((a.z + 0.28) / 0.46);
      if (shine > 0.035) flare(C, ...a.p, max(1, R * 0.014), shine * 0.9);
    }
    glow(C, X - R * 0.14, Y + R * 0.07, R * 0.87, opacity * (0.03 + 0.082 * pulse + 0.22 * echo));
  }
  function transmit(t, start, mx, my) {
    const u = t - start,
      b = beat(t),
      { incoming: hot, travel, echo, outgoing, exit: distance } = relayState(u);
    const tip = point(X - 0.14 * R, Y + 0.07 * R);
    const from = point(ox, oy);
    const mobile = W < 769 && H > W;
    function track(s) {
      const m = sin(PI * s);
      const x = blend(ox, tip[0], s) + m * R * (mobile ? -0.33 : 0.11);
      const base = blend(oy, tip[1], s);
      const follow = pathY(x / W, t, 0) + my * S * 0.033 * sin((3 * x) / W);
      const y = mobile
        ? base + m * R * 0.24
        : blend(base, follow, ease(s * 2.6) * ease((1 - s) * 3.6) * 0.87);
      return [x, y];
    }

    if (opacity > 0.002) {
      // The faint incoming scatter begins at the letter rather than above the header.
      ray(g, tip, from, R * 0.048, opacity * (0.087 + 0.068 * b + 0.119 * hot));
      if (hot > 0) {
        const q = travel;
        let prev = track(q);
        for (let i = 1; i <= 62; i++) {
          const next = track(max(0, q - i * 0.0038));
          const k = (1 - i / 62) ** 2 * hot * opacity;
          line(g, prev, next, 1, 0.66 * k);
          glow(g, ...next, R * 0.068, 0.018 * k);
          prev = next;
        }
        flare(g, ...track(q), max(2, R * 0.017), hot * opacity);
        glow(g, ...track(q), 0.33 * R, 0.11 * hot * opacity);
        glow(g, ...from, R * 0.11, 0.21 * hot * (1 - q) * opacity);
      }
    }
    ctx.drawImage(sky, 0, 0, W, H);
    if (opacity < 0.001) return;
    crystal(t, b, echo, mx, my);
    if (outgoing > 0) {
      const a = outgoing * opacity;
      const q = distance;
      const goal = point(
        min(W * 0.924, X + R * 2.05),
        Y + R * (mobile ? 0.89 : 1.14) + 0.06 * R * sin(t * 0.35),
      );
      const exit = (s) => [
        blend(tip[0], goal[0], s),
        blend(tip[1], goal[1], s) - 0.15 * R * sin(Math.PI * s),
      ];
      ray(ctx, tip, goal, 2.1, a * ease((10 - u) / 3) * 0.44);
      flare(ctx, ...exit(q), max(1.9, R * 0.016), a * (0.9 + 0.15 * sin(u * 3)));
      glow(ctx, ...goal, R * 0.33, a * q * 0.14);
      for (let i = 0; i < 6; i++) {
        const k = ease((u - 8.6 - i * 0.32) / 0.95) * a;
        glow(
          ctx,
          goal[0] + 0.105 * R * cos(i * 4) * i,
          goal[1] + R * 0.071 * sin(i * 4) * i,
          R * 0.041,
          0.5 * k,
        );
      }
    }
  }

  const select = (s) => document.querySelector(s);
  let play,
    again,
    frame = 0,
    prev = 0,
    elapsed = 0,
    relay = 1.15,
    next = 65,
    tx = 0,
    ty = 0,
    mx = 0,
    my = 0;
  const reduce = matchMedia('(prefers-reduced-motion:reduce)');
  let running = !reduce.matches;
  // Keep the original resolution on fast displays. Only step down after a
  // sustained series of late hero frames, ignoring scroll, pause and resize.
  const budgets = [1680000, 1080000, 720000, 500000];
  let quality = 0, samples = 0, late = 0;
  function trackCadence(dt) {
    if (quality === budgets.length - 1 || opacity < 0.8 || dt <= 0) return;
    if (dt > 46) late++;
    if (++samples < 24) return;
    if (late >= 10) {
      quality++;
      layoutDirty = true;
    }
    samples = late = 0;
  }

  function measure() {
    if (W !== canvas.clientWidth || H !== canvas.clientHeight) quality = samples = late = 0;
    W = max(1, canvas.clientWidth);
    H = max(1, canvas.clientHeight);
    K = min(devicePixelRatio || 1, 2, sqrt(budgets[quality] / (W * H)));
    const w = Math.round(W * K),
      h = Math.round(H * K);
    if (!image || sky.width !== w || sky.height !== h) {
      canvas.width = sky.width = w;
      canvas.height = sky.height = h;
      image = g.createImageData(w, h);

      density = new Float32Array(w * h);
      for (let c of [g, ctx]) c.setTransform(w / W, 0, 0, h / H, 0, 0);
    }
    const words = select('.words'),
      box = select('.display');
    prose = words.getBoundingClientRect();
    const head = select('header').getBoundingClientRect();
    const used = Math.ceil(head.height + prose.height + (H <= 740 ? 24 : 50));
    if (box.style.getPropertyValue('--used') !== used + 'px') box.style.setProperty('--used', used + 'px');
    const rect = box.getBoundingClientRect(),
      sig = select('.signature');
    let range = document.createRange();
    range.selectNodeContents(sig);
    const mark = range.getBoundingClientRect();
    ox = min(mark.right + 21, prose.right - 8);
    oy = mark.y + mark.height * 0.5;
    X = rect.left + rect.width * 0.5;
    Y = rect.top + rect.height * 0.49;
    R = min(rect.width, rect.height) * 0.291;
    S = min(900, W, H);
    opacity = ease(min(rect.bottom, H - rect.top) / (rect.height * 0.67));
    layoutDirty = false;
  }
  function draw(now) {
    frame = 0;
    if (document.hidden) return;
    const dt = now - prev;
    if (layoutDirty || dt >= (opacity < 0.01 ? 65 : 32) || !running) {
      if (running && !layoutDirty) trackCadence(dt);
      if (layoutDirty) measure();
      if (running) {
        elapsed += min(0.083, max(0, dt / 1000));
        prev = now;
        mx += (tx - mx) * 0.052;
        my += (ty - my) * 0.052;
        if (elapsed > next && opacity > 0.8) {
          relay = elapsed;
          next = elapsed + 48 + rand() * 35;
        }
      }
      weave(elapsed, mx, my);
      transmit(elapsed, relay, mx, my);
    }
    if (running) request();
  }
  function request() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(draw);
  }
  function refresh() {
    layoutDirty = true;
    request();
  }
  function sync() {
    play.classList.toggle('paused', !running);
    play.title = running ? play.dataset.pause : play.dataset.play;
    play.setAttribute('aria-label', play.title);
    prev = performance.now();
    if (running || layoutDirty) request();
    else {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  function restart() {
    relay = elapsed;
    next = elapsed + 60;
    running = true;
    sync();
  }
  const observer = new ResizeObserver(refresh);
  for (const el of [select('header'), select('.words'), select('.display')]) observer.observe(el);
  play = select('#motion');
  again = select('#replay');
  play.addEventListener('click', () => {
    running = !running;
    sync();
  });
  again.addEventListener('click', restart);
  addEventListener('resize', refresh);
  addEventListener('scroll', refresh, { passive: true });
  addEventListener(
    'pointermove',
    (e) => {
      tx = e.clientX / W - 0.5;
      ty = e.clientY / H - 0.5;
    },
    { passive: true },
  );
  document.addEventListener('pointerleave', () => {
    tx = ty = 0;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame = 0;
    } else sync();
  });
  reduce.addEventListener('change', () => {
    running = !reduce.matches;
    sync();
  });

  // Leave the poster visible until the first successful paint.
  measure();
  weave(0, 0, 0);
  transmit(0, relay, 0, 0);
  select('.still').hidden = true;
  again.hidden = play.hidden = false;
  sync();
}
