from app.core.config import settings
from app.services.biometrics.base import BiometricProvider
from app.services.biometrics.cloud_provider import CloudBiometricProvider
from app.services.biometrics.insightface_provider import InsightFaceProvider
from app.services.biometrics.stub_provider import StubBiometricProvider

_provider_instance: BiometricProvider | None = None
_provider_signature: tuple[str, str, str, float] | None = None


def reset_biometric_provider() -> None:
    global _provider_instance, _provider_signature
    _provider_instance = None
    _provider_signature = None


def get_biometric_provider() -> BiometricProvider:
    """
    Retorna singleton do BiometricProvider ativo conforme configuracao do .env.
    Recria automaticamente caso o provedor/modelo mude em runtime (ex.: testes).
    """
    global _provider_instance, _provider_signature

    effective_provider = "stub" if settings.app_env == "test" and settings.biometric_provider == "insightface" else settings.biometric_provider
    signature = (
        effective_provider,
        settings.biometric_model_name,
        settings.biometric_model_root,
        settings.biometric_min_det_score,
    )
    if _provider_instance is not None and _provider_signature == signature:
        return _provider_instance

    if effective_provider == "insightface":
        _provider_instance = InsightFaceProvider(
            model_name=settings.biometric_model_name,
            model_root=settings.biometric_model_root,
            min_det_score=settings.biometric_min_det_score,
        )
    elif effective_provider == "stub":
        _provider_instance = StubBiometricProvider(model_name="v1")
    elif effective_provider == "cloud":
        _provider_instance = CloudBiometricProvider()
    else:
        raise ValueError(f"BIOMETRIC_PROVIDER invalido: {effective_provider}")

    _provider_signature = signature
    return _provider_instance
