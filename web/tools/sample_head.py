"""Resample the CC0 MakeHuman hm08 head. Requires NumPy only when changing the asset."""
import argparse
import hashlib
from pathlib import Path

import numpy as np

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("source", type=Path, help="Path to the unmodified base.obj")
parser.add_argument("output", type=Path, help="Output JS module")
args = parser.parse_args()
source = args.source.read_bytes().replace(b"\r\n", b"\n")
sha = hashlib.sha1(b"blob %d\0" % len(source) + source).hexdigest()
if sha != "d26635e9326e3cca30778fd7b9c00062b03cce09":
    raise ValueError("Expected MakeHuman hm08 base.obj revision d26635e9")
vertices, quads = [], []
group = ""
for line in source.decode().splitlines():
    if line.startswith("v "):
        vertices.append([float(x) for x in line.split()[1:]])
    elif line.startswith("g "):
        group = line[2:]
    elif line.startswith("f ") and group in ("body", "helper-l-eye", "helper-r-eye"):
        quads.append([int(x.split("/")[0]) - 1 for x in line.split()[1:]])

# Cut away the rest of the mesh before subdividing the quad surface.
v, f = np.array(vertices), np.array(quads)
f = f[v[f, 1].min(axis=1) > 5.8]
indices, f = np.unique(f, return_inverse=True)
v = v[indices] - [0, 7.31, .52]
f = f.reshape(-1, 4)
for _ in range(2):
    # Catmull-Clark face and edge points.
    edge = np.stack([f, np.roll(f, -1, axis=1)], axis=2).reshape(-1, 2)
    e, ids, n = np.unique(np.sort(edge, axis=1), axis=0, return_inverse=True, return_counts=True)
    ids = ids.reshape(-1)
    centers = v[f].mean(1)
    mid = v[e].mean(1)
    new_edges = mid * 2
    np.add.at(new_edges, ids, np.repeat(centers, 4, axis=0))
    new_edges /= (2 + n[:, None])
    count = np.bincount(f.ravel(), minlength=len(v))[:, None].clip(1)
    adjust = np.zeros_like(v)
    np.add.at(adjust, f.ravel(), np.repeat(centers, 4, axis=0) + 2 * mid[ids])
    corners = v + (adjust / count - 3 * v) / count
    side = ids.reshape(-1, 4) + len(v)
    face = np.repeat(np.arange(len(f)) + len(v) + len(e), 4)
    f = np.stack([f.ravel(), side.ravel(), face, np.roll(side, 1, axis=1).ravel()], 1)
    v = np.vstack([corners, new_edges, centers])

# Cast a grid of unit rays from the center. A one-sided atlas mirrors at
# the nose. Keep the outermost intersection, including the eye surface.
W, H = 96, 164
tri = v[np.vstack([f[:, [0, 1, 2]], f[:, [2, 3, 0]]])]
tri = tri[(tri[:, :, 0].max(1) >= 0) & (tri[:, :, 1].max(1) > -1.31)]
ab = tri[:, 1] - tri[:, 0]
ac = tri[:, 2] - tri[:, 0]
normal = np.cross(ab, ac)
k = np.einsum("ij,ij->i", normal, tri[:, 0])
lon = np.linspace(0, 2.1, W)
lat = np.linspace(-1.09, np.pi / 2 - .001, H)
depth = np.zeros((H, W))
bounds = np.arctan2(tri[:, :, 1], np.linalg.norm(tri[:, :, (0, 2)], axis=2))
for row, a in enumerate(lat):
    choices = (bounds.min(1) <= a + .01) & (bounds.max(1) >= a - .01)
    rays = np.stack([np.cos(a) * np.sin(lon), np.full(W, np.sin(a)), np.cos(a) * np.cos(lon)], 1)
    den = normal[choices] @ rays.T
    den[abs(den) < 1e-14] = 1e-14
    u = (np.cross(-tri[choices, 0], ac[choices]) @ rays.T) / den
    w = (np.cross(ab[choices], -tri[choices, 0]) @ rays.T) / den
    z = k[choices, None] / den
    inside = (u >= -1e-7) & (w >= -1e-7) & (u + w <= 1.0000001)
    depth[row] = np.where(inside, z, 0).max(0, initial=0)

# The pole above the final ring is a single shared vertex.
if not np.all(depth[:-1] > 0):
    raise ValueError("Part of the face grid is missing")
depth[-1] = 1.166
r = np.rint(depth * 2000).astype(int)
r[:, 1:] = np.diff(r, axis=1)
lines = ["  [" + ",".join(str(i) for i in row) + "]," for row in r]
out = """// Polar radii sampled from the head of MakeHuman hm08 (CC0, 2020).
// Source and sampling coordinates are documented in web/README.md.
// Rows ascend from the chin to the crown. Each starts at the midline
// and stores differences in steps of 1/2000 of a model unit.
export const profile = [
""" + '\n'.join(lines) + """
].map(row => {
  let radius = 0;
  return row.map(delta => (radius += delta) / 2000);
});
"""
args.output.write_text(out, encoding="utf8", newline="\n")
