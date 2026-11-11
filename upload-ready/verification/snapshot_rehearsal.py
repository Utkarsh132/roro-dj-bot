#!/usr/bin/env python3
"""Restore a protected historical LOCAL dump into a SECOND fresh local DB.

Never targets the app's synthetic DB or any production endpoint. No live
backup is obtained. Full dump and row hashes remain outside this package.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

from local_release import (PROJECT, PACKAGE, Refused, assert_owned_resources, clean_environment,
                           compose_command, docker_binary, execute, local_docker, private_run,
                           read_runtime, require, validate_config)

DATABASE = "roro_release_rehearsal_20261016"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["restore", "migrate", "readback"])
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--snapshot")
    args = parser.parse_args()
    args.copilot_simulated = args.copilot_failclosed = False
    run = private_run(args.run_dir)
    values = read_runtime(run)
    docker = docker_binary(); context = local_docker(docker)
    command = compose_command(docker, context, run, args)
    validate_config(json.loads(execute(command + ["config", "--format", "json"])))
    assert_owned_resources(docker, context, values["RORO_RELEASE_RUN_ID"])
    env = {**clean_environment(), "DATABASE_URL": f"postgresql://roro_release_check:{values['POSTGRES_PASSWORD']}@postgres:5432/{DATABASE}?schema=public"}
    runner = command + ["run", "--rm", "--no-deps", "-e", "DATABASE_URL", "app"]
    if args.phase == "restore":
        snapshot = Path(args.snapshot or "").expanduser().resolve()
        require(snapshot.is_file() and not snapshot.is_symlink() and not snapshot.is_relative_to(PACKAGE)
                and snapshot.suffix == ".dump", "protected_external_local_snapshot_required")
        require(snapshot.stat().st_mode & 0o077 == 0, "snapshot_permissions_not_private")
        # createdb fails rather than overwriting an existing rehearsal database.
        execute(command + ["exec", "-T", "postgres", "createdb", "-U", "roro_release_check", DATABASE])
        with snapshot.open("rb") as source:
            restored = subprocess.run(command + ["exec", "-T", "postgres", "pg_restore", "--no-owner", "--no-acl",
                "--exit-on-error", "-U", "roro_release_check", "--dbname", DATABASE], stdin=source,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=clean_environment(), timeout=180)
        require(restored.returncode == 0, "local_snapshot_restore_failed")
        output = execute(runner + ["node", "/release-verification/snapshot-hashes.mjs", "before"], environment=env)
    elif args.phase == "migrate":
        output = execute(runner + ["npx", "prisma", "migrate", "deploy"], environment=env)
        output = json.dumps({"local_historical_snapshot_migrations_applied": True, "production_verified": False})
    else:
        output = execute(runner + ["node", "/release-verification/snapshot-hashes.mjs", "after"], environment=env)
    receipt = json.loads(output.strip().splitlines()[-1])
    target = run / ("historical-snapshot-" + args.phase + ".json")
    target.write_text(json.dumps(receipt, indent=2)); os.chmod(target, 0o600)
    print(json.dumps(receipt))


if __name__ == "__main__":
    try:
        main()
    except (Refused, OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(json.dumps({"snapshot_rehearsal_refused_or_failed": True,
                          "category": str(error) if isinstance(error, Refused) else type(error).__name__}), file=sys.stderr)
        sys.exit(1)
