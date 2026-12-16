import { crc32, deflateSync } from 'node:zlib';
import { createCloud, paint, sharedPose } from '../public/particles.js';

function u32(n) {
  const word = Buffer.alloc(4);
  word.writeUInt32BE(n);
  return word;
}

function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
}

// Build the no-script frame from the same geometry and pose as the canvas.
// Four-bit grayscale keeps the poster small without a client-side codec.
export function poster() {
  const width = 580, height = 500;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  paint(createCloud(), { width, height, data }, sharedPose);
  const stride = width / 2 + 1;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4 + 3;
      rows[y * stride + 1 + x / 2] = (data[i] & 240) | (data[i + 4] >> 4);
    }
  }
  const header = Buffer.concat([u32(width), u32(height), Buffer.from([4, 0, 0, 0, 0])]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('tRNS', Buffer.alloc(2)),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
