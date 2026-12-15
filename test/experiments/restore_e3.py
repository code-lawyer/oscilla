"""Verify the retained E3 input tree without reading identities, running models or modifying source."""
import argparse
from hashlib import sha256
import io
import json
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

MANIFEST = "45a7b3569a5376cbf6344fe32b5cd8eb213dc999a4a257c3eebf80acd7e3aec6"
BASE = "b463a8521d64f60c54c582a66a705398534eafb28f44dca881a1513864b0302c"
M1 = "173188775e047f80299e260f4367b0cc920cfc51977e2ca24034720c94eb95eb"
DESIGN = "docs/validation/2026-12-14-e3-design.md"
OVERRIDES = ("src/bridge/visitor.ts", "test/experiments/revisit_observer.py", "test/experiments/revisit_run.py")


def verified_tree(manifest, files):
    for name in files:
        path = PurePosixPath(name)
        if not path.parts or path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name:
            raise ValueError("unexpected archive path")
    for name, digest in manifest.items():
        if name not in files or sha256(files[name].replace(b"\r\n", b"\n")).hexdigest() != digest:
            raise ValueError(f"missing or changed frozen file: {name}")
    return files


def archive(path, digest):
    content = path.read_bytes()
    if sha256(content).hexdigest() != digest:
        raise ValueError(f"unexpected source archive: {path.name}")
    return ZipFile(io.BytesIO(content))


def restore(validation):
    snapshot = validation / "e3-20261214/snapshot"
    sources = validation / "trust-20261214/sources"
    record = json.loads((snapshot / "frozen.json").read_text(encoding="utf-8-sig"))
    manifest = record["files"]
    if (record["seed"] != 177139031568716 or record["hash"] != MANIFEST or len(manifest) != 28 or
            sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest() != MANIFEST):
        raise ValueError("E3 frozen manifest mismatch")
    with archive(sources / "base.zip", BASE) as base, archive(sources / "m1-local.zip", M1) as m1:
        files = {name: base.read(name) for name in base.namelist()}
        files[DESIGN] = m1.read(DESIGN)
    for name in OVERRIDES:
        files[name] = (snapshot / Path(name).name).read_bytes()
    return verified_tree(manifest, files)


def write_bundle(path, files):
    with ZipFile(path, "x") as bundle:
        for name, content in sorted(files.items()):
            bundle.writestr(ZipInfo(name), content, compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("validation", type=Path, help="local data/validation directory holding the historical archives")
    parser.add_argument("--out", type=Path, help="optional new ZIP for isolated reproduction")
    args = parser.parse_args()
    result = restore(args.validation)
    print("28/28 E3 hashes matched. 24 base files, 3 overrides, 1 design document.")
    if args.out:
        write_bundle(args.out, result)
        print(f"{len(result)} files including unfrozen supporting material. Historical build only.")
