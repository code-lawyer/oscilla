// A monochrome point display. Geometry and glyphs are local, independent of
// the letter, the clipboard and any Agent session.
(() => {
  const canvas = document.querySelector('.display canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const button = document.getElementById('motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const turn = Math.PI * 2;
  const points = [];
  let seed = 8201;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  // Sample a sphere in rows, then lift its sides to form two rounded lobes.
  // Lift the front less than the rim so the cleft has depth as the heart turns.
  function surface(u, v, digit, scatter) {
    v += .09 * Math.sin(u * 2 + v * 2) * Math.cos(v);
    const x = Math.sin(u) * Math.cos(v);
    const y = Math.sin(v);
    const z = Math.cos(u) * Math.cos(v);
    const lift = (x * x + .065 * z * z) ** .31;
    const spread = scatter ? random() ** 2 : 0;
    points.push({
      x: x * (1 + .095 * y) + spread * (random() - .5) * 1.28,
      y: .76 * y + .73 * lift - .16 + spread * (random() - .5),
      z: .55 * z * (1 + .14 * y),
      phase: random() * turn,
      spread,
      size: digit ? 5 + random() * 4 : .65 + random() ** 2 * 1.55,
      light: (.45 + random() * .55) * (1 - .49 * spread),
      glyph: digit ? Math.floor(random() * 2) : -1,
    });
  }

  for (const rows of [94, 51]) {
    for (let row = 0; row < rows; row++) {
      const v = Math.PI * ((row + .5) / rows - .5);
      const n = Math.round(rows * 2.12 * Math.cos(v));
      for (let j = 0; j < n; j++) {
        surface(turn * (j + row * .33) / n, v, rows === 51, false);
      }
    }
  }
  for (let i = 0; i < 4400; i++) {
    surface(turn * random(), Math.asin(2 * random() - 1), random() < .12, true);
  }

  // Precompute tiny bitmap fonts at physical pixel sizes. Accumulate all
  // points into one white image's alpha channel, then post a single frame.
  let buffer, stamps;
  function makeStamps(bits) {
    const maxHeight = Math.ceil(10 * buffer.width / 580);
    return Array.from({ length: maxHeight + 1 }, (_, height) => {
      const width = Math.round(height * .6);
      const pixels = [];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const cell = Math.floor((x + .5) * 3 / width) + 3 * Math.floor((y + .5) * 5 / height);
          if (bits[cell] === '1') pixels.push(4 * (x + y * buffer.width));
        }
      }
      return pixels;
    });
  }

  function dot(x, y, size, opacity) {
    const endX = x + size, endY = y + size;
    for (let j = Math.floor(y); j < endY; j++) {
      const height = Math.min(j + 1, endY) - Math.max(j, y);
      for (let i = Math.floor(x); i < endX; i++) {
        const width = Math.min(i + 1, endX) - Math.max(i, x);
        const offset = 4 * (i + j * buffer.width) + 3;
        buffer.data[offset] += (255 - buffer.data[offset]) * width * height * opacity;
      }
    }
  }

  function paint(time) {
    const yaw = -.30 + .27 * Math.sin(time * .43);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const beat = (time * .56) % 1;
    const scale = 211 + 5 * Math.exp(-((beat - .15) ** 2) * 240)
      + 2.6 * Math.exp(-((beat - .34) ** 2) * 330);
    const scan = 1.25 - (time * .38) % 2.5;
    const ratio = buffer.width / 580;
    for (let i = 3; i < buffer.data.length; i += 4) buffer.data[i] = 0;
    for (const p of points) {
      const x = p.x * c + p.z * s;
      const z = p.z * c - p.x * s;
      const y = p.y + .075 * z;
      const depth = 1 + z * .13;
      const drift = Math.sin(p.phase + time * .87);
      const px = 290 + (x - .115 * y) * scale * depth + drift * 14 * p.spread;
      const py = 254 - (y + .115 * x) * scale * depth + Math.cos(time * .56 + p.phase) * 16 * p.spread;
      const rim = Math.max(0, 1 - Math.abs(z) * 4);
      const light = .53 + .34 * y - .25 * x + .52 * rim;
      const band = Math.max(0, 1 - Math.abs(y - scan) * 12);
      const opacity = (z > 0 ? 1 : .27) * (light + band * .4) * p.light * (.93 + .15 * drift);
      if (opacity < .055) continue;
      const size = p.size * depth * ratio;
      const left = px * ratio, top = py * ratio;
      if (left < 0 || top < 0 || left + size >= buffer.width || top + size >= buffer.height) continue;
      const alpha = Math.min(1, opacity);
      if (p.glyph < 0) dot(left, top, size, alpha);
      else {
        const base = 4 * (Math.floor(left) + Math.floor(top) * buffer.width) + 3;
        const stamp = stamps[p.glyph][Math.round(size)];
        for (const pixel of stamp) {
          const offset = base + pixel;
          buffer.data[offset] += (255 - buffer.data[offset]) * alpha;
        }
      }
    }
    ctx.putImageData(buffer, 0, 0);
  }

  let running = !reduced.matches;
  let visible = false;
  let elapsed = 0;
  let last = 0;
  let frame;
  function tick(now) {
    if (now - last >= 1000 / 25) {
      elapsed += Math.min(now - last, 80) / 1000;
      last = now;
      paint(elapsed);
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
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.min(1280, Math.max(1, Math.round(canvas.clientWidth * dpr)));
    if (buffer?.width === width) return;
    canvas.width = width;
    canvas.height = Math.round(width * 500 / 580);
    buffer = ctx.createImageData(canvas.width, canvas.height);
    buffer.data.fill(255);
    stamps = ['111101101101111', '010110010010111'].map(makeStamps);
    paint(elapsed);
  }

  resize();
  document.querySelector('.still').hidden = true;
  button.hidden = false;
  button.addEventListener('click', () => { running = !running; sync(); });
  reduced.addEventListener('change', () => { running = !reduced.matches; sync(); });
  document.addEventListener('visibilitychange', sync);
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(canvas);
  sync();
})();
