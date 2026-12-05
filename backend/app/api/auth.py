"""Sign-in routes and the request guard."""
from __future__ import annotations

import json
from urllib.parse import parse_qs

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from app.services import auth_service as auth

router = APIRouter(prefix="/api/auth", tags=["auth"])

OPEN = ("/api/health", "/api/auth/status", "/api/auth/login", "/api/auth/setup", "/api/auth/logout", "/api/auth/signup")


class Credentials(BaseModel):
    username: str
    password: str
    name: str = ""
    email: str = ""


class NewUser(Credentials):
    role: str = "engineer"


class PasswordChange(BaseModel):
    current: str
    new: str


def _cookie(resp: Response, request: Request, token: str) -> None:
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "") == "https"
    resp.set_cookie(auth.COOKIE, token, max_age=auth.SESSION_DAYS * 86400, httponly=True, samesite="lax",
                    secure=secure, path="/")


def _me(request: Request) -> dict:
    user = auth.user_of(request.cookies.get(auth.COOKIE))
    if not user:
        raise HTTPException(401, "Sign in first.")
    return user


def _admin(request: Request) -> dict:
    user = _me(request)
    if user["role"] != "admin":
        raise HTTPException(403, "Only the administrator can do this.")
    return user


@router.get("/status")
def status(request: Request):
    if not auth.enabled():
        return {"enabled": False, "setupNeeded": False, "signupOpen": False, "user": None}
    return {"enabled": True, "setupNeeded": auth.setup_needed(), "signupOpen": auth.signup_open(),
            "user": auth.user_of(request.cookies.get(auth.COOKIE))}


@router.post("/setup")
def setup(body: Credentials, request: Request, response: Response):
    """Create the administrator account of a fresh installation."""
    try:
        user = auth.create_admin(body.username, body.password, body.name, body.email)
    except auth.AuthError as e:
        raise HTTPException(400, str(e)) from e
    _cookie(response, request, auth.make_token(user["username"]))
    return user


@router.post("/signup")
def signup(body: Credentials, request: Request, response: Response):
    """An engineer registers: the account is theirs, and so are the projects they make with it."""
    try:
        user = auth.sign_up(body.username, body.password, body.name, body.email, request.client.host if request.client else "")
    except auth.AuthError as e:
        raise HTTPException(400, str(e)) from e
    _cookie(response, request, auth.make_token(user["username"]))
    return user


@router.post("/login")
def login(body: Credentials, request: Request, response: Response):
    try:
        user = auth.verify(body.username, body.password, request.client.host if request.client else "")
    except auth.AuthError as e:
        raise HTTPException(401, str(e)) from e
    _cookie(response, request, auth.make_token(user["username"]))
    return user


@router.post("/logout", status_code=204)
def logout(response: Response):
    response.delete_cookie(auth.COOKIE, path="/")


@router.get("/users")
def list_users(request: Request):
    _admin(request)
    return auth.users()


@router.post("/users")
def add_user(body: NewUser, request: Request):
    _admin(request)
    try:
        return auth.add_user(body.username, body.password, body.name, body.role, body.email)
    except auth.AuthError as e:
        raise HTTPException(400, str(e)) from e


@router.delete("/users/{username}", status_code=204)
def remove_user(username: str, request: Request):
    me = _admin(request)
    try:
        auth.remove_user(username, me["username"])
    except auth.AuthError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/password", status_code=204)
def change_password(body: PasswordChange, request: Request):
    me = _me(request)
    try:
        auth.set_password(me["username"], body.current, body.new)
    except auth.AuthError as e:
        raise HTTPException(400, str(e)) from e


class AuthGuard:
    """Every /api call needs a signed-in user, and a project only its owner
    (or the administrator). The web pages themselves stay open."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not auth.enabled():
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        if not path.startswith("/api/") or path in OPEN or scope.get("method") == "OPTIONS":
            return await self.app(scope, receive, send)
        cookies = {}
        for k, v in scope.get("headers", []):
            if k == b"cookie":
                for part in v.decode("latin-1").split(";"):
                    if "=" in part:
                        a, b = part.strip().split("=", 1)
                        cookies[a] = b.strip('"')
        user = auth.user_of(cookies.get(auth.COOKIE))
        if not user:
            return await _reply(send, 401, "Sign in first.")
        ids = [seg for seg in path.split("/") if auth.is_project(seg)]
        ids += [v for vals in parse_qs(scope.get("query_string", b"").decode("latin-1")).values() for v in vals
                if auth.is_project(v)]
        if any(not auth.may_use(user, pid) for pid in ids):
            return await _reply(send, 404, "There is no such project.")
        token = auth.current_user.set(user)
        try:
            await self.app(scope, receive, send)
        finally:
            auth.current_user.reset(token)


async def _reply(send, status: int, detail: str) -> None:
    body = json.dumps({"detail": detail}).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
    await send({"type": "http.response.body", "body": body})
