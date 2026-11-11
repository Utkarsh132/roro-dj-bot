"""Real ASGI auth and ownership on isolated storage; all credentials synthetic."""
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
import json

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import func, select
from app.main import app, get_current_auth, get_repository, settings
from app.db.models import AuthSessionModel, UserModel, ChatSessionModel, ChatMessageModel, AcceptedChatTurnModel, utc_now
from app.repositories.session_repository import SessionRepository
from app.schemas import AudioAnalysisResponse, AudioMetrics, CreativeRole
from app.services.auth import AuthService, PASSWORD_HASHER, token_digest
from app.services.exceptions import AuthenticationError, SessionConflictError, SessionNotFoundError
from app.services.admission import AdmissionController

PASSWORD = "Synthetic beta password for isolated tests only"
HASHED_PASSWORD = PASSWORD_HASHER.hash(PASSWORD)
ORIGIN = "https://testserver"

@pytest.fixture
def beta(isolated_api_storage, monkeypatch):
    app.dependency_overrides.pop(get_current_auth, None)
    repository = SessionRepository(isolated_api_storage.session_factory)
    app.dependency_overrides[get_repository] = lambda: repository
    monkeypatch.setattr(settings, "model_provider", "fallback")
    monkeypatch.setattr(settings, "auth_cookie_secure", True)
    monkeypatch.setattr(settings, "env", "development")
    service = AuthService(repository.session_factory, settings)
    users = {name: str(uuid4()) for name in ("beta-a", "beta-b")}
    with repository.session_factory() as db, db.begin():
        db.add_all([UserModel(id=user_id, username=name, password_hash=HASHED_PASSWORD)
            for name, user_id in users.items()])
    clients = []
    def client(base_url=ORIGIN, peer="127.0.0.1"):
        created = TestClient(app, base_url=base_url, client=(peer, 50000))
        clients.append(created)
        return created
    yield SimpleNamespace(repository=repository, factory=repository.session_factory, service=service, users=users, client=client)
    for item in clients: item.close()


def sign_in(client, username="beta-a", native=False):
    response = client.post("/api/v1/auth/login", json={"username": username, "password": PASSWORD,
        "client": "native" if native else "web"}, headers={"Origin": ORIGIN})
    assert response.status_code == 200, response.text
    data = response.json()
    headers = {"Authorization": f"Bearer {data['access_token']}"} if native else {"Origin": ORIGIN, "X-CSRF-Token": data["csrf_token"]}
    return data, headers


def chat(client, sid, headers, stream=False, turn=None, message="Spell Eb minor triad."):
    return client.post("/api/v1/chat" + ("/stream" if stream else ""), headers=headers, json={
        "session_id": sid, "role": "musician", "message": message, "web": False, "client_turn_id": turn or str(uuid4())})


def answer(response, streaming):
    return next(e["response"] for e in map(json.loads, response.text.splitlines()) if e["type"] == "done") if streaming else response.json()


def counts(beta, sid):
    with beta.factory() as db:
        return (db.scalar(select(func.count()).select_from(ChatMessageModel).where(ChatMessageModel.session_id == sid)),
            db.scalar(select(func.count()).select_from(AcceptedChatTurnModel).where(AcceptedChatTurnModel.session_id == sid)))


@pytest.mark.parametrize("native", [False, True])
def test_login_identity_credential_storage_and_no_store(beta, native):
    client = beta.client(); data, headers = sign_in(client, native=native)
    assert data["user"] == {"id": beta.users["beta-a"], "username": "beta-a"}
    assert data["expires_at"] and data["token_type"] == ("bearer" if native else None)
    me = client.get("/api/v1/auth/me", headers=headers)
    assert me.status_code == 200 and me.headers["cache-control"] == "no-store"
    assert me.json()["user"] == data["user"] and me.json()["access_token"] is None
    if native:
        assert len(data["access_token"]) == 43 and data["csrf_token"] is None
        token = data["access_token"]
    else:
        assert data["access_token"] is None and len(data["csrf_token"]) == 43
        token = client.cookies.get(settings.auth_cookie_name)
        cookie = next(c for c in client.cookies.jar if c.name == settings.auth_cookie_name)
        assert cookie.secure and cookie._rest["HttpOnly"] is None and cookie._rest["SameSite"] == "strict"
    with beta.factory() as db:
        credential = db.get(AuthSessionModel, token_digest(token)); user = db.get(UserModel, beta.users["beta-a"])
        assert credential.user_id == user.id and credential.token_hash != token
        assert user.password_hash.startswith("$argon2id$") and PASSWORD not in user.password_hash
        assert PASSWORD_HASHER.verify(user.password_hash, PASSWORD)


@pytest.mark.parametrize("username,password", [("beta-a", "wrong-password"), ("missing-beta", PASSWORD), ("beta-a", ""), ("??bad-account??", PASSWORD)])
def test_invalid_login_safe_errors(beta, username, password):
    response = beta.client().post("/api/v1/auth/login", headers={"Origin": ORIGIN}, json={"username": username, "password": password, "client": "web"})
    assert response.status_code in {401, 422} and set(response.json()) == {"detail", "code"}
    assert "password_hash" not in response.text and PASSWORD not in response.text
    if response.status_code == 401: assert response.json() == {"detail": "Invalid account name or password", "code": "auth_required"}
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("method,path,payload", [("GET", "/api/v1/auth/me", None), ("POST", "/api/v1/auth/logout", None),
    ("GET", "/api/v1/sessions", None), ("GET", "/api/v1/sessions/private", None), ("DELETE", "/api/v1/sessions/private", None),
    ("POST", "/api/v1/chat", {"session_id": "private", "message": "hello"}),
    ("POST", "/api/v1/chat/stream", {"session_id": "private", "message": "hello"}), ("POST", "/api/v1/audio/analyze", None)])
def test_missing_auth_before_work_or_stream_headers(beta, monkeypatch, method, path, payload):
    import app.services.chat_orchestrator as module
    provider = AsyncMock(side_effect=AssertionError("Unauthenticated generation")); monkeypatch.setattr(module, "get_provider", provider)
    response = beta.client().request(method, path, json=payload)
    assert response.status_code == 401 and response.json()["code"] == "auth_required"
    assert response.headers["cache-control"] == "no-store" and "application/x-ndjson" not in response.headers.get("content-type", "")
    assert not provider.called and beta.repository.get_session_with_messages("private") is None


@pytest.mark.parametrize("state", ["expired", "revoked", "disabled"])
@pytest.mark.parametrize("native", [False, True])
def test_expired_revoked_disabled_auth(beta, state, native):
    client = beta.client(); data, headers = sign_in(client, native=native)
    token = data["access_token"] if native else client.cookies.get(settings.auth_cookie_name)
    with beta.factory() as db, db.begin():
        row = db.get(AuthSessionModel, token_digest(token))
        if state == "expired": row.expires_at = utc_now() - timedelta(seconds=1)
        elif state == "revoked": row.revoked_at = utc_now()
        else: db.get(UserModel, beta.users["beta-a"]).disabled = True
    for path in ("/api/v1/auth/me", "/api/v1/sessions"):
        response = client.get(path, headers=headers)
        assert response.status_code == 401 and response.json()["code"] == "auth_required"
    assert chat(client, "denied-identity", headers).status_code == 401
    assert beta.repository.get_session_with_messages("denied-identity") is None


@pytest.mark.parametrize("native", [False, True])
def test_logout_revokes_and_preserves_history(beta, native):
    client = beta.client(); _, headers = sign_in(client, native=native)
    assert chat(client, "logout-history", headers).status_code == 200
    before = beta.repository.get_session_with_messages("logout-history")
    response = client.post("/api/v1/auth/logout", headers=headers)
    assert response.status_code == 200 and response.json() == {"logged_out": True}
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 401
    assert chat(client, "logout-history", headers).status_code == 401
    assert beta.repository.get_session_with_messages("logout-history") == before
    _, fresh = sign_in(client, native=native)
    assert client.get("/api/v1/sessions/logout-history", headers=fresh).json() == {
        "profile": before["profile"], "messages": before["messages"]}


@pytest.mark.parametrize("kind", ["web_as_bearer", "native_as_cookie", "bad_scheme", "invalid_bearer"])
def test_client_transport_binding(beta, kind):
    client = beta.client(); _, _ = sign_in(client); web_token = client.cookies.get(settings.auth_cookie_name)
    native, _ = sign_in(client, native=True); headers = {}
    if kind == "web_as_bearer": headers["Authorization"] = f"Bearer {web_token}"
    elif kind == "native_as_cookie":
        client.cookies.clear(); client.cookies.set(settings.auth_cookie_name, native["access_token"], domain="testserver.local", path="/")
    elif kind == "bad_scheme": headers["Authorization"] = f"Basic {native['access_token']}"
    else: headers["Authorization"] = "Bearer " + "z" * 43
    response = client.get("/api/v1/auth/me", headers=headers)
    assert response.status_code == 401 and "token_hash" not in response.text and web_token not in response.text


@pytest.mark.parametrize("mutation", ["missing_csrf", "wrong_csrf", "missing_origin", "foreign_origin"])
@pytest.mark.parametrize("path", ["/api/v1/chat", "/api/v1/chat/stream", "/api/v1/auth/logout", "/api/v1/sessions/csrf-owned"])
def test_cookie_mutations_csrf_and_origin(beta, mutation, path):
    client = beta.client(); _, headers = sign_in(client)
    assert chat(client, "csrf-owned", headers).status_code == 200
    before = beta.repository.get_session_with_messages("csrf-owned"); bad = dict(headers)
    if mutation == "missing_csrf": bad.pop("X-CSRF-Token")
    elif mutation == "wrong_csrf": bad["X-CSRF-Token"] = "not-the-token"
    elif mutation == "missing_origin": bad.pop("Origin")
    else: bad["Origin"] = "https://untrusted.example"
    response = client.delete(path, headers=bad) if "/sessions/" in path else client.post(path, headers=bad,
        json={"session_id": "csrf-owned", "message": "hello"} if "/chat" in path else None)
    assert response.status_code == 403
    if "csrf" in mutation: assert response.json()["code"] == "csrf_failed"
    assert "application/x-ndjson" not in response.headers.get("content-type", "")
    assert beta.repository.get_session_with_messages("csrf-owned") == before
    assert client.get("/api/v1/auth/me").status_code == 200


def test_native_mutations_without_cookie_csrf(beta):
    client = beta.client(); _, headers = sign_in(client, native=True)
    assert chat(client, "native-no-csrf", headers).status_code == 200
    assert len(client.get("/api/v1/sessions/native-no-csrf", headers=headers).json()["messages"]) == 2


@pytest.mark.parametrize("origin", [None, "https://untrusted.example"])
def test_web_login_requires_origin(beta, origin):
    response = beta.client().post("/api/v1/auth/login", headers={} if origin is None else {"Origin": origin},
        json={"username": "beta-a", "password": PASSWORD, "client": "web"})
    assert response.status_code == 403 and PASSWORD not in response.text


@pytest.mark.parametrize("url,secure,env,peer,expected", [
    ("http://127.0.0.1", False, "development", "127.0.0.1", 200), ("http://localhost", False, "development", "127.0.0.1", 200),
    ("http://127.0.0.1", True, "development", "127.0.0.1", 403), ("http://127.0.0.1", False, "production", "127.0.0.1", 403),
    ("http://192.168.1.4", False, "development", "127.0.0.1", 403), ("http://127.0.0.1", False, "development", "192.168.1.4", 403)])
def test_http_exception_requires_explicit_loopback(beta, monkeypatch, url, secure, env, peer, expected):
    monkeypatch.setattr(settings, "auth_cookie_secure", secure); monkeypatch.setattr(settings, "env", env)
    response = beta.client(base_url=url, peer=peer).post("/api/v1/auth/login", headers={"Origin": url, "X-Forwarded-Proto": "https"},
        json={"username": "beta-a", "password": PASSWORD, "client": "web"})
    assert response.status_code == expected
    if expected == 200: assert "Secure" not in response.headers["set-cookie"]
    else: assert response.json()["detail"] == "Use the configured trusted HTTPS API"


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("target", ["foreign", "legacy"])
def test_foreign_legacy_get_delete_chat_replay_preflight(beta, monkeypatch, stream, target):
    a = beta.client(); _, ah = sign_in(a, native=True); b = beta.client(); _, bh = sign_in(b, "beta-b", native=True)
    sid = "owner-a-private" if target == "foreign" else "unowned-legacy"; turn = str(uuid4())
    if target == "foreign": assert chat(a, sid, ah, turn=turn).status_code == 200
    else:
        runtime, version = beta.repository.load_runtime(sid, CreativeRole.MUSICIAN)
        beta.repository.save_turn(sid, runtime, "Legacy private question", "Legacy private answer", version)
    before = beta.repository.get_session_with_messages(sid)
    import app.services.chat_orchestrator as module
    provider = AsyncMock(side_effect=AssertionError("Foreign work started")); monkeypatch.setattr(module, "get_provider", provider)
    expected = {"detail": "Session not found", "code": "session_not_found"}
    for response in (b.get(f"/api/v1/sessions/{sid}", headers=bh), b.delete(f"/api/v1/sessions/{sid}", headers=bh),
        chat(b, sid, bh, stream=stream, turn=turn), chat(b, sid, bh, stream=stream, turn=turn, message="Changed private replay payload")):
        assert response.status_code == 404 and response.json() == expected
        assert "application/x-ndjson" not in response.headers.get("content-type", "") and response.headers["cache-control"] == "no-store"
        assert "private answer" not in response.text
    assert b.get("/api/v1/sessions/absent-id", headers=bh).json() == expected
    assert b.get("/api/v1/sessions", headers=bh).json() == {"sessions": []}
    assert beta.repository.get_session_with_messages(sid) == before and not provider.called


@pytest.mark.parametrize("first_stream,second_stream", [(False,False),(False,True),(True,False),(True,True)])
def test_shared_identity_cross_client_restore_idempotency(beta, first_stream, second_stream):
    web = beta.client(); wd, wh = sign_in(web); native = beta.client(); nd, nh = sign_in(native, native=True)
    assert wd["user"] == nd["user"]
    sid = "shared-authenticated-turn"; turn = str(uuid4())
    first = chat(web, sid, wh, stream=first_stream, turn=turn); second = chat(native, sid, nh, stream=second_stream, turn=turn)
    assert first.status_code == second.status_code == 200
    initial = answer(first, first_stream); replay = answer(second, second_stream)
    for field in ("reply", "sources", "tool_evidence", "quality", "profile"): assert replay[field] == initial[field]
    assert replay["performance"]["idempotency_replay"] == 1 and counts(beta, sid) == (2, 1)
    assert web.get(f"/api/v1/sessions/{sid}").json() == native.get(f"/api/v1/sessions/{sid}", headers=nh).json()
    listing = native.get("/api/v1/sessions", headers=nh).json()["sessions"]
    assert len(listing) == 1 and listing[0]["id"] == sid and listing[0]["message_count"] == 2
    changed = chat(native, sid, nh, stream=second_stream, turn=turn, message="Different payload")
    if second_stream: assert json.loads(changed.text.splitlines()[-1])["code"] == "session_conflict"
    else: assert changed.status_code == 409
    assert counts(beta, sid) == (2, 1)


def test_new_session_owner_is_validated_identity(beta):
    client = beta.client(); _, headers = sign_in(client, "beta-b", native=True)
    response = client.post("/api/v1/chat", headers=headers, json={"session_id": "spoofed-owner", "message": "Spell D minor triad.",
        "web": False, "user_id": beta.users["beta-a"], "owner_id": beta.users["beta-a"]})
    assert response.status_code == 200
    with beta.factory() as db: assert db.get(ChatSessionModel, "spoofed-owner").owner_id == beta.users["beta-b"]
    a = beta.client(); _, ah = sign_in(a, native=True)
    assert a.get("/api/v1/sessions/spoofed-owner", headers=ah).status_code == 404


def test_same_turn_key_is_separate_in_distinct_owner_conversations(beta):
    a = beta.client(); _, ah = sign_in(a, native=True)
    b = beta.client(); _, bh = sign_in(b, "beta-b", native=True)
    turn = str(uuid4())
    ar = chat(a, "distinct-owner-a", ah, turn=turn, message="Spell D minor triad.")
    br = chat(b, "distinct-owner-b", bh, turn=turn, message="Spell Eb minor triad.")
    assert ar.status_code == br.status_code == 200
    assert ar.json()["reply"] != br.json()["reply"]
    assert counts(beta, "distinct-owner-a") == counts(beta, "distinct-owner-b") == (2, 1)
    assert a.get("/api/v1/sessions/distinct-owner-b", headers=ah).status_code == 404


def test_colliding_session_creation_has_one_owner_and_safe_loser(beta):
    ac, _ = beta.service.login("beta-a", PASSWORD, "native")
    bc, _ = beta.service.login("beta-b", PASSWORD, "native")
    barrier = Barrier(2)
    def create(context):
        barrier.wait()
        try:
            beta.repository.scoped(context).load_runtime("concurrent-collision", CreativeRole.DJ)
            return context.user_id
        except SessionNotFoundError:
            return None
    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(create, (ac, bc)))
    assert results.count(None) == 1
    with beta.factory() as db:
        assert db.get(ChatSessionModel, "concurrent-collision").owner_id == next(value for value in results if value)
    assert counts(beta, "concurrent-collision") == (0, 0)


def test_sources_and_tool_evidence_restore_identically_cross_client(beta, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("[KB1] Synthetic practice fixture", [
        {"kind": "knowledge", "marker": "[KB1]", "title": "Synthetic practice fixture", "url": None}])))
    class Provider:
        name = "source-fixture"
        metrics = {}
        async def complete(self, *_): return "Practice slowly, then compare the next take [KB1]."
    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    web = beta.client(); _, wh = sign_in(web)
    native = beta.client(); _, nh = sign_in(native, native=True)
    response = chat(web, "shared-source-evidence", wh, message="Spell Eb minor triad and explain one practice idea.")
    assert response.status_code == 200
    accepted = response.json()
    assert accepted["sources"] and accepted["tool_evidence"]
    restored = native.get("/api/v1/sessions/shared-source-evidence", headers=nh).json()["messages"][-1]
    assert restored["content"] == accepted["reply"]
    assert restored["sources"] == accepted["sources"] and restored["tool_evidence"] == accepted["tool_evidence"]


def test_listing_owner_pagination_no_automatic_legacy_claim(beta):
    ac, _ = beta.service.login("beta-a", PASSWORD, "native"); bc, _ = beta.service.login("beta-b", PASSWORD, "native")
    ar = beta.repository.scoped(ac); br = beta.repository.scoped(bc)
    for index in range(5): ar.get_or_create_session(f"a-{index}", CreativeRole.DJ)
    for index in range(2): br.get_or_create_session(f"b-{index}", CreativeRole.PRODUCER)
    beta.repository.get_or_create_session("never-claim-by-id", CreativeRole.SINGER)
    client = beta.client(); _, headers = sign_in(client, native=True)
    first = client.get("/api/v1/sessions?limit=2&offset=0", headers=headers).json()["sessions"]
    page = client.get("/api/v1/sessions?limit=2&offset=2", headers=headers).json()["sessions"]
    assert len(first) == len(page) == 2 and {x["id"] for x in first}.isdisjoint({x["id"] for x in page})
    assert all(x["id"].startswith("a-") for x in first + page)
    assert client.get("/api/v1/sessions?limit=51", headers=headers).status_code == 422
    assert client.get("/api/v1/sessions?offset=-1", headers=headers).status_code == 422
    assert chat(client, "never-claim-by-id", headers).status_code == 404
    with beta.factory() as db: assert db.get(ChatSessionModel, "never-claim-by-id").owner_id is None


@pytest.mark.parametrize("action", ["get", "create", "runtime", "authorize", "update", "add", "delete", "replay", "save"])
def test_scoped_repository_denies_foreign_unowned_reads_and_writes(beta, action):
    ac, _ = beta.service.login("beta-a", PASSWORD, "native"); bc, _ = beta.service.login("beta-b", PASSWORD, "native")
    ar = beta.repository.scoped(ac); br = beta.repository.scoped(bc)
    runtime, version = ar.load_runtime("repository-a", CreativeRole.DJ); profile = runtime.profile.model_dump(mode="json")
    beta.repository.get_or_create_session("repository-legacy", CreativeRole.DJ)
    for sid in ("repository-a", "repository-legacy"):
        operations = {"get": lambda: br.get_session_with_messages(sid), "create": lambda: br.get_or_create_session(sid, CreativeRole.DJ),
            "runtime": lambda: br.load_runtime(sid, CreativeRole.DJ), "authorize": lambda: br.authorize_session(sid, allow_new=True),
            "update": lambda: br.update_profile(sid, profile), "add": lambda: br.add_message(sid, "user", "injected"),
            "delete": lambda: br.delete_session(sid), "replay": lambda: br.get_accepted_turn(sid, str(uuid4()), "f" * 64),
            "save": lambda: br.save_turn(sid, runtime, "injected", "leak", version)}
        before = beta.repository.get_session_with_messages(sid)
        with pytest.raises(SessionNotFoundError): operations[action]()
        assert beta.repository.get_session_with_messages(sid) == before


@pytest.mark.parametrize("change", ["revoke", "expire", "disable", "owner", "version"])
def test_save_rechecks_auth_ownership_version_at_commit(beta, change):
    context, _ = beta.service.login("beta-a", PASSWORD, "native"); scoped = beta.repository.scoped(context)
    runtime, version = scoped.load_runtime("save-boundary", CreativeRole.DJ)
    with beta.factory() as db, db.begin():
        if change == "revoke": db.get(AuthSessionModel, context.token_hash).revoked_at = utc_now()
        elif change == "expire": db.get(AuthSessionModel, context.token_hash).expires_at = utc_now() - timedelta(seconds=1)
        elif change == "disable": db.get(UserModel, context.user_id).disabled = True
        elif change == "owner": db.get(ChatSessionModel, "save-boundary").owner_id = beta.users["beta-b"]
        else: db.get(ChatSessionModel, "save-boundary").version += 1
    expected = SessionNotFoundError if change == "owner" else SessionConflictError if change == "version" else AuthenticationError
    with pytest.raises(expected): scoped.save_turn("save-boundary", runtime, "private draft", "private answer", version)
    assert counts(beta, "save-boundary") == (0, 0)
    with beta.factory() as db: assert db.get(ChatSessionModel, "save-boundary").version == (1 if change == "version" else 0)


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("change", ["revoke", "expire"])
def test_inflight_expiry_revocation_blocks_buffered_text_and_save(beta, monkeypatch, stream, change):
    client = beta.client(); data, headers = sign_in(client, native=True); context = beta.service.authenticate(data["access_token"])
    import app.services.chat_orchestrator as module
    class Provider:
        name = "auth-boundary-fixture"
        metrics = {}
        async def complete(self, *_):
            with beta.factory() as db, db.begin():
                row = db.get(AuthSessionModel, context.token_hash)
                if change == "revoke": row.revoked_at = utc_now()
                else: row.expires_at = utc_now() - timedelta(seconds=1)
            return "Midnight Glass\nFading Signals"
    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    response = chat(client, "inflight-boundary", headers, stream=stream, message="Give exactly two titles, each two words. Titles only.")
    if stream:
        assert response.status_code == 200
        events = list(map(json.loads, response.text.splitlines()))
        assert events[-1] == {"type": "error", "code": "auth_expired", "message": "Sign in again to continue"}
        assert not any(e["type"] in {"delta", "done"} for e in events)
    else: assert response.status_code == 401 and response.json()["code"] == "auth_required"
    assert counts(beta, "inflight-boundary") == (0, 0) and app.state.admission.capacity()["active"] == 0


def test_password_reset_race_blocks_old_verified_login(beta, monkeypatch):
    import app.services.auth as module
    original = module.PASSWORD_HASHER; replacement = original.hash("Replacement synthetic password for fixture")
    def verify(encoded, password):
        result = original.verify(encoded, password)
        with beta.factory() as db, db.begin(): db.get(UserModel, beta.users["beta-a"]).password_hash = replacement
        return result
    monkeypatch.setattr(module, "PASSWORD_HASHER", SimpleNamespace(verify=verify, check_needs_rehash=original.check_needs_rehash, hash=original.hash))
    response = beta.client().post("/api/v1/auth/login", headers={"Origin": ORIGIN}, json={"username": "beta-a", "password": PASSWORD, "client": "web"})
    assert response.status_code == 401
    with beta.factory() as db:
        assert db.scalar(select(func.count()).select_from(AuthSessionModel).where(AuthSessionModel.user_id == beta.users["beta-a"])) == 0


def test_inflight_upload_revocation_does_not_return_private_analysis(beta, monkeypatch):
    import app.main as module
    client = beta.client(); data, headers = sign_in(client, native=True)
    context = beta.service.authenticate(data["access_token"])
    async def analyze(*_):
        beta.service.revoke(context)
        return AudioAnalysisResponse(filename="synthetic.wav", metrics=AudioMetrics(
            duration_seconds=1, sample_rate_hz=22050, bpm=None, key_estimate=None,
            rms_dbfs=-18, peak_dbfs=-6, clipping_percent=0, silence_percent=0,
            spectral_centroid_hz=None), warnings=[], suggestions=[])
    monkeypatch.setattr(module, "analyze_audio_isolated", analyze)
    response = client.post("/api/v1/audio/analyze", headers=headers,
        files={"file": ("synthetic.wav", b"synthetic-analysis-fixture", "audio/wav")})
    assert response.status_code == 401 and response.json()["code"] == "auth_required"
    assert "metrics" not in response.text and app.state.admission.capacity()["active"] == 0


def test_logout_revokes_only_current_credential_without_hitting_read_quota(beta):
    web = beta.client(); _, wh = sign_in(web)
    native = beta.client(); _, nh = sign_in(native, native=True)
    for _ in range(settings.user_requests_per_minute):
        assert web.get("/api/v1/auth/me").status_code == 200
    assert web.get("/api/v1/auth/me").status_code == 429
    assert web.post("/api/v1/auth/logout", headers=wh).status_code == 200
    assert web.get("/api/v1/auth/me").status_code == 401
    # The native credential still authenticates; the shared user's exhausted
    # request quota is independent of credential-specific revocation.
    assert native.get("/api/v1/auth/me", headers=nh).status_code == 429
    assert native.post("/api/v1/auth/logout", headers=nh).status_code == 200


@pytest.mark.parametrize("stream", [False, True])
def test_denied_private_chat_consumes_user_rate_without_model_admission(beta, monkeypatch, stream):
    monkeypatch.setattr(settings, "user_requests_per_minute", 2)
    app.state.admission = AdmissionController(settings)
    owner = beta.client(); owner_data, owner_headers = sign_in(owner, native=True)
    outsider = beta.client(); _, outsider_headers = sign_in(outsider, "beta-b", native=True)
    owner_context = beta.service.authenticate(owner_data["access_token"])
    beta.repository.scoped(owner_context).get_or_create_session("rate-protected-private", CreativeRole.DJ)
    admission = Mock(side_effect=AssertionError("Denied ownership must never reserve model capacity"))
    monkeypatch.setattr(app.state.admission, "acquire", admission)
    import app.services.chat_orchestrator as module
    provider = Mock(side_effect=AssertionError("Denied ownership must never select a provider"))
    monkeypatch.setattr(module, "get_provider", provider)
    before = beta.repository.get_session_with_messages("rate-protected-private")
    for _ in range(2):
        response = chat(outsider, "rate-protected-private", outsider_headers, stream=stream)
        assert response.status_code == 404 and response.json()["code"] == "session_not_found"
    limited = chat(outsider, "rate-protected-private", outsider_headers, stream=stream)
    assert limited.status_code == 429 and limited.json()["code"] == "rate_limited"
    assert int(limited.headers["retry-after"]) > 0
    assert "application/x-ndjson" not in limited.headers.get("content-type", "")
    assert outsider.get("/api/v1/auth/me", headers=outsider_headers).status_code == 429
    assert owner.get("/api/v1/auth/me", headers=owner_headers).status_code == 200
    assert not admission.called and not provider.called
    assert app.state.admission.capacity()["active"] == 0
    assert beta.repository.get_session_with_messages("rate-protected-private") == before


def test_invalid_uploads_consume_user_rate_before_analysis_admission(beta, monkeypatch):
    monkeypatch.setattr(settings, "user_requests_per_minute", 2)
    app.state.admission = AdmissionController(settings)
    client = beta.client(); _, headers = sign_in(client, native=True)
    admission = Mock(side_effect=AssertionError("Invalid media must not reserve capacity"))
    monkeypatch.setattr(app.state.admission, "acquire", admission)
    import app.main as module
    analysis = AsyncMock(side_effect=AssertionError("Invalid media must not be analyzed"))
    monkeypatch.setattr(module, "analyze_audio_isolated", analysis)
    for _ in range(2):
        response = client.post("/api/v1/audio/analyze", headers=headers,
            files={"file": ("synthetic.txt", b"invalid-media-fixture", "text/plain")})
        assert response.status_code == 400
    limited = client.post("/api/v1/audio/analyze", headers=headers,
        files={"file": ("synthetic.txt", b"invalid-media-fixture", "text/plain")})
    assert limited.status_code == 429 and limited.json()["code"] == "rate_limited"
    assert int(limited.headers["retry-after"]) > 0
    assert not admission.called and not analysis.called
    assert app.state.admission.capacity()["active"] == 0
