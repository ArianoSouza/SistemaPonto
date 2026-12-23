import asyncio
import os
import threading
from typing import Any

from app.services.biometrics.base import (
    EMBEDDING_DIMENSIONS,
    BiometricError,
    BiometricProvider,
    FaceExtractionResult,
    InvalidImageError,
    LowQualityFaceError,
    MultipleFacesDetectedError,
    NoFaceDetectedError,
    l2_normalize,
)

MIN_FACE_PIXEL_SIZE = 60
MAX_IMAGE_SIDE = 1280


class InsightFaceProvider(BiometricProvider):
    """
    Provedor biometrico local (on-premise) usando InsightFace + ONNX Runtime CPU.
    Modelo configuravel via BIOMETRIC_MODEL_NAME (ex.: buffalo_sc, buffalo_s, buffalo_l).
    Carrega apenas os modulos de deteccao + reconhecimento (512D ArcFace/MobileFaceNet).
    """

    def __init__(
        self,
        *,
        model_name: str = "buffalo_sc",
        model_root: str = "/models/insightface",
        min_det_score: float = 0.55,
    ) -> None:
        self._model_name = model_name.strip() or "buffalo_sc"
        self._model_root = model_root
        self._min_det_score = float(min_det_score)
        self._lock = threading.Lock()
        self._face_app: Any = None

    @property
    def provider_name(self) -> str:
        return "insightface"

    @property
    def model_version(self) -> str:
        return f"insightface:{self._model_name}"

    def _get_face_app(self) -> Any:
        if self._face_app is not None:
            return self._face_app
        with self._lock:
            if self._face_app is not None:
                return self._face_app
            try:
                from insightface.app import FaceAnalysis
            except ImportError as exc:
                raise BiometricError(
                    "Dependencias do InsightFace nao instaladas neste ambiente."
                ) from exc

            os.makedirs(self._model_root, exist_ok=True)
            app = FaceAnalysis(
                name=self._model_name,
                root=self._model_root,
                providers=["CPUExecutionProvider"],
                allowed_modules=["detection", "recognition"],
            )
            app.prepare(ctx_id=-1, det_size=(640, 640))
            self._face_app = app
            return self._face_app

    def _extract_sync(self, image_bytes: bytes) -> FaceExtractionResult:
        try:
            import cv2
            import numpy as np
        except ImportError as exc:
            raise BiometricError("OpenCV/NumPy nao disponiveis para processamento facial.") from exc

        arr = np.frombuffer(image_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None or img.size == 0:
            raise InvalidImageError("Nao foi possivel decodificar a imagem enviada.")

        h, w = img.shape[:2]
        longest = max(h, w)
        if longest > MAX_IMAGE_SIDE:
            scale = MAX_IMAGE_SIDE / float(longest)
            img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)

        app = self._get_face_app()
        faces = app.get(img)

        if not faces:
            raise NoFaceDetectedError(
                "Nenhum rosto detectado. Centralize o rosto em local bem iluminado."
            )
        if len(faces) > 1:
            raise MultipleFacesDetectedError(
                "Mais de um rosto detectado na camera. Apenas uma pessoa deve aparecer no quadro."
            )

        face = faces[0]
        det_score = float(getattr(face, "det_score", 0.0))
        if det_score < self._min_det_score:
            raise LowQualityFaceError(
                "Qualidade insuficiente na deteccao facial. Aproxime-se e melhore a iluminacao."
            )

        bbox = getattr(face, "bbox", None)
        if bbox is not None and len(bbox) >= 4:
            face_w = float(bbox[2] - bbox[0])
            face_h = float(bbox[3] - bbox[1])
            if face_w < MIN_FACE_PIXEL_SIZE or face_h < MIN_FACE_PIXEL_SIZE:
                raise LowQualityFaceError(
                    "Rosto muito distante da camera. Aproxime-se um pouco mais."
                )

        raw_emb = getattr(face, "normed_embedding", None)
        if raw_emb is None:
            raw_emb = getattr(face, "embedding", None)
        if raw_emb is None:
            raise BiometricError("Falha ao extrair vetor biometrico do rosto detectado.")

        vec = [float(x) for x in raw_emb.tolist()]
        if len(vec) != EMBEDDING_DIMENSIONS:
            raise BiometricError(
                f"Dimensao inesperada de embedding ({len(vec)} != {EMBEDDING_DIMENSIONS})."
            )

        return FaceExtractionResult(
            embedding=l2_normalize(vec),
            model_version=self.model_version,
            det_score=det_score,
            face_count=1,
        )

    async def extract_embedding(self, image_bytes: bytes) -> FaceExtractionResult:
        return await asyncio.to_thread(self._extract_sync, image_bytes)
