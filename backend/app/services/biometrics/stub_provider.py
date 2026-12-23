import hashlib
import struct

from app.services.biometrics.base import (
    EMBEDDING_DIMENSIONS,
    BiometricProvider,
    FaceExtractionResult,
    InvalidImageError,
    LowQualityFaceError,
    MultipleFacesDetectedError,
    NoFaceDetectedError,
    l2_normalize,
)


def _deterministic_unit_vector(seed: bytes) -> list[float]:
    values: list[float] = []
    counter = 0
    while len(values) < EMBEDDING_DIMENSIONS:
        digest = hashlib.sha256(seed + counter.to_bytes(4, "big")).digest()
        for idx in range(0, len(digest), 4):
            if len(values) >= EMBEDDING_DIMENSIONS:
                break
            raw_int = struct.unpack(">i", digest[idx : idx + 4])[0]
            values.append(raw_int / 2_147_483_648.0)
        counter += 1
    return l2_normalize(values)


class StubBiometricProvider(BiometricProvider):
    """
    Provedor deterministico leve para testes automatizados (sem pesos ONNX).
    Convencoes de payload para cenarios de teste:
    - b"NO_FACE" -> NoFaceDetectedError
    - b"MULTI_FACE" -> MultipleFacesDetectedError
    - b"LOW_QUALITY" -> LowQualityFaceError
    - b"PERSON:<id>" ou b"PERSON:<id>:<angulo>" -> gera vetor consistente para o mesmo <id>
      com pequena variacao por angulo (~0.95 de similaridade cosseno).
    """

    def __init__(self, model_name: str = "stub-v1") -> None:
        self._model_name = model_name

    @property
    def provider_name(self) -> str:
        return "stub"

    @property
    def model_version(self) -> str:
        return f"stub:{self._model_name}"

    async def extract_embedding(self, image_bytes: bytes) -> FaceExtractionResult:
        if not image_bytes:
            raise InvalidImageError("Imagem vazia.")
        if b"NO_FACE" in image_bytes:
            raise NoFaceDetectedError("Nenhum rosto detectado na imagem.")
        if b"MULTI_FACE" in image_bytes:
            raise MultipleFacesDetectedError("Mais de um rosto detectado na imagem.")
        if b"LOW_QUALITY" in image_bytes:
            raise LowQualityFaceError("Qualidade facial insuficiente.")

        if image_bytes.startswith(b"PERSON:"):
            parts = image_bytes.decode("utf-8", errors="ignore").split(":")
            person_key = parts[1].strip() if len(parts) >= 2 else "unknown"
            angle_key = parts[2].strip() if len(parts) >= 3 else "front"
            base_vec = _deterministic_unit_vector(f"person:{person_key}".encode("utf-8"))
            if angle_key and angle_key != "front":
                noise_vec = _deterministic_unit_vector(
                    f"noise:{person_key}:{angle_key}".encode("utf-8")
                )
                # Combina 95% identidade + 20% variacao angular -> cosseno ~0.97 entre angulos
                blended = [0.95 * b + 0.20 * n for b, n in zip(base_vec, noise_vec)]
                vec = l2_normalize(blended)
            else:
                vec = base_vec
        else:
            vec = _deterministic_unit_vector(image_bytes)

        return FaceExtractionResult(
            embedding=vec,
            model_version=self.model_version,
            det_score=0.99,
            face_count=1,
        )
