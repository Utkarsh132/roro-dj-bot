"""Bounded discovery adapters; provider summaries never become page evidence.

The default local-preview adapter uses one named DDGS backend, not its automatic
multi-engine fallback. An official paid adapter is opt-in and fails closed when
the operator has not verified rights for this app's durable source records.
"""
from dataclasses import dataclass, field
from typing import Protocol

import httpx


class SearchProviderFailure(Exception):
    def __init__(self, category: str, retry_after: float = 0):
        self.category = category
        self.retry_after = min(30.0, max(0.0, retry_after))
        super().__init__(category)


class SearchProvider(Protocol):
    identity: str
    def search(self, query: str, limit: int, timeout: float) -> list[dict[str, str]]: ...


@dataclass
class RetrievalReport:
    """Safe telemetry: contains source data but no query, credentials or history."""
    results: list[dict[str, str]] = field(default_factory=list)
    provider: str = "ddgs:duckduckgo"
    status: str = "empty"
    attempted: bool = False
    cache_status: str = "miss"
    search_ms: float = 0.0
    verification_ms: float = 0.0
    result_count: int = 0
    verified_count: int = 0
    failure_category: str | None = None
    verification_outcomes: dict[str, int] = field(default_factory=dict)

    def telemetry(self) -> dict:
        return {key: value for key, value in vars(self).items() if key != "results"}


class DDGSProvider:
    identity = "ddgs:duckduckgo"

    def search(self, query: str, limit: int, timeout: float) -> list[dict[str, str]]:
        from ddgs import DDGS
        # Exactly one engine; never silently scrape Google through backend=auto.
        try:
            rows = DDGS(timeout=max(1, min(5, timeout))).text(
                query, max_results=limit, backend="duckduckgo", safesearch="moderate")
        except Exception as exc:
            # Installed DDGS uses an exception for a genuinely empty search.
            # Do not conflate that result with timeout/outage, or disclose its
            # possibly query-bearing internal exception text.
            if type(exc).__name__ == "DDGSException" and str(exc).strip() == "No results found.":
                return []
            raise
        return [{"title": row.get("title", ""), "url": row.get("href", ""),
                 "snippet": row.get("body", ""), "provider": self.identity}
                for row in rows if row.get("href")]


class BraveProvider:
    identity = "brave:web"
    endpoint = "https://api.search.brave.com/res/v1/web/search"

    def __init__(self, key: str | None, rights_confirmed: bool):
        self.key = key
        self.rights_confirmed = rights_confirmed

    def search(self, query: str, limit: int, timeout: float) -> list[dict[str, str]]:
        if not self.key:
            raise SearchProviderFailure("missing_credentials")
        if not self.rights_confirmed:
            raise SearchProviderFailure("provider_rights_unconfirmed")
        # Fixed endpoint, no redirects/proxies/cookies or key-bearing query URL.
        with httpx.Client(timeout=min(6, max(0.1, timeout)), follow_redirects=False,
                          trust_env=False) as client:
            with client.stream("GET", self.endpoint, params={"q": query, "count": limit,
                    "safesearch": "moderate", "text_decorations": "false"},
                    headers={"X-Subscription-Token": self.key, "Accept": "application/json"}) as response:
                if response.status_code == 429:
                    try:
                        retry = float(response.headers.get("Retry-After", "5"))
                    except ValueError:
                        retry = 5
                    raise SearchProviderFailure("rate_limited", retry)
                if response.status_code in {401, 403}:
                    raise SearchProviderFailure("provider_unauthorized")
                if response.status_code != 200:
                    raise SearchProviderFailure("provider_unavailable")
                content = bytearray()
                for part in response.iter_bytes():
                    content.extend(part)
                    if len(content) > 262144:
                        raise SearchProviderFailure("provider_response_too_large")
        import json
        try:
            data = json.loads(content)
            rows = data.get("web", {}).get("results", [])
            if not isinstance(rows, list):
                raise ValueError("invalid results")
        except (ValueError, AttributeError, TypeError):
            raise SearchProviderFailure("invalid_provider_response") from None
        results = []
        for row in rows[:limit]:
            if not isinstance(row, dict) or not isinstance(row.get("url"), str):
                continue
            item = {"title": str(row.get("title", "")), "url": row["url"],
                    "snippet": str(row.get("description", "")), "provider": self.identity}
            # Provider metadata is discovery metadata, never page-verified dates.
            if isinstance(row.get("age"), str):
                item["provider_publication_hint"] = row["age"][:80]
            results.append(item)
        return results
