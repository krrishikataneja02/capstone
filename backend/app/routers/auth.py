"""
Auth router — login, /auth/me, admin user management, rate-limited login.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.deps import get_current_user, get_db, require_role
from app.models import User, UserRole
from app.schemas import PaginatedResponse, PasswordChange, Token, UserCreate, UserRead, UserUpdate
from app.security import create_access_token, hash_password, verify_password

router = APIRouter(prefix="/auth", tags=["auth"])

# ---------------------------------------------------------------------------
# Simple in-memory rate limiter for login (per-IP, sliding window)
# ---------------------------------------------------------------------------

_login_attempts: dict[str, list[float]] = {}
_MAX_ATTEMPTS = 10
_WINDOW_SECONDS = 60


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _record_failed_login(request: Request) -> None:
    _login_attempts.setdefault(_client_ip(request), []).append(datetime.now(timezone.utc).timestamp())


def _rate_limit_login(request: Request) -> None:
    """
    Block an IP after _MAX_ATTEMPTS *failed* logins in the window. Successful logins no longer
    count: behind a campus NAT every student shares one IP, so counting them capped the whole
    campus at 10 logins a minute. In-memory and per-process: use Redis if you run >1 worker.
    """
    ip = _client_ip(request)
    now = datetime.now(timezone.utc).timestamp()
    attempts = _login_attempts.setdefault(ip, [])
    # Purge old
    _login_attempts[ip] = [t for t in attempts if now - t < _WINDOW_SECONDS]
    if len(_login_attempts) > 10_000:
        expired_before = now - _WINDOW_SECONDS
        for address, timestamps in list(_login_attempts.items()):
            active = [timestamp for timestamp in timestamps if timestamp >= expired_before]
            if active:
                _login_attempts[address] = active
            else:
                _login_attempts.pop(address, None)
    if len(_login_attempts[ip]) >= _MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="Too many login attempts. Try later.")


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/login", response_model=Token)
def login(
    request: Request,
    form: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
):
    """OAuth2 password flow login. Returns a JWT."""
    _rate_limit_login(request)

    user = db.query(User).filter(User.email == form.username).first()
    if user is None or not verify_password(form.password, user.hashed_password):
        _record_failed_login(request)
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if not user.is_active:
        raise HTTPException(status_code=401, detail="Account is deactivated")

    # Authorization always uses the current database role, never a client-editable JWT claim.
    token = create_access_token({"sub": str(user.id)})
    return Token(access_token=token)


@router.get("/me", response_model=UserRead)
def me(user: User = Depends(get_current_user)):
    """Return the authenticated user's profile."""
    return user


@router.get("/users", response_model=PaginatedResponse)
def list_users(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    user: User = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    """Admin-only: list all users with pagination."""
    total = db.query(User).count()
    items = (
        db.query(User)
        .order_by(User.id)
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return PaginatedResponse(
        items=[UserRead.model_validate(u) for u in items],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("/users", response_model=UserRead, status_code=201)
def create_user(
    body: UserCreate,
    user: User = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    """Admin-only: create a new user."""
    # Validate role
    valid_roles = {r.value for r in UserRole}
    if body.role not in valid_roles:
        raise HTTPException(status_code=422, detail=f"Invalid role. Must be one of {valid_roles}")

    # Check duplicate email
    if db.query(User).filter(User.email == body.email).first():
        raise HTTPException(status_code=409, detail="Email already registered")

    new_user = User(
        email=body.email,
        name=body.name,
        hashed_password=hash_password(body.password),
        role=UserRole(body.role),
        is_active=True,
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    return new_user


@router.post("/change-password", status_code=204)
def change_password(
    body: PasswordChange,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Any signed-in user: replace the temporary password an admin or CSV import issued."""
    if not verify_password(body.current_password, user.hashed_password):
        raise HTTPException(status_code=403, detail="Current password is wrong")
    if body.new_password == body.current_password:
        raise HTTPException(status_code=422, detail="Choose a different password")
    user.hashed_password = hash_password(body.new_password)
    db.commit()


@router.patch("/users/{user_id}", response_model=UserRead)
def update_user(
    user_id: int,
    body: UserUpdate,
    admin: User = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    """Admin-only: rename, change role, or deactivate/reactivate a user."""
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")
    changes = body.model_dump(exclude_unset=True)
    if target.id == admin.id and (changes.get("is_active") is False or changes.get("role", "admin") != "admin"):
        raise HTTPException(status_code=422, detail="You can't deactivate or demote your own account")
    if "role" in changes:
        changes["role"] = UserRole(changes["role"])
    for field, value in changes.items():
        setattr(target, field, value)
    db.commit()
    db.refresh(target)
    return target
