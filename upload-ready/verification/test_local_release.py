"""Safety controls are exercised without Docker or network access."""
import copy
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("local_release", Path(__file__).with_name("local_release.py"))
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


def config():
    environment = {"APP_ENV": "demo", "APP_URL": "http://localhost:3017", "PAYMENT_PROVIDER": "simulated",
        "EMAIL_DRIVER": "file", "STORAGE_DRIVER": "local", "LOCAL_STORAGE_DIR": "/app/.storage",
        "REDIS_URL": "redis://redis:6379", "DATABASE_URL": "postgresql://test:private@postgres:5432/roro_release_check_20261016?schema=public",
        "RORO_RELEASE_FIXTURE": module.PROJECT, "RORO_DJ_COPILOT_ENABLED": "false", "RORO_DJ_BETA_MODE": "true"}
    services = {}
    for name in ["app", "worker", "postgres", "redis"]:
        service = {"image": "local-reviewed:receipt", "pull_policy": "never", "networks": {"isolated": None}}
        if name in module.PORTS:
            published, target = module.PORTS[name]
            service["ports"] = [{"host_ip": "127.0.0.1", "published": str(published), "target": target}]
        if name in {"app", "worker"}:
            service["environment"] = copy.deepcopy(environment)
        service["volumes"] = [{"type": "volume", "source": "release-media", "target": "/app/.storage"}]
        services[name] = service
    return {"name": module.PROJECT, "services": services, "networks": {"isolated": {"internal": True}},
            "volumes": {"release-media": {"name": module.PROJECT + "_release-media"}}}


class GuardTests(unittest.TestCase):
    def test_only_reviewed_local_configuration_is_accepted(self):
        self.assertTrue(module.validate_config(config()))

    def test_external_or_unsafe_changes_are_refused(self):
        mutations = [
            lambda value: value.update(name="production"),
            lambda value: value["networks"]["isolated"].update(internal=False),
            lambda value: value["services"]["app"]["ports"][0].update(host_ip="0.0.0.0"),
            lambda value: value["services"]["app"]["ports"][0].update(published="3000"),
            lambda value: value["volumes"]["release-media"].update(external=True),
            lambda value: value["volumes"]["release-media"].update(name="existing-production-media"),
            lambda value: value["services"]["app"].update(privileged=True),
            lambda value: value["services"]["app"].update(network_mode="host"),
            lambda value: value["services"]["app"].update(build={"context": "../"}),
            lambda value: value["services"]["app"].update(pull_policy="always"),
            lambda value: value["services"]["app"]["environment"].update(PAYMENT_PROVIDER="stripe"),
            lambda value: value["services"]["worker"]["environment"].update(EMAIL_DRIVER="smtp"),
            lambda value: value["services"]["app"]["environment"].update(REDIS_URL="redis://external:6379"),
            lambda value: value["services"]["app"]["environment"].update(DATABASE_URL="postgresql://user:private@external/live"),
            lambda value: value["services"]["app"]["environment"].update(LLM_API_KEY="external-key"),
            lambda value: value["services"]["app"]["environment"].update(RORO_DJ_COPILOT_ENABLED="true"),
            lambda value: value["services"].update(unreviewed={}),
            lambda value: value["services"]["app"]["volumes"].append({"type": "bind", "source": "/var/run/docker.sock", "target": "/docker.sock"}),
        ]
        for index, mutate in enumerate(mutations):
            with self.subTest(index=index):
                value = config(); mutate(value)
                with self.assertRaises(module.Refused): module.validate_config(value)

    def test_private_run_is_outside_export_and_not_home_or_parent(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(module, "PRIVATE_ROOT", Path(directory)):
            self.assertEqual(module.private_run(Path(directory) / "owned-run"), (Path(directory) / "owned-run").resolve())
            for path in [directory, Path(directory).parent, module.PACKAGE / "private"]:
                with self.assertRaises(module.Refused): module.private_run(path)

    def test_remote_context_or_tcp_docker_host_is_refused(self):
        with patch.dict(os.environ, {"DOCKER_HOST": "tcp://remote:2376"}):
            with self.assertRaises(module.Refused): module.local_docker("unused-docker")
        with patch.dict(os.environ, {}, clear=True), patch.object(module, "execute", return_value='[{"Name":"remote","Endpoints":{"docker":{"Host":"ssh://remote"}}}]'):
            with self.assertRaises(module.Refused): module.local_docker("unused-docker")

    def test_production_variables_are_not_inherited(self):
        with patch.dict(os.environ, {"DATABASE_URL": "private", "AUTH_SECRET": "private", "STRIPE_SECRET_KEY": "private", "COMPOSE_FILE": "production.yml"}):
            clean = module.clean_environment()
        for key in ["DATABASE_URL", "AUTH_SECRET", "STRIPE_SECRET_KEY", "COMPOSE_FILE"]:
            self.assertNotIn(key, clean)

    def test_unlabelled_name_collision_is_not_adopted(self):
        import json
        for kind in ["container", "volume", "network"]:
            def output(command, **_):
                if kind == "container" and "ps" in command: return "foreign-id"
                if kind == "volume" and "volume" in command and "ls" in command: return module.PROJECT + "_release-pgdata"
                if kind == "network" and "network" in command and "ls" in command: return "foreign-network"
                if "inspect" in command: return json.dumps([{"Config": {"Labels": {}}, "Labels": {}}])
                return ""
            with patch.object(module, "execute", side_effect=output):
                with self.assertRaises(module.Refused): module.assert_owned_resources("docker", "local", "owned-run")

    def test_image_input_does_not_accept_shell_or_flags(self):
        for value in [None, "", "--pull", "image; command", "$(command)", "image\nsecret"]:
            with self.assertRaises(module.Refused): module.image_reference(value)
        self.assertEqual(module.image_reference("reviewed/image@sha256:" + "a" * 64), "reviewed/image@sha256:" + "a" * 64)

    def test_explicit_simulated_api_rejects_real_inference(self):
        value = config()
        value["services"]["app"]["environment"]["RORO_DJ_COPILOT_ENABLED"] = "true"
        value["services"]["copilot-test"] = {"image": "reviewed-api:receipt", "pull_policy": "never", "network_mode": "service:app",
            "environment": {"RORODJ_MODEL_PROVIDER": "fallback", "RORODJ_BETA_WEBSITE_AUTH_REQUIRED": "true",
                            "RORODJ_WEBSITE_SESSION_URL": "http://127.0.0.1:3000/api/internal/dj/session"}}
        self.assertTrue(module.validate_config(value, simulated=True))
        value["services"]["copilot-test"]["environment"]["RORODJ_MODEL_PROVIDER"] = "mlx"
        with self.assertRaises(module.Refused): module.validate_config(value, simulated=True)


if __name__ == "__main__": unittest.main()
