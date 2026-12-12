"""Stage a signed release, build its independent mirror, and advance its R2 pointer by CAS."""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ARCHIVE = re.compile(r"plugins/packages/[a-z0-9-]+-[a-f0-9]{16}\.tgz")
METADATA = re.compile(r"[1-9][0-9]*\.(?:root|snapshot|targets)\.json")
TIMESTAMP = "metadata/timestamp.json"
BUCKET = "atd-plugin-catalog"
ORIGIN = "https://plugins.atd.best/"
MIRROR = "https://atd-plugin-catalog.vercel.app/"


def sha(data, algorithm="sha256"):
    return hashlib.new(algorithm, data).hexdigest()


def unpack(asset, receipt, destination):
    if asset.stat().st_size != receipt["bytes"] or sha(asset.read_bytes()) != receipt["sha256"]:
        raise ValueError("Migration input differs from the reviewed receipt")
    destination.mkdir(parents=True)
    names = set()
    with tarfile.open(asset, "r:gz") as archive:
        for entry in archive:
            name = entry.name.removeprefix("./")
            if entry.isdir():
                continue
            if (not entry.isfile() or name in names or entry.size > 50 * 1024 * 1024 or
                    (name != "catalog.json" and ARCHIVE.fullmatch(name) is None)):
                raise ValueError("Unsafe or duplicate migration archive member")
            output = destination / name
            output.parent.mkdir(parents=True, exist_ok=True)
            with output.open("xb") as stream:
                shutil.copyfileobj(archive.extractfile(entry), stream)
            names.add(name)
    catalog = json.loads((destination / "catalog.json").read_bytes())
    entries = catalog["plugins"]
    if (catalog["version"] != 1 or len(entries) != receipt["count"] or
            len({item["id"] for item in entries}) != len(entries)):
        raise ValueError("Invalid migrated catalog")
    expected = {item["tarball"].removeprefix("/") for item in entries}
    if names != expected | {"catalog.json"} or len(expected) != len(entries):
        raise ValueError("The input does not contain one archive per catalog entry")
    for item in entries:
        data = (destination / item["tarball"].removeprefix("/")).read_bytes()
        digest = base64.b64encode(hashlib.sha512(data).digest()).decode()
        if (item["integrity"] != f"sha512-{digest}" or item["bytes"] != len(data) or
                item["tarball"] != f"/plugins/packages/{item['id']}-{sha(data)[:16]}.tgz"):
            raise ValueError(f"Archive integrity failed for {item['id']}")


def aws(action, *args, allow_missing=False, allow_exists=False):
    endpoint = f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com"
    result = subprocess.run(
        ["aws", "s3api", action, "--endpoint-url", endpoint, "--bucket", BUCKET, *args],
        capture_output=True, text=True,
    )
    if result.returncode:
        if allow_missing and re.search(r"\((?:NoSuchKey|404|NotFound)\)", result.stderr):
            return None
        if allow_exists and re.search(r"\((?:PreconditionFailed|412)\)", result.stderr):
            return None
        raise RuntimeError(f"R2 {action} failed ({result.returncode})")
    return json.loads(result.stdout or "{}")


def fetch_previous(state):
    previous = state / "previous"
    previous.mkdir(parents=True)
    stamp = previous / "timestamp.json"
    response = aws("get-object", "--key", TIMESTAMP, str(stamp), allow_missing=True)
    (state / "etag").write_text(response["ETag"] if response else "")
    if response is None:
        return
    snapshot = str(json.loads(stamp.read_bytes())["signed"]["meta"]["snapshot.json"]["version"]) + ".snapshot.json"
    if METADATA.fullmatch(snapshot) is None:
        raise ValueError("Invalid remote snapshot version")
    aws("get-object", "--key", f"metadata/{snapshot}", str(previous / snapshot))
    targets = str(json.loads((previous / snapshot).read_bytes())["signed"]["meta"]["targets.json"]["version"]) + ".targets.json"
    if METADATA.fullmatch(targets) is None:
        raise ValueError("Invalid remote targets version")
    aws("get-object", "--key", f"metadata/{targets}", str(previous / targets))


def put(key, file, condition, cache):
    digest = sha(file.read_bytes(), "sha512")
    if key != TIMESTAMP:
        existing = aws("head-object", "--key", key, allow_missing=True)
        if existing:
            if existing["Metadata"].get("sha512") != digest:
                raise ValueError(f"Cannot overwrite immutable object {key}")
            return
    result = aws(
        "put-object", "--key", key, "--body", str(file), *condition,
        "--metadata", f"sha512={digest}", "--cache-control", cache,
        "--content-type", "application/gzip" if key.endswith(".tgz") else "application/json",
        allow_exists=key != TIMESTAMP,
    )
    if result is None:
        existing = aws("head-object", "--key", key)["Metadata"].get("sha512")
        if existing != digest:
            raise ValueError(f"Cannot overwrite immutable object {key}")


def read_public(base, name):
    request = urllib.request.Request(base + name, headers={"User-Agent": "Atd-Plugin-Catalog-Publisher/1.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read(50 * 1024 * 1024 + 1)


def check_origin(root):
    expected = root.read_bytes()
    name = f"{json.loads(expected)['signed']['version']}.root.json"
    if METADATA.fullmatch(name) is None:
        raise ValueError("Invalid trust root version")
    key = f"metadata/{name}"
    try:
        actual = read_public(ORIGIN, key)
    except urllib.error.HTTPError as error:
        # The first release of a trust root will stage its public copy later.
        if error.code == 404:
            return
        raise ValueError(f"The publisher cannot read {ORIGIN}{key} (HTTP {error.code})") from error
    if actual != expected:
        raise ValueError(f"The public trust root at {ORIGIN}{key} differs from the reviewed file")


def make_mirror(release, state, mirror):
    mirror.mkdir(parents=True)
    previous = state / "previous"
    stamped = json.loads((release / TIMESTAMP).read_bytes())["signed"]
    snapshot = f"{stamped['meta']['snapshot.json']['version']}.snapshot.json"
    current_snapshot = release / "metadata" / snapshot
    if not current_snapshot.exists():
        current_snapshot = previous / snapshot
    targets = f"{json.loads(current_snapshot.read_bytes())['signed']['meta']['targets.json']['version']}.targets.json"
    current_targets = release / "metadata" / targets
    if not current_targets.exists():
        current_targets = previous / targets

    for key, info in json.loads(current_targets.read_bytes())["signed"]["targets"].items():
        if key != "catalog.json" and ARCHIVE.fullmatch(key) is None:
            raise ValueError("Unexpected target name")
        digest = info["hashes"]["sha512"]
        if not re.fullmatch(r"[a-f0-9]{128}", digest):
            raise ValueError("Unexpected target digest")
        path = Path(key)
        name = f"targets/{path.with_name(f'{digest}.{path.name}').as_posix()}"
        file = release / name
        data = file.read_bytes() if file.exists() else read_public(ORIGIN, name)
        if sha(data, "sha512") != digest or len(data) != info["length"]:
            raise ValueError(f"Mirror target integrity failure for {key}")
        output = mirror / name
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(data)
    shutil.copytree(release / "metadata", mirror / "metadata")
    for file in (current_snapshot, current_targets):
        shutil.copyfile(file, mirror / "metadata" / file.name)
    (mirror / ".nojekyll").touch()


def stage(release, state, mirror):
    make_mirror(release, state, mirror)
    def upload(file):
        key = file.relative_to(release).as_posix()
        if file.is_file() and key != TIMESTAMP:
            put(key, file, ("--if-none-match", "*"), "public, max-age=31536000, immutable")
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(upload, release.rglob("*")))


def promote(release, state, mirror):
    timestamp = release / TIMESTAMP
    for attempt in range(12):
        try:
            data = read_public(MIRROR, f"{TIMESTAMP}?verify={sha(timestamp.read_bytes())}")
            if data == timestamp.read_bytes():
                break
        except OSError:
            pass
        if attempt == 11:
            raise ValueError("The mirror did not serve the signed timestamp")
        time.sleep(10)
    new_targets = (release / "targets").is_dir()
    def verify(file):
        key = file.relative_to(mirror).as_posix()
        if not file.is_file() or file.name == ".nojekyll" or key == TIMESTAMP:
            return
        if not new_targets and key.startswith("targets/"):
            return
        expected = file.read_bytes()
        for base in (ORIGIN, MIRROR):
            if read_public(base, key) != expected:
                raise ValueError(f"A public distribution copy differs for {key}")
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(verify, mirror.rglob("*")))
    etag = (state / "etag").read_text()
    condition = ("--if-match", etag) if etag else ("--if-none-match", "*")
    put(TIMESTAMP, timestamp, condition, "no-store")
    if read_public(ORIGIN, f"{TIMESTAMP}?verify={sha(timestamp.read_bytes())}") != timestamp.read_bytes():
        raise ValueError("R2 did not serve the committed timestamp")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("task", choices=("check-origin", "unpack", "fetch-previous", "stage", "promote"))
    parser.add_argument("--root", type=Path)
    parser.add_argument("--release", type=Path)
    parser.add_argument("--state", type=Path)
    parser.add_argument("--mirror", type=Path)
    parser.add_argument("--asset", type=Path)
    parser.add_argument("--receipt", type=Path)
    args = parser.parse_args()
    if args.task == "check-origin":
        check_origin(args.root)
    elif args.task == "unpack":
        unpack(args.asset, json.loads(args.receipt.read_bytes()), args.release / "targets")
    elif args.task == "fetch-previous":
        fetch_previous(args.state)
    elif args.task == "stage":
        stage(args.release, args.state, args.mirror)
    else:
        promote(args.release, args.state, args.mirror)


if __name__ == "__main__":
    main()
