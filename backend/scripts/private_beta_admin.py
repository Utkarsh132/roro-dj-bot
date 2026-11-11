"""Invite-only local administration. No HTTP admin or registration endpoint.

Invoke with .venv/bin/python scripts/private_beta_admin.py --help.
Passwords arrive through getpass or stdin, never command-line arguments.
"""
import argparse
import getpass
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sqlalchemy import select, update
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker
from app.config import get_settings
from app.db.models import UserModel, AuthSessionModel, ChatSessionModel, utc_now
from app.db.session import build_engine
from app.services.auth import AuthService, PASSWORD_HASHER
from app.services.backup import consistent_backup, restore_drill


def password(stdin):
    value = sys.stdin.readline().rstrip("\r\n") if stdin else getpass.getpass("New unique password (12+ characters): ")
    if not 12 <= len(value) <= 1024:
        raise ValueError("Use a unique password of 12–1024 characters")
    if not stdin and getpass.getpass("Repeat password: ") != value:
        raise ValueError("Passwords do not match")
    return value


def revoke_all(factory, user_id, *, new_password=None, disable=False):
    encoded = PASSWORD_HASHER.hash(new_password) if new_password is not None else None
    with factory() as db, db.begin():
        if db.bind.dialect.name == "sqlite":
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        user = db.get(UserModel, user_id)
        if user is None:
            raise ValueError("Account not found")
        if encoded:
            user.password_hash = encoded
        if disable:
            user.disabled = True
        db.execute(update(AuthSessionModel).where(AuthSessionModel.user_id == user_id,
            AuthSessionModel.revoked_at.is_(None)).values(revoked_at=utc_now()))


def map_legacy(factory, user_id, entries):
    """Explicit reviewed IDs/versions only; never infer a legacy owner."""
    if not entries or len({e["session_id"] for e in entries}) != len(entries):
        raise ValueError("Provide a nonempty list of distinct conversation IDs and expected versions")
    with factory() as db, db.begin():
        if db.bind.dialect.name == "sqlite":
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        user = db.get(UserModel, user_id)
        if user is None or user.disabled:
            raise ValueError("Choose an active provisioned account")
        for entry in entries:
            row = db.get(ChatSessionModel, entry["session_id"])
            if row is None or row.owner_id is not None or row.version != entry["expected_version"]:
                raise ValueError("Mapping refused: conversation is missing, already owned or version changed")
            row.owner_id = user_id
        # All-or-nothing; profiles, messages, evidence and versions are untouched.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create-user")
    create.add_argument("username")
    create.add_argument("--password-stdin", action="store_true")
    for name in ("reset-password", "revoke-all", "disable-user"):
        command = commands.add_parser(name)
        command.add_argument("user_id")
        if name == "reset-password":
            command.add_argument("--password-stdin", action="store_true")
    commands.add_parser("list-users")
    mapping = commands.add_parser("map-legacy")
    mapping.add_argument("user_id")
    mapping.add_argument("mapping_file", help="Reviewed JSON list of session_id and expected_version")
    mapping.add_argument("--confirm-reviewed-mapping", action="store_true", required=True)
    backup = commands.add_parser("backup")
    backup.add_argument("destination")
    drill = commands.add_parser("restore-drill")
    drill.add_argument("backup")
    drill.add_argument("new_isolated_destination")
    args = parser.parse_args()
    settings = get_settings()
    url = make_url(settings.database_url)
    if args.command in {"backup", "restore-drill"}:
        if url.get_backend_name() != "sqlite":
            raise ValueError("This recovery procedure supports current SQLite storage only")
        if args.command == "backup":
            print(json.dumps({"verified": True, "tables": consistent_backup(url.database, args.destination)}, indent=2))
        else:
            if Path(args.new_isolated_destination).resolve() == Path(url.database).resolve():
                raise ValueError("Restore drill must not target the running database")
            print(json.dumps(restore_drill(args.backup, args.new_isolated_destination), indent=2))
        return
    factory = sessionmaker(bind=build_engine(settings.database_url), expire_on_commit=False)
    service = AuthService(factory, settings)
    if args.command == "create-user":
        print(json.dumps({"created_user_id": service.create_user(args.username, password(args.password_stdin))}))
    elif args.command == "list-users":
        with factory() as db:
            print(json.dumps([{"id": u.id, "username": u.username, "disabled": u.disabled}
                for u in db.scalars(select(UserModel).order_by(UserModel.username))], indent=2))
    elif args.command == "map-legacy":
        entries = json.loads(Path(args.mapping_file).read_text())
        map_legacy(factory, args.user_id, entries)
        print(json.dumps({"mapped_conversations": len(entries), "user_id": args.user_id}))
    else:
        revoke_all(factory, args.user_id,
            new_password=password(args.password_stdin) if args.command == "reset-password" else None,
            disable=args.command == "disable-user")
        print(json.dumps({"credentials_revoked": True, "user_id": args.user_id}))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError) as exc:
        sys.exit(str(exc))
