import base64
import math
from abc import ABC, abstractmethod
from dataclasses import dataclass

EMBEDDING_DIMENSIONS = 512
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB


class BiometricError(Exception):
    """Erro base da camada de biometria facial."""


class InvalidImageError(BiometricError):
    """Imagem corrompida, vazia ou em formato nao suportado."""


class NoFaceDetectedError(BiometricError):
    """Nenhum rosto detectado na imagem enviada."""


class MultipleFacesDetectedError(BiometricError):
    """Mais de um rosto detectado na mesma imagem."""


class LowQualityFaceError(BiometricError):
    """Rosto muito pequeno, borrado ou com baixa confianca de deteccao."""


@dataclass(frozen=True)
class FaceExtractionResult:
    embedding: list[float]
    model_version: str
    det_score: float
    face_count: int = 1


def l2_normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm <= 0.0:
        raise BiometricError("Vetor biometrico invalido (norma zero).")
    return [float(v / norm) for v in vector]


def cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    if len(vec_a) != len(vec_b):
        raise ValueError("Vetores precisam ter a mesma dimensao.")
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a <= 0.0 or norm_b <= 0.0:
        return 0.0
    return float(dot / (norm_a * norm_b))


def decode_base64_image(raw_b64: str) -> bytes:
    """Decodifica imagem base64 (com ou sem prefixo data:image/...;base64,) validando tamanho."""
    cleaned = raw_b64.strip()
    if not cleaned:
        raise InvalidImageError("Imagem vazia.")
    if "," in cleaned and cleaned.lower().startswith("data:"):
        cleaned = cleaned.split(",", 1)[1].strip()
    try:
        data = base64.b64decode(cleaned, validate=True)
    except Exception as exc:
        raise InvalidImageError("Imagem base64 invalida.") from exc

    if not data:
        raise InvalidImageError("Imagem decodificada esta vazia.")
    if len(data) > MAX_IMAGE_BYTES:
        raise InvalidImageError("Imagem excede o limite maximo permitido (5 MB).")
    return data


class BiometricProvider(ABC):
    """Interface abstrata de extracao facial para permitir troca local <-> nuvem."""

    @property
    @abstractmethod
    def provider_name(self) -> str:
        ...

    @property
    @abstractmethod
    def model_version(self) -> str:
        ...

    @abstractmethod
    async def extract_embedding(self, image_bytes: bytes) -> FaceExtractionResult:
        """Extrai um vetor normalizado de 512 dimensoes a partir dos bytes da imagem."""
        ...
