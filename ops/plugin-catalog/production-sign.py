# /// script
# requires-python = ">=3.12"
# dependencies = ["tuf==7.0.1", "securesystemslib==1.6.0", "cryptography==51.0.1"]
# ///
"""Sign reviewed catalog snapshots and renew their timestamp independently."""

import argparse
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.hazmat.primitives.serialization import (
    BestAvailableEncryption, Encoding, PrivateFormat, load_pem_private_key,
)
from securesystemslib.signer import CryptoSigner
from tuf.api.metadata import Metadata, MetaFile, Root, Snapshot, TargetFile, Targets, Timestamp

ROLES = ("root", "targets", "snapshot", "timestamp")
HASHES = ["sha256"]


def secret_file(path, data):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
        file.write(data)


def initialize(keys, now):
    password = os.environ.get("ATD_CATALOG_KEY_PASSPHRASE", "").encode()
    if len(password) < 24:
        raise ValueError("Supply a locally custodied passphrase of at least 24 bytes")
    keys.mkdir(mode=0o700)
    root = Root(expires=now + timedelta(days=730), consistent_snapshot=True)
    signers = {role: CryptoSigner.generate_ed25519() for role in ROLES}
    for role, signer in signers.items():
        root.add_key(signer.public_key, role)
        key = load_pem_private_key(signer.private_bytes, None)
        secret_file(keys / f"{role}.pem", key.private_bytes(
            Encoding.PEM, PrivateFormat.PKCS8, BestAvailableEncryption(password),
        ))
    document = Metadata(root)
    document.sign(signers["root"])
    document.verify_delegate("root", document)
    (keys / "root.json").write_bytes(document.to_bytes())


def role_key(keys, role, public_key=None):
    password = os.environ.get("ATD_CATALOG_KEY_PASSPHRASE")
    private = load_pem_private_key((keys / f"{role}.pem").read_bytes(), password.encode() if password else None)
    return CryptoSigner(private, public_key)


def read_role(root, path, role, expected_type, reference=None):
    data = path.read_bytes()
    if reference:
        reference.verify_length_and_hashes(data)
    document = Metadata.from_bytes(data)
    root.verify_delegate(role, document)
    if not isinstance(document.signed, expected_type):
        raise ValueError(f"Wrong type for {role} metadata")
    if reference and document.signed.version != reference.version:
        raise ValueError(f"Wrong version for {role} metadata")
    return document


def previous_metadata(root, previous):
    timestamp = read_role(root, previous / "timestamp.json", "timestamp", Timestamp)
    snapshot_ref = timestamp.signed.snapshot_meta
    snapshot = read_role(root, previous / f"{snapshot_ref.version}.snapshot.json", "snapshot", Snapshot, snapshot_ref)
    targets_ref = snapshot.signed.meta["targets.json"]
    targets = read_role(root, previous / f"{targets_ref.version}.targets.json", "targets", Targets, targets_ref)
    return timestamp.signed, snapshot.signed, targets.signed


def sign_catalog(keys, out, previous, now, renew, expected_previous_count):
    root = Metadata.from_file(str(keys / "root.json"))
    root.verify_delegate("root", root)
    if not isinstance(root.signed, Root) or root.signed.expires <= now + timedelta(days=7):
        raise ValueError("Rotate the offline root before publishing")

    def signed(value):
        role = value.type
        key_id, = root.signed.roles[role].keyids
        document = Metadata(value)
        document.sign(role_key(keys, role, root.signed.keys[key_id]))
        root.verify_delegate(role, document)
        return document.to_bytes()

    metadata = out / "metadata"
    metadata.mkdir(parents=True, exist_ok=True)
    prior = previous_metadata(root, previous) if previous else None
    count = len(prior[2].targets) - 1 if prior else 0
    if expected_previous_count is not None and count != expected_previous_count:
        raise ValueError(f"Expected {expected_previous_count} active entries before this batch, found {count}")
    timestamp_version = prior[0].version + 1 if prior else 1
    expires = now + timedelta(days=3)
    if renew:
        if prior is None or min(prior[1].expires, prior[2].expires) <= now + timedelta(days=7):
            raise ValueError("Approved snapshot and targets renewal is required")
        snapshot_ref = prior[0].snapshot_meta
    else:
        target_dir = out / "targets"
        if not (target_dir / "catalog.json").is_file():
            raise ValueError("The approved catalog index is missing")
        files = {}
        for file in sorted(target_dir.rglob("*")):
            if file.is_symlink():
                raise ValueError("A signed target cannot be a symbolic link")
            if file.is_file():
                name = file.relative_to(target_dir).as_posix()
                with file.open("rb") as stream:
                    target = TargetFile.from_data(name, stream, ["sha512"])
                files[name] = target
                file.rename(file.with_name(f"{target.hashes['sha512']}.{file.name}"))
        targets_version = prior[2].version + 1 if prior else 1
        snapshot_version = prior[1].version + 1 if prior else 1
        targets = signed(Targets(targets_version, expires=now + timedelta(days=180), targets=files))
        (metadata / f"{targets_version}.targets.json").write_bytes(targets)
        snapshot = signed(Snapshot(snapshot_version, expires=now + timedelta(days=90), meta={
            "targets.json": MetaFile.from_data(targets_version, targets, HASHES),
        }))
        (metadata / f"{snapshot_version}.snapshot.json").write_bytes(snapshot)
        snapshot_ref = MetaFile.from_data(snapshot_version, snapshot, HASHES)
    (metadata / f"{root.signed.version}.root.json").write_bytes(root.to_bytes())
    (metadata / "timestamp.json").write_bytes(signed(Timestamp(timestamp_version, expires=expires, snapshot_meta=snapshot_ref)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("init", "sign", "renew", "export-ci-key"))
    parser.add_argument("keys", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--role", choices=ROLES[1:])
    parser.add_argument("--expected-previous-count", type=int)
    args = parser.parse_args()
    now = datetime.now(UTC).replace(microsecond=0)
    if args.action == "init":
        initialize(args.keys, now)
    elif args.action == "export-ci-key":
        if not args.role or not args.out:
            parser.error("export-ci-key requires --role and a private --out file")
        secret_file(args.out, role_key(args.keys, args.role).private_bytes)
    else:
        if not args.out:
            parser.error("sign and renew require --out")
        fixed = os.environ.get("ATD_CATALOG_SIGNING_TIME")
        if fixed:
            now = datetime.fromisoformat(fixed)
        sign_catalog(args.keys, args.out, args.previous, now, args.action == "renew", args.expected_previous_count)


if __name__ == "__main__":
    main()
