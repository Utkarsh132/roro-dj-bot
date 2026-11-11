"""Authentication transport boundaries shared by web and native clients."""
import asyncio
import ipaddress
import secrets
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.services.auth import AuthContext, AuthService, LoginRequest
from app.services.exceptions import AuthenticationError, RequestVerificationError
from app.repositories.dependencies import get_repository
from app.services.request_timing import timing_stage

router = APIRouter(prefix="/api/v1/auth", tags=["authentication"])


def get_auth_service(repository=Depends(get_repository)):
    # Imported lazily so route/dependency definitions do not create an app cycle.
    from app.main import settings
    return AuthService(repository.session_factory, settings)


def secure_transport(request: Request):
    from app.main import settings
    if request.url.scheme == "https":
        return
    host = request.url.hostname
    try:
        peer_loopback = ipaddress.ip_address(request.client.host).is_loopback
    except (ValueError, AttributeError):
        peer_loopback = False
    if (settings.env == "development" and not settings.auth_cookie_secure
            and host in {"localhost", "127.0.0.1", "::1"} and peer_loopback):
        return
    raise HTTPException(403, detail="Use the configured trusted HTTPS API")


def require_origin(request: Request, *, required=False):
    from app.main import settings
    origin = request.headers.get("origin")
    own = f"{request.url.scheme}://{request.url.netloc}"
    if (required and not origin) or (origin and origin not in {*settings.allowed_origins, own}):
        raise HTTPException(403, detail="Request origin is not allowed")


async def get_current_auth(request: Request, service=Depends(get_auth_service)) -> AuthContext:
    with timing_stage("authentication"):
        from app.main import settings
        secure_transport(request)
        service.authorize_copilot("website")
        if request.headers.get("x-roro-bridge-assertion") or request.headers.get("x-roro-bridge-signature"):
            from app.services.website_bridge import WebsiteBridge
            if request.headers.get("authorization") or request.cookies.get(settings.auth_cookie_name):
                raise AuthenticationError("Authentication required")
            clients = getattr(request.app.state, "service_http", None)
            bridge = WebsiteBridge(service.factory, settings,
                                   **({"client_scope": clients.website} if clients is not None else {}))
            return await asyncio.to_thread(bridge.authenticate, request)
        header = request.headers.get("authorization")
        if header:
            scheme, _, token = header.partition(" ")
            if scheme.casefold() != "bearer":
                raise AuthenticationError("Authentication required")
            context = await asyncio.to_thread(service.authenticate, token)
            if context.client != "native":
                raise AuthenticationError("Authentication required")
        else:
            context = await asyncio.to_thread(service.authenticate, request.cookies.get(settings.auth_cookie_name, ""))
            if context.client != "web":
                raise AuthenticationError("Authentication required")
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                require_origin(request, required=True)
                supplied = request.headers.get("x-csrf-token", "")
                if not context.csrf_token or not secrets.compare_digest(context.csrf_token, supplied):
                    raise RequestVerificationError("Request verification failed")
        return context


@router.post("/login")
async def login(body: LoginRequest, request: Request, response: Response,
                service=Depends(get_auth_service)):
    from app.main import settings
    secure_transport(request)
    require_origin(request, required=body.client == "web")
    request.app.state.admission.consume_login(request.client.host if request.client else "unknown")
    async with request.app.state.admission.acquire_login() as permit:
        context, token = await permit.run_hash(service.login, body.username,
            body.password.get_secret_value(), body.client)
    if body.client == "web":
        response.set_cookie(settings.auth_cookie_name, token,
            max_age=settings.auth_session_hours * 3600, httponly=True,
            secure=settings.auth_cookie_secure, samesite="strict", path="/")
    response.headers["Cache-Control"] = "no-store"
    return service.public(context, token)


@router.get("/me")
async def me(request: Request, response: Response, context=Depends(get_current_auth)):
    await request.app.state.admission.consume_rate_async(context.user_id)
    response.headers["Cache-Control"] = "no-store"
    return AuthService.public(context)


@router.post("/logout")
async def logout(response: Response, context=Depends(get_current_auth), service=Depends(get_auth_service)):
    from app.main import settings
    if context.client == "website":
        raise HTTPException(409, detail="Sign out through your website account")
    await asyncio.to_thread(service.revoke, context)
    response.delete_cookie(settings.auth_cookie_name, path="/", secure=settings.auth_cookie_secure,
                           httponly=True, samesite="strict")
    response.headers["Cache-Control"] = "no-store"
    return {"logged_out": True}
