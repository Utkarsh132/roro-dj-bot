#!/usr/bin/env python3
"""Explicit, guarded disposable-local package verification; never deployment."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import stat
import subprocess
import sys

PROJECT = "roro-release-check-20261016"
PACKAGE = Path(__file__).resolve().parents[1]
PRIVATE_ROOT = Path.home() / ".codex" / "local-evaluations"
PORTS = {"app": (3017, 3000), "postgres": (55437, 5432), "redis": (56387, 6379)}
ALLOWED_ENV = {"RORO_RELEASE_IMAGE", "RORO_RELEASE_API_IMAGE", "POSTGRES_PASSWORD", "AUTH_SECRET",
               "PAYMENT_WEBHOOK_SECRET", "RORO_DJ_BRIDGE_SECRET", "RORO_RELEASE_RUN_ID"}


class Refused(RuntimeError):
    pass


def require(value, category):
    if not value:
        raise Refused(category)


def private_run(path):
    run = Path(path).expanduser().resolve()
    root = PRIVATE_ROOT.resolve()
    require(run != root and run.is_relative_to(root) and not run.is_relative_to(PACKAGE), "private_run_directory_required")
    return run


def image_reference(value):
    require(isinstance(value, str) and 1 < len(value) < 256 and not value.startswith("-")
            and all(c.isalnum() or c in "._/@:-" for c in value), "explicit_image_reference_required")
    return value


def read_runtime(run):
    path = private_run(run) / "runtime.env"
    require(path.is_file() and not path.is_symlink(), "private_runtime_file_missing")
    require(stat.S_IMODE(path.stat().st_mode) & 0o077 == 0, "runtime_file_permissions_not_private")
    values = {}
    for line in path.read_text().splitlines():
        if line and not line.startswith("#"):
            key, separator, value = line.partition("=")
            require(separator and key in ALLOWED_ENV and key not in values, "runtime_environment_refused")
            values[key] = value
    require(set(values) == ALLOWED_ENV, "runtime_environment_incomplete")
    image_reference(values["RORO_RELEASE_IMAGE"])
    if values["RORO_RELEASE_API_IMAGE"]:
        image_reference(values["RORO_RELEASE_API_IMAGE"])
    require(all(len(values[key]) >= 32 and all(c.isalnum() or c in "_-" for c in values[key])
                for key in ALLOWED_ENV - {"RORO_RELEASE_IMAGE", "RORO_RELEASE_API_IMAGE"}), "private_secret_format_refused")
    return values


def clean_environment():
    # Never inherit production URLs, provider credentials or Compose overrides.
    return {key: value for key, value in os.environ.items()
            if key in {"PATH", "HOME", "USER", "TMPDIR", "DOCKER_CONFIG", "LANG", "LC_ALL"}}


def execute(command, *, timeout=180, environment=None):
    result = subprocess.run(command, env=environment or clean_environment(), capture_output=True,
                            text=True, timeout=timeout, check=False)
    # Tool errors may echo connection strings. Full outputs belong only in the
    # private run directory, never the package or normal terminal response.
    if result.returncode:
        raise Refused("local_command_failed_" + str(result.returncode))
    return result.stdout


def docker_binary():
    candidate = shutil.which("docker") or str(Path.home() / ".docker" / "bin" / "docker")
    require(Path(candidate).is_file(), "local_docker_cli_missing")
    return candidate


def local_docker(docker):
    requested = os.environ.get("DOCKER_HOST", "")
    require(not requested or requested.startswith("unix://"), "remote_docker_host_refused")
    context = json.loads(execute([docker, "context", "inspect"]))
    require(len(context) == 1 and context[0].get("Endpoints", {}).get("docker", {}).get("Host", "").startswith("unix://"),
            "remote_docker_context_refused")
    return context[0]["Name"]


def validate_config(config, *, simulated=False, failclosed=False):
    require(config.get("name") == PROJECT, "compose_project_refused")
    expected = {"app", "worker", "postgres", "redis"} | ({"copilot-test"} if simulated else set())
    require(set(config.get("services", {})) == expected, "unexpected_service_refused")
    networks = config.get("networks", {})
    require(set(networks) == {"isolated"} and networks["isolated"].get("internal") is True
            and not networks["isolated"].get("external"), "nonisolated_network_refused")
    for volume in config.get("volumes", {}).values():
        require(not volume.get("external") and volume.get("name", "").startswith(PROJECT + "_"), "foreign_volume_refused")
    for name, service in config["services"].items():
        require(not service.get("privileged") and not service.get("pid") and not service.get("devices")
                and not service.get("env_file") and not service.get("build"), "unsafe_service_options_refused")
        require(service.get("pull_policy") == "never", "implicit_image_pull_refused")
        if name == "copilot-test":
            require(service.get("network_mode") == "service:app" and not service.get("ports"), "api_network_refused")
            env = service.get("environment", {})
            require(env.get("RORODJ_MODEL_PROVIDER") == "fallback" and env.get("RORODJ_BETA_WEBSITE_AUTH_REQUIRED") == "true"
                    and env.get("RORODJ_WEBSITE_SESSION_URL") == "http://127.0.0.1:3000/api/internal/dj/session",
                    "inference_or_remote_bridge_refused")
        else:
            require(set(service.get("networks", {})) == {"isolated"} and not service.get("network_mode"), "service_network_refused")
        ports = service.get("ports", [])
        require(len(ports) == (1 if name in PORTS else 0), "unexpected_port_refused")
        if ports:
            published, target = PORTS[name]
            require(ports[0].get("host_ip") == "127.0.0.1" and int(ports[0]["published"]) == published
                    and int(ports[0]["target"]) == target, "nonloopback_or_wrong_port_refused")
        for mount in service.get("volumes", []):
            if mount.get("type") == "bind":
                require(name == "app" and Path(mount["source"]).resolve() == PACKAGE / "verification"
                        and mount.get("read_only") is True and mount.get("target") == "/release-verification", "foreign_bind_mount_refused")
            else:
                require(mount.get("type") == "volume" and mount.get("source", "").startswith("release-"), "foreign_storage_refused")
    for name in ("app", "worker"):
        env = config["services"][name].get("environment", {})
        require(env.get("APP_ENV") == "demo" and env.get("APP_URL") == "http://localhost:3017"
                and env.get("PAYMENT_PROVIDER") == "simulated" and env.get("EMAIL_DRIVER") == "file"
                and env.get("STORAGE_DRIVER") == "local" and env.get("LOCAL_STORAGE_DIR") == "/app/.storage"
                and env.get("REDIS_URL") == "redis://redis:6379"
                and env.get("DATABASE_URL", "").split("@")[-1] == "postgres:5432/roro_release_check_20261016?schema=public"
                and env.get("RORO_RELEASE_FIXTURE") == PROJECT, "external_runtime_service_refused")
        require(all(not env.get(key) for key in ("SMTP_URL", "LLM_API_KEY", "YOUTUBE_API_KEY", "S3_ENDPOINT", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY")),
                "external_provider_secret_refused")
        enabled = (simulated or failclosed) and name == "app"
        require(env.get("RORO_DJ_COPILOT_ENABLED") == str(enabled).lower() and env.get("RORO_DJ_BETA_MODE") == "true",
                "unexpected_copilot_state_refused")
    return True


def compose_command(docker, context, run, args):
    result = [docker, "--context", context, "compose", "--project-name", PROJECT,
              "--env-file", str(run / "runtime.env"), "-f", str(PACKAGE / "deployment/local-validation.compose.yml")]
    if args.copilot_simulated:
        result += ["-f", str(PACKAGE / "deployment/local-copilot-simulated.override.yml")]
    if args.copilot_failclosed:
        result += ["-f", str(PACKAGE / "deployment/local-copilot-failclosed.override.yml")]
    return result


def assert_owned_resources(docker, context, identity):
    base = [docker, "--context", context]
    # Check actual name collisions too: a pre-existing unlabelled volume must
    # never be adopted just because it happens to have our Compose name.
    containers = execute(base + ["ps", "-aq", "--filter", "name=" + PROJECT]).split()
    for identifier in containers:
        result = json.loads(execute(base + ["inspect", identifier]))[0]
        labels = result.get("Config", {}).get("Labels", {})
        require(labels.get("org.roro.release-check") == identity and labels.get("com.docker.compose.project") == PROJECT,
                "foreign_existing_container_refused")
    volumes = execute(base + ["volume", "ls", "-q", "--filter", "name=" + PROJECT + "_"]).split()
    for identifier in volumes:
        result = json.loads(execute(base + ["volume", "inspect", identifier]))[0]
        labels = result.get("Labels", {}) or {}
        require(labels.get("org.roro.release-check") == identity and labels.get("com.docker.compose.project") == PROJECT,
                "foreign_existing_volume_refused")
    networks = execute(base + ["network", "ls", "-q", "--filter", "name=" + PROJECT + "_"]).split()
    for identifier in networks:
        result = json.loads(execute(base + ["network", "inspect", identifier]))[0]
        labels = result.get("Labels", {}) or {}
        require(labels.get("org.roro.release-check") == identity and labels.get("com.docker.compose.project") == PROJECT,
                "foreign_existing_network_refused")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "verify-config", "up-services", "migrate-baseline", "migrate", "up", "fixture", "status", "stop", "cleanup"])
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--image")
    parser.add_argument("--api-image", default="")
    parser.add_argument("--phase", choices=["baseline", "seed", "migration-readback", "check", "copilot-off", "copilot-failclosed", "copilot-on", "logout", "readback"], default="check")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--copilot-simulated", action="store_true")
    modes.add_argument("--copilot-failclosed", action="store_true")
    parser.add_argument("--delete-disposable-data", action="store_true")
    args = parser.parse_args()
    run = private_run(args.run_dir)
    if args.action == "prepare":
        image_reference(args.image)
        if args.api_image:
            image_reference(args.api_image)
        run.mkdir(mode=0o700, parents=True, exist_ok=False)
        values = {"RORO_RELEASE_IMAGE": args.image, "RORO_RELEASE_API_IMAGE": args.api_image,
                  **{key: secrets.token_urlsafe(48) for key in ALLOWED_ENV - {"RORO_RELEASE_IMAGE", "RORO_RELEASE_API_IMAGE"}}}
        with (run / "runtime.env").open("x") as file:
            os.chmod(file.name, 0o600)
            file.write("".join(key + "=" + values[key] + "\n" for key in sorted(values)))
        (run / "run.json").write_text(json.dumps({"project": PROJECT, "package": str(PACKAGE), "synthetic_only": True}))
        os.chmod(run / "run.json", 0o600)
        print(json.dumps({"prepared": True, "private_run_dir": str(run), "started": False}))
        return
    values = read_runtime(run)
    docker = docker_binary()
    context = local_docker(docker)
    command = compose_command(docker, context, run, args)
    config = json.loads(execute(command + ["config", "--format", "json"]))
    validate_config(config, simulated=args.copilot_simulated, failclosed=args.copilot_failclosed)
    if args.action == "verify-config":
        print(json.dumps({"safe_local_config": True, "project": PROJECT, "default_copilot_disabled": not (args.copilot_simulated or args.copilot_failclosed)}))
        return
    for service in config["services"].values():
        execute([docker, "--context", context, "image", "inspect", service["image"]], timeout=20)
    assert_owned_resources(docker, context, values["RORO_RELEASE_RUN_ID"])
    if args.action in {"up", "up-services"}:
        operation = ["up", "-d", "--pull", "never", "--wait", "--wait-timeout", "120"] + (["postgres", "redis"] if args.action == "up-services" else [])
        execute(command + operation, timeout=180)
        print(json.dumps({"started": True, "scope": "local_synthetic", "website": "http://localhost:3017"}))
    elif args.action == "migrate":
        execute(command + ["run", "--rm", "--no-deps", "app", "npx", "prisma", "migrate", "deploy"], timeout=180)
        print(json.dumps({"local_migrations_completed": True}))
    elif args.action == "migrate-baseline":
        output = execute(command + ["run", "--rm", "--no-deps", "app", "node", "/release-verification/migration-rehearsal.mjs"], timeout=180)
        print(output.strip())
    elif args.action == "fixture":
        output = execute(command + ["exec", "-T", "app", "node", "--import", "tsx", "--conditions=react-server", "/release-verification/fixture.mjs", args.phase], timeout=180)
        receipt = json.loads(output.strip().splitlines()[-1])
        (run / ("fixture-" + args.phase + ".json")).write_text(json.dumps(receipt, indent=2))
        os.chmod(run / ("fixture-" + args.phase + ".json"), 0o600)
        print(json.dumps(receipt))
    elif args.action == "status":
        output = execute(command + ["ps", "--format", "json"])
        print(output.strip())
    elif args.action == "stop":
        execute(command + ["stop"], timeout=90)
        print(json.dumps({"stopped_local_project": PROJECT, "data_retained": True}))
    elif args.action == "cleanup":
        require(args.delete_disposable_data, "explicit_disposable_cleanup_flag_required")
        # Compose resolves only this fixed project's locally-created named
        # volumes; the validated config forbids external volumes/binds.
        execute(command + ["down", "--volumes", "--remove-orphans"], timeout=120)
        print(json.dumps({"removed_own_disposable_project": PROJECT, "private_evidence_retained": True}))


if __name__ == "__main__":
    try:
        main()
    except (Refused, OSError, ValueError, subprocess.TimeoutExpired) as error:
        category = str(error) if isinstance(error, Refused) else type(error).__name__
        print(json.dumps({"refused_or_failed": True, "category": category}), file=sys.stderr)
        sys.exit(1)
