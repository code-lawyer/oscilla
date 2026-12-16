// A seated automaton in the same 544-unit stage as the sculpture.
// Sweep shaped shells along the bones and keep the visible samples of each
// articulated assembly. +Z faces the viewer and +Y points down the page.
const { sin, cos, hypot, abs, min, max, PI } = Math;
const tau = PI * 2;
const mix = (a, b, t) => a + (b - a) * t;
const lerp = (a, b, t) => a.map((x, i) => mix(x, b[i], t));

export const elbow = [150, 235, 115];
export const wrist = [113, 147, 116];
export const neck = [157, 86, 69];
export const HEAD = 1, EYES = 2, ARM = 3, PALM = 4, DIGIT = 5;

function light(x, y, z, finish = 1) {
  const key = max(0, -.57 * x - .72 * y + .38 * z);
  const edge = max(0, .86 * x - .36 * y - .35 * z);
  const shine = max(0, -.42 * x - .44 * y + .79 * z);
  return (.07 + .73 * key + .53 * edge + .74 * shine ** 16 + .52 * (1 - abs(z)) ** 4) * finish;
}

export function android() {
  const samples = [];
  const grid = new Array(400 * 400);
  let group = 0;
  function next(part) {
    for (const p of grid) if (p) samples.push(p);
    grid.fill(null);
    group = part;
  }
  function point(x, y, z, l, part = group) {
    const i = Math.floor((x + 40) / 1.5) + 400 * Math.floor((y + 32) / 1.5);
    if (!grid[i] || z > grid[i].z) grid[i] = { x, y, z, l, part };
  }

  // Rings are [distance along the bone, radius, optional finish].
  function shell(a, b, rings, finish = 1, width = 1, seam = false) {
    const [dx, dy, dz] = b.map((v, i) => v - a[i]);
    const d = hypot(dx, dy, dz), h = hypot(dx, dy);
    const ux = -dy / h, uy = dx / h;
    const vx = -dx * dz / (h * d), vy = -dy * dz / (h * d), vz = h / d;
    for (let i = 1; i < rings.length; i++) {
      const [start, r0] = rings[i - 1], [end, r1, coat = finish] = rings[i];
      const dh = (end - start) * d, dr = r1 - r0;
      const len = hypot(dh, dr);
      const across = dh / len, along = -dr / len / d;
      const count = Math.ceil(len / 1.02);
      for (let j = 0; j <= count; j++) {
        const t = mix(start, end, j / count), r = mix(r0, r1, j / count);
        const steps = Math.ceil(5.5 * r) + 9;
        for (let k = 0; k < steps; k++) {
          const angle = k / steps * tau, c = cos(angle), s = sin(angle);
          const x = c * ux + s * vx, y = c * uy + s * vy, z = s * vz;
          const nz = z * across + dz * along;
          if (nz < -.05) continue;
          const nx = x * across + dx * along, ny = y * across + dy * along;
          let tone = coat < 0 ? -coat : light(nx, ny, nz, coat);
          if (seam && t > .14 && t < .88) {
            const line = abs(c - .42 + .27 * t);
            if (line < .053 || (c < -.38 && c > -.56)) tone *= .08;
            if (line < .022 && t < .45) tone = 1.3;
          }
          point(a[0] + dx * t + r * x, a[1] + dy * t + r * y,
            a[2] + dz * t + r * z * width, tone);
        }
      }
    }
  }

  function rod(a, b, r, coat = .45) {
    shell(a, b, [[0, .5], [.04, r], [.96, r], [1, .5]], coat);
  }

  // Recessed bearings and concentric ceramic races.
  function joint([x, y, z], r, finish = 1, lean = 1) {
    for (let j = -r; j <= r; j += .8) {
      for (let i = -r; i <= r; i += .8) {
        const u = i / r, v = j / r, t = hypot(u, v);
        if (t > 1) continue;
        const h = Math.sqrt(1 - t * t);
        let l = light(u, v, h, finish);
        if (t < .72) l = .025;
        if (abs(t - .7) < .034 || abs(t - .42) < .052 || t < .105) l = 1.2;
        if (t > .5 && t < .6 && cos(12 * Math.atan2(v, u)) > .75) l = .7;
        point(x + i * lean, y + j, z + h * r, l);
      }
    }
  }

  // Uninsulated bundles use a bright, very thin core rather than solid tubes.
  function wire(a, b, c, d, strength = 1) {
    const count = Math.ceil(2 * hypot(...d.map((v, i) => v - a[i]))) + 16;
    for (let k = 0; k <= count; k++) {
      const t = k / count, s = 1 - t;
      const [x, y, z] = a.map((v, i) =>
        v * s ** 3 + 3 * s * t * (b[i] * s + c[i] * t) + d[i] * t ** 3);
      point(x, y, z, strength * (.72 + .28 * cos(11 * t)));
    }
  }

  const plate = [[0, 3], [.06, 16], [.21, 23], [.52, 22], [.76, 17],
    [.88, 14], [.90, 14, .12], [.93, 14, -1.2], [.95, 13], [1, 5]];
  const thigh = [[0, 3], [.1, 27], [.33, 39], [.65, 35], [.83, 29],
    [.84, 27, .12], [.87, 28, .12], [.94, 25], [1, 4]];

  function leg(hip, knee, ankle, toe, finish) {
    const z = knee[2];
    shell(hip, knee, thigh, finish, .94, true);
    rod(knee, ankle, 12, .4);
    const calf = lerp(knee, ankle, .19);
    shell(calf, ankle, [[0, 7], [.06, 23], [.18, 25], [.39, 21],
      [.72, 14], [.84, 12], [.857, 12, -1], [.96, 10], [1, 3]], finish, .84, true);
    rod([knee[0] - 15, knee[1] + 11, z + 6], [ankle[0] - 9, ankle[1] - 5, ankle[2] + 8], 4, finish);
    joint(knee, 24, finish, .86);
    joint(ankle, 13, finish);
    const heel = [ankle[0] + 6, toe[1] - 13, ankle[2]];
    shell(ankle, heel, [[0, 7], [.6, 14], [1, 11]], .45);
    shell(heel, toe, [[0, 6], [.17, 15], [.57, 13], [.76, 10, .35], [.87, 10], [1, 2]], finish, 1.35);
    rod([toe[0], toe[1] + 6, toe[2]], [heel[0] + 10, toe[1] + 5, heel[2]], 3);
  }
  leg([272, 289, -30], [113, 274, 2], [211, 451, -6], [163, 492, -9], .6);
  leg([309, 295, 87], [194, 312, 145], [253, 460, 81], [192, 509, 98], 1);
  shell([309, 322, 46], [306, 240, 45],
    [[0, 24], [.23, 50], [.47, 55], [.83, 40], [1, 24]], .65, 1.35);
  joint([313, 286, 108], 32, 1, .91);
  for (let i = 0; i < 6; i++) {
    wire([280 + i * 3, 305, 130], [257, 320, 155 + i],
      [246, 325 + i * 4, 162], [201 + 2 * i, 323 + i, 161], .55 + .17 * (i % 3));
  }

  // Far arm and relaxed fingers resting against the knee.
  const far = [118, 197, 8];
  shell([180, 108, -38], far, plate, .29);
  shell(far, [105, 284, 58], plate, .42);
  joint(far, 16, .7);
  shell([105, 275, 58], [106, 307, 68], [[0, 7], [.42, 16], [1, 13]], .82);
  for (let i = 0; i < 5; i++) {
    const x = 92 + 6.7 * i;
    const end = [x + 3, 320 + (i % 3) * 2, 70];
    rod([x, 302, 71], end, 3.1, .95);
    rod(end, [x + 10, end[1] + 12, 68], 2.6, .93);
  }

  // The spine bears the weight. Curved nested ribs open up towards the waist.
  const spine = [311, 266, 39], collar = [202, 91, 33];
  rod(spine, collar, 26, .33);
  for (let i = 0; i < 12; i++) {
    const a = lerp(spine, collar, i / 12), b = lerp(spine, collar, (i + .83) / 12);
    const r = 32 + 25 * sin(PI * i / 12);
    shell(a, b, [[0, r - 9], [.27, r, .57], [.43, r, -1], [1, r - 6, .28]], .5, 1.19);
  }
  shell([196, 94, 43], [300, 198, 50],
    [[0, 8], [.14, 45], [.40, 63], [.61, 64], [.82, 55], [.97, 27], [1, 7]], .92, 1.18, true);
  for (let i = 0; i < 9; i++) {
    wire([234, 128 + i * 4, 114], [271, 158 + i * 6, 157], [324, 146 + i * 7, 107],
      [325 + i * 3, 173 + i * 10, 61], i % 3 ? .56 : 1.48);
  }
  rod([321, 234, 73], [284, 143, 110], 7, .71);
  joint([321, 235, 80], 9);

  const shoulder = [210, 125, 121];
  shell(shoulder, elbow, [[0, 12], [.13, 27], [.45, 26], [.68, 20],
    [.76, 15], [.79, 15, -1.4], [.88, 14], [1, 9]], .95, .96, true);
  shell([198, 81, 105], [221, 161, 105],
    [[0, 6], [.15, 28], [.45, 39], [.78, 34], [1, 15]], .96, 1.39, true);
  joint([210, 120, 137], 27, .96, .92);
  joint(elbow, 19);
  for (let i = 0; i < 7; i++) {
    const x = 139 + 5 * i;
    wire([x, 69, 76], [x + 4, 86, 79], [x + 27, 119, 66], [x + 68, 116, 48], .62 + .2 * (i % 3));
  }
  rod(neck, [205, 110, 43], 16);
  for (let i = 0; i < 5; i++) {
    const t = i * .136;
    const a = lerp(neck, [202, 104, 49], t);
    const b = lerp(neck, [202, 104, 49], t + .095);
    shell(a, b, [[0, 10], [.28, 18, .56], [.44, 18, -1], [1, 15]], .54);
  }

  next(HEAD);
  // A tapered chin, dark optical band and a slotted ceramic skull. Tilt the
  // local frame so the chin meets the curled hand before the neck extends.
  for (let v = -1.566; v < 1.57; v += .016) {
    for (let u = -PI; u < PI; u += .018) {
      const dx = sin(u) * cos(v), dy = sin(v), dz = cos(u) * cos(v);
      const a = abs(u);
      const jaw = max(0, dy - .29);
      const X = dx * 39 * (1 - jaw * .64);
      const Y = dy * 50;
      const Z = dz * 45 + jaw * (15 + 9 * dz);
      const side = .6 * X - .8 * Z;
      const x = 125 + .857 * side + .515 * Y;
      const y = 65 - .515 * side + .857 * Y;
      const z = 76 + .8 * X + .6 * Z;
      const nx = .6 * dx - .8 * dz, nz = .8 * dx + .6 * dz;
      if (nz < -.06) continue;
      let tone = light(.857 * nx + .515 * dy, -.515 * nx + .857 * dy, nz, 1.1);
      tone += .44 * max(0, -.61 * nx + .69 * dy + .21 * nz) ** 2;
      let part = HEAD;
      const mask = max(abs(v - .087) - .175, a - 1.155, a * .25 + abs(v - .087) - .399);
      if (mask < 0) {
        tone = .026;
        if (abs(v - .084 + (a - .48) * .05) < .053 && abs(a - .48) < .24) {
          part = EYES;
          tone = 1.65;
        }
      } else if (mask < .032) tone = 1.42;
      else if (mask < .061) tone = .04;
      if (abs(a - .96 + min(v, 0) * .53) < .036 && v < -.12) tone = .036;
      if (abs(a - 1.84 + max(0, -v) * .53) < .052 && v < 0) tone = .065;
      if (v > .26 && abs(a - 1.17 + 1.48 * (v - .26)) < .06) tone = .044;
      if (v > .44 && a > 1.12) tone *= .2;
      if (abs(v - .703) < .033 && a < .29) tone *= .09;
      point(x, y, z, tone, part);
    }
  }
  joint([145, 58, 107], 14, 1, .88);
  rod([150, 69, 109], [146, 91, 107], 3.1);
  joint([146, 91, 110], 4);
  next(ARM);
  shell(elbow, wrist, [[0, 6], [.17, 18], [.33, 20], [.51, 17], [.74, 12],
    [.77, 12, -1], [.8, 11, .2], [.95, 10], [1, 7]], .89, .94, true);
  rod([134, 225, 120], [103, 162, 121], 3, 1);
  joint([150, 235, 124], 16);
  joint([113, 147, 123], 9);

  next(PALM);
  shell(wrist, [129, 121, 113], [[0, 7], [.28, 12], [.77, 13], [1, 7]], 1, 1.21);
  rod([110, 138, 121], [115, 120, 130], 4, 1);
  rod([115, 120, 130], [129, 113, 131], 3.6, 1);
  for (let i = 0; i < 4; i++) {
    const finger = [121 + 5 * i, 118 + 1.9 * i, 99 + 8 * i];
    const mid = [finger[0] + 15, finger[1] - 4, finger[2]];
    rod([114 + 5 * i, 133, 112 + 3 * i], finger, 3.7, .85);
    joint(finger, 3.8);
    next(DIGIT + i);
    rod(finger, mid, 3.45, .96);
    joint(mid, 3);
    rod(mid, [mid[0] + 10, mid[1] + 5, mid[2] - 1], 3.1, 1);
    next(PALM);
  }
  next(0);
  return samples;
}
