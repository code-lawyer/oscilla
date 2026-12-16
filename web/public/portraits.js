import { profile } from './profile.js';

const clamp = x => Math.min(1, Math.max(0, x));
const bell = x => Math.exp(-x * x);
const range = (x, a, b) => clamp((x - a) / (b - a));
const { abs, cos, sin, hypot, max, min } = Math;

// Both heads share the same latitude and longitude for every point.
// The profile is symmetric, so only half of the human surface is stored.
function radius(u, v) {
  const x = min(94.999, abs(u) * 95 / 2.1);
  const y = min(162.999, max(0, (v + 1.09) * 163 / 2.6598));
  const i = Math.floor(x), j = Math.floor(y);
  const a = profile[j], b = profile[j + 1];
  const t = x - i, s = y - j;
  return (1 - s) * (a[i] + (a[i + 1] - a[i]) * t) + s * (b[i] + (b[i + 1] - b[i]) * t);
}

// The android has a machined shell, a recessed visor and two cheek plates.
// Keep the sockets, mouth line and jaw registered to the human head.
function shell(u, v) {
  const a = abs(u);
  const side = sin(a) * cos(v) / .81;
  const up = sin(v) / 1.15;
  const forward = cos(a) * cos(v) / .98;
  const r = (abs(side) ** 2.55 + abs(up) ** 2.55 + abs(forward) ** 2.55) ** (-1 / 2.55);
  const mask = range(.235 - abs(v + .015), 0, .04) * range(.95 - a, 0, .09);
  const jaw = range(-v, .15, .88) * range(a, .2, .96);
  const human = radius(u, v);
  const blend = 1 - range(-v, .60, .89) * range(.98 - a, 0, .85);
  return human + blend * (.76 * (r - human) - .07 * mask - .085 * jaw);
}

function skin(x, y, z, light) {
  if (z < .46) return light;
  const dx = abs(x) - .31;
  const eyeY = y + .026 - .045 * dx;
  const lid = .055 * max(0, 1 - (dx / .149) ** 2);
  const brow = .137 - 1.55 * (dx + .015) ** 2;
  const lip = y + .677 - .57 * x * x;
  if (abs(dx) < .25 && abs(eyeY) < .24) {
    light *= 1 - .58 * bell(eyeY / .101) * bell(dx / .21);
    light *= 1 - .94 * bell((y - brow) / .027) * bell((dx / .207) ** 2);
    if (lid > 0 && eyeY > -lid * .82 && eyeY < lid) {
      const iris = hypot(dx, eyeY);
      light = iris < .059 ? .047 + .28 * bell((iris - .044) / .007) : .83;
      if (hypot(dx + .018, eyeY - .016) < .015) light = 2;
    } else if (lid && abs(eyeY - lid - .012) < .014) light *= .1;
  }
  if (abs(x) < .265 && abs(lip) < .115) {
    const w = max(0, 1 - (x / .25) ** 2);
    light *= 1 - .48 * bell(lip / (.06 * w + .002));
    light *= 1 - .98 * bell(lip / .012);
    light += .27 * bell((lip + .05) / .018) * w;
  }
  light *= 1 - .96 * bell((abs(x) - .091) / .036) * bell((y + .483) / .023);
  return light * (1 - .23 * range(y, .44, .98));
}

function alloy(x, y, z, u, v, light) {
  const a = abs(u);
  const dx = abs(x) - .31;
  const dy = y + .026;
  const lens = hypot(dx, dy);
  const mask = max(abs(v + .015) - .223, a - .96, a * .27 + abs(v + .015) - .424);
  if (mask < 0) {
    // Pair of concentric light rings with a common optical axis.
    light = .023 + .14 * bell((mask + .016) / .006);
    light += 1.8 * bell((lens - .101) / .019) + .92 * bell((lens - .145) / .009);
    light += 1.58 * bell(lens / .045);
    if (dx > .205 && abs(dy) < .015 && dx < .335) light += .93;
    return light;
  }
  light = .20 + .92 * light;
  if (mask < .022) return 1.56;
  if (mask < .055) return .03;
  const joint = hypot((a - 1.56) * .83, v + .102);
  if (joint < .325) {
    return .10 + 1.52 * bell((joint - .28) / .019) + 1.13 * bell((joint - .207) / .014)
      + .9 * bell((joint - .066) / .016) + .31 * bell(joint / .034);
  }
  const seam = abs(a - (.56 + .26 * max(0, v - .27)));
  if (v > .2 && v < 1.12 && seam < .021) light *= .09;
  if (v > .42 && v < .455 && a < .31) light *= .05;
  if (v < -.24) {
    const groove = abs(a - (.92 + 1.48 * (v + .24)));
    if (groove < .023 && a > .26) light *= .04;
    if (abs(a - .26) < .021 && v < -.68) light *= .05;
    if (a < .22 && abs(v + .623 - a * .10) < .037) light = .04;
    if (a < .19 && abs(v + .623 - a * .10) < .014 && (a * 33) % 1 < .72) light = 1.85;
    if (a > .38 && a < .74 && v < -.55 && v > -.72 && ((v + a * .37) * 22 % 1) < -.66) light *= .05;
  }
  if (a > 1.17 && v > .25 && v < .34) light *= .03;
  return light;
}

// Finite differences give the surface normal, including small features
// around the eyelids, nose and lips. Project the light in object space.
function sample(u, v, machine) {
  const f = machine ? shell : radius;
  const r = f(u, v), cu = cos(u), cv = cos(v), su = sin(u), sv = sin(v);
  const du = (f(u + .012, v) - f(u - .012, v)) / (.024 * r * max(.04, cv));
  const dv = (f(u, v + .01) - f(u, v - .01)) / (.02 * r);
  const k = 1 / Math.sqrt(1 + du * du + dv * dv);
  const nx = k * (su * (cv + dv * sv) - du * cu);
  const ny = k * (sv - dv * cv);
  const nz = k * (cu * (cv + dv * sv) + du * su);
  const x = r * su * cv, y = r * sv, z = r * cu * cv;
  const lit = max(0, .56 * nx + .53 * ny + .66 * nz);
  const light = .095 + 1.24 * lit ** 1.63 + .14 * max(0, ny);
  const intensity = machine ? alloy(x, y, z, u, v, light) : skin(x, y, z, light);
  return { x, y, z, nx, ny, nz, intensity };
}

export function pair(u, v) {
  return [sample(u, v, false), sample(u, v, true)];
}
