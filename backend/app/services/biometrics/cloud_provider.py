from app.services.biometrics.base import (
    BiometricError,
    BiometricProvider,
    FaceExtractionResult,
)


class CloudBiometricProvider(BiometricProvider):
    """
    Stub pronto para integracao futura com provedores em nuvem
    (AWS Rekognition / Azure Face API) sem alterar regras de negocio.
    """

    @property
    def provider_name(self) -> str:
        return "cloud"

    @property
    def model_version(self) -> str:
        return "cloud:unconfigured"

    async def extract_embedding(self, image_bytes: bytes) -> FaceExtractionResult:
        raise BiometricError(
            "Provedor biometrico em nuvem ainda nao configurado. "
            "Use BIOMETRIC_PROVIDER=insightface para operacao local."
        )
