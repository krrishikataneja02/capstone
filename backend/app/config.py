"""
Application configuration via environment variables (Pydantic Settings).
"""

import logging
import secrets
from datetime import datetime, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings

# Kept only so a .env that still holds the old published value is rejected in prod.
_DEVELOPMENT_SECRET = "development-only-secret-change-before-production"


class Settings(BaseSettings):
    # Environment
    ENV: Literal["dev", "prod"] = "dev"

    # Database
    DATABASE_URL: str = "mysql+pymysql://localhost/digital_twin?charset=utf8mb4"

    # JWT
    SECRET_KEY: str | None = None
    JWT_ALGORITHM: Literal["HS256", "HS384", "HS512"] = "HS256"
    JWT_EXPIRATION_MINUTES: int = Field(default=60, gt=0)

    # Redis
    REDIS_URL: str | None = None

    # CORS
    # 3000 = a separate Next.js dashboard, 3001 = the upes-twin 3D site (it normally reaches
    # the API through its own /backend proxy, so CORS only matters for direct calls).
    CORS_ORIGINS: str = "http://localhost:3000,http://localhost:3001"

    # Simulator
    SIMULATOR_ENABLED: bool = False
    SIMULATOR_INTERVAL_SECONDS: int = 10

    # Timezone for campus-local time (data generators, timetable matching)
    CAMPUS_TIMEZONE: str = "Asia/Kolkata"

    model_config = {"env_file": ".env", "env_ignore_empty": True, "extra": "ignore"}

    @model_validator(mode="after")
    def validate_security_settings(self) -> "Settings":
        secret = (self.SECRET_KEY or "").strip()
        if not secret:
            if self.ENV == "prod":
                raise ValueError("Production requires a non-empty SECRET_KEY")
            # Never fall back to a constant: a secret that is published in the repo lets anyone
            # forge an admin token. A random per-process key just means dev logins reset on restart.
            self.SECRET_KEY = secrets.token_urlsafe(48)
            secret = self.SECRET_KEY
            logging.getLogger("digital_twin").warning(
                "SECRET_KEY not set: using a random key for this run (logins reset on restart)"
            )

        if self.ENV == "prod":
            if (
                len(secret) < 32
                or len(set(secret)) < 16
                or secret == _DEVELOPMENT_SECRET
                or "change-me" in secret.lower()
                or "replace-with" in secret.lower()
                or "development-only" in secret.lower()
            ):
                raise ValueError("Production requires a unique SECRET_KEY of at least 32 characters")

        origins = [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]
        if not origins or "*" in origins:
            if self.ENV == "prod":
                raise ValueError("Production requires explicit CORS_ORIGINS; wildcard origins are forbidden")
            self.CORS_ORIGINS = ",".join(origins) if origins else "http://localhost:3000"

        try:
            ZoneInfo(self.CAMPUS_TIMEZONE)
        except Exception as exc:  # ZoneInfoNotFoundError, or tzdata missing on Windows
            raise ValueError(f"Unknown CAMPUS_TIMEZONE {self.CAMPUS_TIMEZONE!r} (pip install tzdata)") from exc

        return self


settings = Settings()


def campus_tz() -> ZoneInfo:
    return ZoneInfo(settings.CAMPUS_TIMEZONE)


def to_campus_local(ts_utc_naive: datetime) -> datetime:
    """Stored timestamps are naive UTC. Timetables and daily patterns run on campus time."""
    return ts_utc_naive.replace(tzinfo=timezone.utc).astimezone(campus_tz()).replace(tzinfo=None)
