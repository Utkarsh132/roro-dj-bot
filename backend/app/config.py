from functools import lru_cache
from urllib.parse import urlsplit
import ipaddress

from pydantic import field_validator, model_validator
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    env: str = "development"
    model_provider: str = "fallback"
    model_name: str = "qwen3:8b"
    run_label: str = "unlabeled"
    ollama_url: str = "http://localhost:11434"
    mlx_url: str = "http://localhost:8080"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    max_upload_mb: int = 10
    database_url: str = "sqlite:///./data/rorodj.db"
    # Legacy environment compatibility; startup always applies additive Alembic
    # migrations now, including upgrades of existing prototype databases.
    auto_migrate: bool = False
    log_level: str = "INFO"
    warm_model_on_start: bool = True
    # Opt-in, bounded synthetic evaluation traces; never normal conversations.
    evaluation_capture_dir: str | None = None
    # Server-only search credentials. Never supplied to a client or logged.
    search_provider: str = "ddgs"
    brave_search_key: str | None = None
    # Required because accepted source metadata is persisted. This records an
    # operator's verified agreement, not a permission granted by this flag.
    brave_search_rights_confirmed: bool = False
    # Public commercial MusicBrainz access must be reviewed independently.
    # Local development can evaluate metadata without enabling production use.
    musicbrainz_rights_confirmed: bool = False
    # Invite-only accounts; secure cookies are the deployment default. The
    # loopback preview must explicitly opt in to HTTP cookies.
    auth_cookie_secure: bool = True
    auth_cookie_name: str = "lyriclab_session"
    auth_session_hours: int = 12
    user_requests_per_minute: int = 20
    user_max_inflight: int = 1
    global_max_inflight: int = 1
    expensive_request_timeout_seconds: float = 120
    login_attempts_per_minute: int = 6
    login_max_inflight: int = 2
    limiter_max_identities: int = 2048
    json_body_limit_bytes: int = 65536
    body_read_timeout_seconds: float = 15
    multipart_overhead_bytes: int = 65536
    readiness_cache_seconds: float = 5
    readiness_probe_timeout_seconds: float = 2
    audio_max_duration_seconds: float = 60
    audio_max_sample_rate_hz: int = 96000
    audio_max_channels: int = 2
    audio_timeout_seconds: float = 45
    # Local speech recognition is separate from the text-generation model.
    # No model download or external transcription is attempted at request time.
    voice_enabled: bool = True
    voice_model_path: str | None = None
    voice_max_upload_bytes: int = 4 * 1024 * 1024
    voice_max_duration_seconds: float = 45
    voice_timeout_seconds: float = 40
    # Independent local speech OUTPUT. The working Gemma environment and
    # disabled microphone/transcription controls are never used for synthesis.
    speech_enabled: bool = False
    speech_python: str | None = None
    speech_assets_path: str | None = None
    speech_worker_path: str | None = None
    speech_timeout_seconds: float = 180
    speech_chunk_timeout_seconds: float = 45
    speech_cache_ttl_seconds: float = 900
    speech_cache_max_bytes: int = 64 * 1024 * 1024
    speech_job_max_bytes: int = 32 * 1024 * 1024
    speech_cache_max_jobs: int = 16
    speech_requests_per_minute: int = 10
    # Administrator-only disabling of implemented specialist routes. It cannot
    # enable historical adapters, supply model paths or load another model.
    disabled_component_ids: str = ""
    # Local server-to-server website trust. No browser receives this key.
    website_bridge_secret: SecretStr | None = None
    website_session_url: str = "http://127.0.0.1:3000/api/internal/dj/session"
    # Opt-in private service peers; loopback is always permitted. No browser
    # origin or forwarded header can add an allowed service network.
    website_bridge_networks: str = ""
    # Independent service stop, never a model or website-authentication switch.
    copilot_enabled: bool = True
    # Optional loopback serving-control key, separate from website identity.
    # It enables acknowledged cancellation without changing model sampling.
    mlx_control_key: SecretStr | None = None
    # Explicit website-only beta deployments disallow legacy/native credential
    # bypass. Existing native identity routes remain unchanged outside this mode.
    beta_website_auth_required: bool = False
    # Explicit release candidate policy; existing local/allowlist defaults stay
    # unchanged. Public signed-in access requires the shared durable gate.
    copilot_public_signed_in: bool = False
    durable_admission_enabled: bool = False
    copilot_daily_requests: int = 10
    copilot_daily_output_tokens: int = 10000
    copilot_global_daily_requests: int = 100
    copilot_global_daily_output_tokens: int = 50000
    copilot_max_generation_passes: int = 4
    copilot_output_tokens_per_pass: int = 500
    # Enable only with the reviewed native exact-count protocol. The preserved
    # preview stays unchanged until the complete candidate is verified.
    copilot_bounded_continuation_enabled: bool = False

    @field_validator("website_session_url")
    @classmethod
    def protected_website_url(cls, value):
        parsed = urlsplit(value)
        local_http = parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
        if (not (local_http or parsed.scheme == "https") or not parsed.hostname or len(value) > 2048
                or parsed.username or parsed.password or parsed.query or parsed.fragment
                or parsed.path != "/api/internal/dj/session"):
            raise ValueError("Website bridge must use HTTPS or loopback HTTP at the fixed session endpoint")
        return value

    @field_validator("website_bridge_networks")
    @classmethod
    def private_service_networks(cls, value):
        allowed = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")]
        networks = []
        for item in value.split(","):
            if not item.strip():
                continue
            network = ipaddress.ip_network(item.strip(), strict=True)
            if (network.prefixlen < (24 if network.version == 4 else 64)
                    or not any(network.version == a.version and network.subnet_of(a) for a in allowed)):
                raise ValueError("Bridge peers must be narrow private service networks (/24 or /64 or smaller)")
            networks.append(str(network))
        return ",".join(networks)

    @field_validator("disabled_component_ids")
    @classmethod
    def known_disabled_components(cls, value):
        from app.services.component_registry import DISABLABLE_COMPONENTS
        selected = {part.strip() for part in value.split(",") if part.strip()}
        if selected - DISABLABLE_COMPONENTS:
            raise ValueError("Only implemented specialist component IDs may be disabled")
        return ",".join(sorted(selected))

    @field_validator("cors_origins")
    @classmethod
    def exact_origins(cls, value):
        for origin in [item.strip() for item in value.split(",") if item.strip()]:
            parsed = urlsplit(origin)
            if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                    or "*" in origin or parsed.username or parsed.password
                    or parsed.path or parsed.query or parsed.fragment):
                raise ValueError("Credentialed CORS requires exact HTTP(S) origins")
        return value

    @model_validator(mode="after")
    def bounded_controls(self):
        for key in ("max_upload_mb", "auth_session_hours", "user_requests_per_minute",
                    "user_max_inflight", "global_max_inflight", "expensive_request_timeout_seconds",
                    "login_attempts_per_minute", "login_max_inflight", "limiter_max_identities", "json_body_limit_bytes", "body_read_timeout_seconds",
                    "multipart_overhead_bytes", "readiness_probe_timeout_seconds",
                    "audio_max_duration_seconds", "audio_max_sample_rate_hz", "audio_max_channels",
                    "audio_timeout_seconds", "voice_max_upload_bytes",
                    "voice_max_duration_seconds", "voice_timeout_seconds",
                    "speech_timeout_seconds", "speech_chunk_timeout_seconds", "speech_cache_ttl_seconds",
                    "speech_cache_max_bytes", "speech_job_max_bytes", "speech_cache_max_jobs",
                    "speech_requests_per_minute"):
            if getattr(self, key) <= 0:
                raise ValueError(f"{key} must be positive")
        for key in ("copilot_daily_requests", "copilot_daily_output_tokens", "copilot_global_daily_requests",
                    "copilot_global_daily_output_tokens", "copilot_max_generation_passes", "copilot_output_tokens_per_pass"):
            if getattr(self, key) <= 0:
                raise ValueError(f"{key} must be positive")
        if self.durable_admission_enabled and (self.global_max_inflight != 1 or self.user_max_inflight != 1):
            raise ValueError("Durable admission retains exactly one global and per-account active request")
        if self.copilot_output_tokens_per_pass != 500 or self.copilot_max_generation_passes > 4:
            raise ValueError("Release admission must retain the frozen 500-token pass and at most four passes")
        if self.copilot_public_signed_in and (self.beta_website_auth_required or not self.durable_admission_enabled):
            raise ValueError("Public signed-in mode requires durable admission and explicit exit from allowlist mode")
        if self.copilot_enabled and self.copilot_public_signed_in:
            # An enabled signed-in beta cannot silently serve deterministic
            # fallback replies or accept configuration with no live authority
            # or acknowledged model control. Disabled preparation profiles may
            # retain empty operator-supplied values until activation.
            if not self.website_bridge_secret:
                raise ValueError("Enabled signed-in beta requires the website bridge signing key")
            if self.model_provider != "mlx" or not self.mlx_control_key:
                raise ValueError("Enabled signed-in beta requires the configured MLX provider and authenticated model control")
            if not self.auth_cookie_secure:
                raise ValueError("Enabled signed-in beta requires secure authentication cookies")
            if self.voice_enabled:
                raise ValueError("Voice transcription must remain disabled for the signed-in beta")
        if self.copilot_bounded_continuation_enabled and (
                not self.durable_admission_enabled or self.model_provider != 'mlx' or not self.mlx_control_key):
            raise ValueError('Bounded continuation requires durable admission and authenticated MLX control')
        if self.readiness_cache_seconds < 0:
            raise ValueError("readiness_cache_seconds must be nonnegative")
        if (self.voice_max_upload_bytes > 4 * 1024 * 1024
                or self.voice_max_duration_seconds > 60 or self.voice_timeout_seconds > 60):
            raise ValueError("Voice requests must retain bounded upload, duration and processing limits")
        if (self.speech_timeout_seconds > 600 or self.speech_chunk_timeout_seconds > 120
                or self.speech_cache_ttl_seconds > 3600 or self.speech_cache_max_jobs > 64
                or self.speech_cache_max_bytes > 256 * 1024 * 1024
                or self.speech_job_max_bytes > self.speech_cache_max_bytes):
            raise ValueError("Speech output must retain bounded deadlines and transient cache limits")
        if not self.auth_cookie_secure and self.env != "development":
            raise ValueError("HTTP authentication is limited to development loopback")
        if self.website_bridge_secret and len(self.website_bridge_secret.get_secret_value()) < 32:
            raise ValueError("Website bridge key must contain at least 32 characters")
        if self.mlx_control_key:
            url = urlsplit(self.mlx_url)
            if (len(self.mlx_control_key.get_secret_value()) < 32 or url.scheme != "http"
                    or url.hostname not in {"127.0.0.1", "localhost", "::1"} or url.username or url.password
                    or url.query or url.fragment or url.path not in {"", "/"}):
                raise ValueError("Model control requires a strong separate key and an exact loopback HTTP origin")
        if (self.website_bridge_networks or self.website_session_url.startswith("https:")) and not self.website_bridge_secret:
            raise ValueError("Remote website bridge requires a server-only signing key")
        return self

    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="RORODJ_",
        extra="ignore",
    )

    @property
    def allowed_origins(self) -> list[str]:
        return [item.strip() for item in self.cors_origins.split(",") if item.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
