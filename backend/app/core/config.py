from functools import lru_cache
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # App
    app_name: str = "Sistema de Controle de Ponto"
    app_env: Literal["development", "staging", "production", "test"] = "development"
    debug: bool = False
    timezone: str = "America/Sao_Paulo"
    cors_origins: str = "http://localhost:5173,http://localhost:3000"

    # Database
    database_url: str = "postgresql+asyncpg://ponto:ponto_dev_password_change_me@postgres:5432/ponto"
    database_url_test: str = "postgresql+asyncpg://ponto:ponto_dev_password_change_me@postgres:5432/ponto_test"

    # JWT & Cookies
    jwt_secret_key: str = "dev-only-super-secret-key-change-in-production-min-32-chars-9f8e7d6c5b4a"
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = 15
    jwt_refresh_token_expire_days: int = 7
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    cookie_domain: str | None = None
    refresh_cookie_name: str = "ponto_refresh_token"

    # Rate Limiting
    rate_limit_enabled: bool = True
    rate_limit_login: str = "10/minute"
    rate_limit_pin_punch: str = "5/minute"
    rate_limit_facial_punch: str = "15/minute"

    # Seed ADM_MASTER
    seed_master_email: str = "master@ponto.com.br"
    seed_master_password: str = "ChangeMeMaster123!"
    seed_master_name: str = "Administrador Master"

    # Biometrics
    biometric_provider: Literal["stub", "insightface", "cloud"] = "insightface"
    biometric_model_name: str = "buffalo_sc"
    biometric_model_root: str = "/models/insightface"
    biometric_match_threshold: float = 0.65
    biometric_min_separation_margin: float = 0.05
    biometric_enroll_consistency_threshold: float = 0.45
    biometric_min_det_score: float = 0.55

    # S3 / MinIO
    s3_endpoint_url: str | None = None
    s3_access_key: str | None = None
    s3_secret_key: str | None = None
    s3_bucket_name: str = "ponto-evidences"
    s3_region: str = "us-east-1"

    @field_validator("cookie_domain", mode="before")
    @classmethod
    def empty_str_to_none(cls, value: str | None) -> str | None:
        if isinstance(value, str) and value.strip() == "":
            return None
        return value

    @field_validator("jwt_secret_key")
    @classmethod
    def validate_secret_length(cls, value: str) -> str:
        if len(value) < 32:
            raise ValueError("JWT_SECRET_KEY deve ter pelo menos 32 caracteres.")
        return value

    def assert_production_hardening(self) -> None:
        if self.app_env == "production":
            if "dev-only" in self.jwt_secret_key or len(self.jwt_secret_key) < 48:
                raise RuntimeError(
                    "Em producao, configure uma JWT_SECRET_KEY forte (minimo 48 chars) no .env."
                )
            if not self.cookie_secure:
                raise RuntimeError("Em producao, COOKIE_SECURE deve ser true (HTTPS obrigatorio).")
            if self.debug:
                raise RuntimeError("Em producao, DEBUG deve ser false.")

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
