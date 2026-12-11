# /// script
# requires-python = ">=3.12"
# dependencies = ["tuf==7.0.1", "securesystemslib==1.6.0", "cryptography==51.0.1"]
# ///
"""Sign a static catalog repository using python-tuf's metadata implementation."""

import argparse
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.hazmat.primitives.serialization import load_pem_private_key
from securesystemslib.signer import CryptoSigner
from tuf.api.metadata import Metadata, MetaFile, Root, Snapshot, TargetFile, Targets, Timestamp


def write_new(path: Path, data: bytes) -> None:
    with path.open("xb") as file:
        file.write(data)


def init_pilot(keys: Path, now: datetime) -> None:
    keys.mkdir(mode=0o700)
    root = Root(expires=now + timedelta(days=365), consistent_snapshot=True)
    for role in ("root", "targets", "snapshot", "timestamp"):
        signer = CryptoSigner.generate_ed25519()
        root.add_key(signer.public_key, role)
        if role == "root":
            root_signer = signer
        else:
            key = keys / f"{role}.pem"
            with os.fdopen(os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
                file.write(signer.private_bytes)
    document = Metadata(root)
    document.sign(root_signer)
    write_new(keys / "root.json", document.to_bytes())


def sign_repository(repo: Path, keys: Path, version: int, now: datetime, previous: Path | None) -> None:
    root = Metadata.from_file(str(keys / "root.json"))
    if not isinstance(root.signed, Root) or root.signed.is_expired(now):
        raise ValueError("The signing root is invalid or expired")
    if previous is None:
        if version != 1:
            raise ValueError("The first snapshot must use version 1")
    else:
        prior = Metadata.from_file(str(previous / "metadata" / "timestamp.json"))
        root.verify_delegate("timestamp", prior)
        if version != prior.signed.version + 1:
            raise ValueError("The snapshot must follow the previous published version")

    def signed(value):
        role = value.type
        key_id, = root.signed.roles[role].keyids
        key = root.signed.keys[key_id]
        private = load_pem_private_key((keys / f"{role}.pem").read_bytes(), password=None)
        document = Metadata(value)
        document.sign(CryptoSigner(private, key))
        root.verify_delegate(role, document)
        return document.to_bytes()

    target_dir = repo / "targets"
    if not (target_dir / "catalog.json").is_file():
        raise ValueError("The catalog index is missing")
    files = {}
    for file in sorted(target_dir.rglob("*")):
        if file.is_symlink():
            raise ValueError(f"Invalid catalog symlink: {file}")
        if file.is_file():
            name = file.relative_to(target_dir).as_posix()
            with file.open("rb") as stream:
                target = TargetFile.from_data(name, stream, ["sha512"])
            files[name] = target
    for name, target in files.items():
        file = target_dir / name
        file.rename(file.with_name(f"{target.hashes['sha512']}.{file.name}"))

    hashes = ["sha256"]
    targets = signed(Targets(version, expires=now + timedelta(days=30), targets=files))
    snapshot = signed(Snapshot(version, expires=now + timedelta(days=7), meta={
        "targets.json": MetaFile.from_data(version, targets, hashes),
    }))
    timestamp = signed(Timestamp(version, expires=now + timedelta(days=1),
                                 snapshot_meta=MetaFile.from_data(version, snapshot, hashes)))
    metadata_dir = repo / "metadata"
    metadata_dir.mkdir()
    write_new(metadata_dir / f"{root.signed.version}.root.json", root.to_bytes())
    write_new(metadata_dir / f"{version}.targets.json", targets)
    write_new(metadata_dir / f"{version}.snapshot.json", snapshot)
    write_new(metadata_dir / "timestamp.json", timestamp)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("init-pilot", "sign"))
    parser.add_argument("keys", type=Path)
    parser.add_argument("--repo", type=Path)
    parser.add_argument("--version", type=int)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    now = datetime.now(UTC).replace(microsecond=0)
    if args.action == "init-pilot":
        init_pilot(args.keys, now)
    elif args.repo is None or args.version is None:
        parser.error("sign requires --repo and --version")
    else:
        sign_repository(args.repo, args.keys, args.version, now, args.previous)


if __name__ == "__main__":
    main()
