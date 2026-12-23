import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { Camera, CheckCircle2, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

type LivenessChallenge = 'BLINK' | 'TURN_HEAD';

interface FaceCameraLivenessProps {
  mode: 'liveness' | 'enroll';
  disabled?: boolean;
  busy?: boolean;
  onCaptureSingle?: (imageBase64: string) => void;
  onCaptureEnroll?: (imagesBase64: string[]) => void;
}

const ENROLL_STEPS = [
  { key: 'front', title: '1/3 • De frente', hint: 'Mantenha o rosto centralizado olhando para a câmera' },
  { key: 'left', title: '2/3 • Esquerda', hint: 'Vire levemente o rosto para a esquerda' },
  { key: 'right', title: '3/3 • Direita', hint: 'Vire levemente o rosto para a direita' },
] as const;

let cachedLandmarkerPromise: Promise<FaceLandmarker | null> | null = null;

async function loadFaceLandmarker(): Promise<FaceLandmarker | null> {
  if (!cachedLandmarkerPromise) {
    cachedLandmarkerPromise = (async () => {
      try {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
        try {
          return await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/face_landmarker.task',
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numFaces: 2,
            outputFaceBlendshapes: true,
          });
        } catch {
          return await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/face_landmarker.task',
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numFaces: 2,
            outputFaceBlendshapes: true,
          });
        }
      } catch {
        return null;
      }
    })();
  }
  return cachedLandmarkerPromise;
}

function captureFrameFromVideo(video: HTMLVideoElement): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const maxWidth = 640;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const w = Math.round(video.videoWidth * scale);
  const h = Math.round(video.videoHeight * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', 0.88);
}

function estimateYawOffset(landmarks: Array<{ x: number; y: number; z: number }>): number {
  const nose = landmarks[1];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  if (!nose || !leftCheek || !rightCheek) return 0;
  const midX = (leftCheek.x + rightCheek.x) / 2;
  const faceWidth = Math.max(0.05, Math.abs(rightCheek.x - leftCheek.x));
  return (nose.x - midX) / faceWidth;
}

function estimateFaceWidthRatio(landmarks: Array<{ x: number; y: number }>): number {
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  if (!leftCheek || !rightCheek) return 0;
  return Math.abs(rightCheek.x - leftCheek.x);
}

export function FaceCameraLiveness({
  mode,
  disabled = false,
  busy = false,
  onCaptureSingle,
  onCaptureEnroll,
}: FaceCameraLivenessProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);

  const challengeRef = useRef<LivenessChallenge>(Math.random() < 0.5 ? 'BLINK' : 'TURN_HEAD');
  const blinkClosedRef = useRef(false);
  const headTurnedRef = useRef(false);
  const capturedLockRef = useRef(false);
  const stableFramesRef = useRef(0);
  const enrollIndexRef = useRef(0);
  const enrollCapturesRef = useRef<string[]>([]);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [aiReady, setAiReady] = useState(false);
  const [aiFallback, setAiFallback] = useState(false);
  const [faceOk, setFaceOk] = useState(false);
  const [statusText, setStatusText] = useState('Iniciando câmera...');
  const [challenge, setChallenge] = useState<LivenessChallenge>(challengeRef.current);
  const [enrollImages, setEnrollImages] = useState<string[]>([]);

  const resetLiveness = useCallback(() => {
    const next: LivenessChallenge = Math.random() < 0.5 ? 'BLINK' : 'TURN_HEAD';
    challengeRef.current = next;
    setChallenge(next);
    blinkClosedRef.current = false;
    headTurnedRef.current = false;
    capturedLockRef.current = false;
    stableFramesRef.current = 0;
    setStatusText(
      next === 'BLINK'
        ? 'Centralize o rosto e pisque os olhos'
        : 'Centralize o rosto, vire levemente a cabeça e olhe de frente'
    );
  }, []);

  const resetEnroll = useCallback(() => {
    enrollCapturesRef.current = [];
    enrollIndexRef.current = 0;
    stableFramesRef.current = 0;
    capturedLockRef.current = false;
    setEnrollImages([]);
    setStatusText(ENROLL_STEPS[0].hint);
  }, []);

  useEffect(() => {
    let mounted = true;

    async function init() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Câmera indisponível neste navegador (HTTPS obrigatório fora de localhost).'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
        if (!mounted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraReady(true);
      } catch (err) {
        if (!mounted) return;
        const msg = err instanceof Error ? err.message : 'Permissão negada';
        setCameraError(`Não foi possível acessar a câmera (${msg}).`);
        return;
      }

      const lm = await loadFaceLandmarker();
      if (!mounted) return;
      if (lm) {
        landmarkerRef.current = lm;
        setAiReady(true);
        if (mode === 'liveness') {
          resetLiveness();
        } else {
          resetEnroll();
        }
      } else {
        setAiFallback(true);
        setStatusText(
          mode === 'enroll'
            ? 'Posicione o rosto e clique em Capturar em cada ângulo'
            : 'Centralize o rosto e clique em Capturar Rosto'
        );
      }
    }

    void init();

    return () => {
      mounted = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [mode, resetEnroll, resetLiveness]);

  useEffect(() => {
    if (!busy && mode === 'liveness' && capturedLockRef.current) {
      resetLiveness();
    }
  }, [busy, mode, resetLiveness]);

  useEffect(() => {
    if (!cameraReady || !aiReady) return;
    let lastVideoTime = -1;

    const tick = () => {
      const video = videoRef.current;
      const lm = landmarkerRef.current;
      if (video && lm && !disabled && !busy && !capturedLockRef.current && video.readyState >= 2) {
        if (video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          const result = lm.detectForVideo(video, performance.now());
          const count = result.faceLandmarks?.length ?? 0;

          if (count === 0) {
            setFaceOk(false);
            stableFramesRef.current = 0;
            setStatusText('Nenhum rosto detectado. Centralize o rosto na moldura.');
          } else if (count > 1) {
            setFaceOk(false);
            stableFramesRef.current = 0;
            setStatusText('Mais de um rosto detectado. Apenas 1 pessoa por vez.');
          } else {
            const landmarks = result.faceLandmarks[0];
            const faceWidth = estimateFaceWidthRatio(landmarks);
            const yaw = estimateYawOffset(landmarks);

            if (faceWidth < 0.17) {
              setFaceOk(false);
              stableFramesRef.current = 0;
              setStatusText('Aproxime-se um pouco mais da câmera.');
            } else {
              setFaceOk(true);

              if (mode === 'liveness') {
                const cats = result.faceBlendshapes?.[0]?.categories ?? [];
                const leftBlink = cats.find((c) => c.categoryName === 'eyeBlinkLeft')?.score ?? 0;
                const rightBlink = cats.find((c) => c.categoryName === 'eyeBlinkRight')?.score ?? 0;
                const avgBlink = (leftBlink + rightBlink) / 2;

                if (challengeRef.current === 'BLINK') {
                  if (!blinkClosedRef.current) {
                    setStatusText('Prova de vida: Pisque os olhos');
                    if (avgBlink >= 0.42) {
                      blinkClosedRef.current = true;
                      setStatusText('Piscada detectada! Olhe de frente...');
                    }
                  } else if (avgBlink <= 0.22 && Math.abs(yaw) <= 0.16) {
                    const frame = captureFrameFromVideo(video);
                    if (frame) {
                      capturedLockRef.current = true;
                      setStatusText('Prova de vida aprovada! Verificando rosto...');
                      onCaptureSingle?.(frame);
                    }
                  }
                } else {
                  if (!headTurnedRef.current) {
                    setStatusText('Prova de vida: Vire levemente a cabeça para o lado');
                    if (Math.abs(yaw) >= 0.16) {
                      headTurnedRef.current = true;
                      setStatusText('Movimento confirmado! Agora olhe de frente...');
                    }
                  } else if (Math.abs(yaw) <= 0.1) {
                    const frame = captureFrameFromVideo(video);
                    if (frame) {
                      capturedLockRef.current = true;
                      setStatusText('Prova de vida aprovada! Verificando rosto...');
                      onCaptureSingle?.(frame);
                    }
                  }
                }
              } else {
                const stepIdx = enrollIndexRef.current;
                if (stepIdx < 3) {
                  const poseMatches =
                    (stepIdx === 0 && Math.abs(yaw) <= 0.1) ||
                    (stepIdx === 1 && Math.abs(yaw) >= 0.12 && yaw > 0) ||
                    (stepIdx === 2 && Math.abs(yaw) >= 0.12 && yaw < 0);

                  if (poseMatches) {
                    stableFramesRef.current += 1;
                    setStatusText(`${ENROLL_STEPS[stepIdx].title} — Mantenha firme...`);
                    if (stableFramesRef.current >= 12) {
                      const frame = captureFrameFromVideo(video);
                      if (frame) {
                        stableFramesRef.current = 0;
                        const nextList = [...enrollCapturesRef.current, frame];
                        enrollCapturesRef.current = nextList;
                        enrollIndexRef.current = nextList.length;
                        setEnrollImages(nextList);
                        if (nextList.length === 3) {
                          capturedLockRef.current = true;
                          setStatusText('3 ângulos capturados com sucesso!');
                          onCaptureEnroll?.(nextList);
                        } else {
                          setStatusText(ENROLL_STEPS[nextList.length].hint);
                        }
                      }
                    }
                  } else {
                    stableFramesRef.current = 0;
                    setStatusText(ENROLL_STEPS[stepIdx].hint);
                  }
                }
              }
            }
          }
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [aiReady, busy, cameraReady, disabled, mode, onCaptureEnroll, onCaptureSingle]);

  const handleManualCapture = () => {
    const video = videoRef.current;
    if (!video || disabled || busy) return;
    const frame = captureFrameFromVideo(video);
    if (!frame) return;

    if (mode === 'liveness') {
      capturedLockRef.current = true;
      onCaptureSingle?.(frame);
    } else {
      const nextList = [...enrollCapturesRef.current, frame].slice(0, 3);
      enrollCapturesRef.current = nextList;
      enrollIndexRef.current = nextList.length;
      setEnrollImages(nextList);
      if (nextList.length === 3) {
        capturedLockRef.current = true;
        setStatusText('3 ângulos capturados com sucesso!');
        onCaptureEnroll?.(nextList);
      } else {
        setStatusText(ENROLL_STEPS[nextList.length].hint);
      }
    }
  };

  if (cameraError) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 flex items-start gap-2.5">
        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
        <div>
          <p className="font-semibold">Câmera indisponível</p>
          <p className="mt-0.5">{cameraError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Moldura da camera */}
      <div className="relative overflow-hidden rounded-2xl bg-slate-900 aspect-[4/3] w-full ring-1 ring-slate-200/80 shadow-sm">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="h-full w-full object-cover -scale-x-100"
        />

        {/* Guia oval facial */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div
            className={`h-52 w-40 sm:h-56 sm:w-44 rounded-full border-2 transition-all duration-200 ${
              busy
                ? 'border-blue-400 shadow-[0_0_28px_rgba(59,130,246,0.55)] animate-pulse'
                : faceOk
                  ? 'border-emerald-400 shadow-[0_0_28px_rgba(16,185,129,0.5)]'
                  : 'border-white/70 border-dashed'
            }`}
          />
        </div>

        {/* Badge superior */}
        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-slate-950/70 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur-md ring-1 ring-white/10">
          <Sparkles
            className={`h-3.5 w-3.5 ${
              faceOk ? 'text-emerald-400' : aiReady ? 'text-blue-300' : 'text-amber-300'
            }`}
          />
          {aiReady
            ? mode === 'liveness'
              ? challenge === 'BLINK'
                ? 'Prova de Vida: Piscar'
                : 'Prova de Vida: Virar cabeça'
              : ENROLL_STEPS[Math.min(enrollImages.length, 2)].title
            : aiFallback
              ? 'Captura Manual'
              : 'Carregando IA local...'}
        </div>

        {/* Status de deteccao direita */}
        {cameraReady && (
          <div
            className={`absolute right-3 top-3 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold backdrop-blur-md ${
              faceOk
                ? 'bg-emerald-500/85 text-white'
                : 'bg-slate-950/60 text-slate-200 ring-1 ring-white/10'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${faceOk ? 'bg-white' : 'bg-slate-400'}`} />
            {faceOk ? 'Rosto OK' : 'Aguardando'}
          </div>
        )}

        {/* Barra inferior de instrucao */}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/60 to-transparent px-3.5 py-3 text-center">
          <p className="text-xs font-semibold text-white">
            {busy ? 'Validando biometria no servidor...' : statusText}
          </p>
        </div>
      </div>

      {/* Controles auxiliares */}
      {mode === 'enroll' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {ENROLL_STEPS.map((step, idx) => {
              const img = enrollImages[idx];
              return (
                <div
                  key={step.key}
                  className={`relative overflow-hidden rounded-xl border aspect-[4/3] flex items-center justify-center text-[11px] font-semibold transition ${
                    img
                      ? 'border-emerald-400 bg-emerald-50'
                      : idx === enrollImages.length
                        ? 'border-blue-400 bg-blue-50/70 text-blue-700'
                        : 'border-slate-200 bg-slate-50 text-slate-400'
                  }`}
                >
                  {img ? (
                    <>
                      <img
                        src={img}
                        alt={step.title}
                        className="h-full w-full object-cover -scale-x-100"
                      />
                      <CheckCircle2 className="absolute right-1.5 top-1.5 h-4 w-4 text-emerald-500 bg-white rounded-full shadow-xs" />
                    </>
                  ) : (
                    <span>{step.title.split('•')[1]?.trim()}</span>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleManualCapture}
              disabled={!cameraReady || busy || enrollImages.length >= 3}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
            >
              <Camera className="h-3.5 w-3.5" />
              Capturar Ângulo ({Math.min(enrollImages.length + 1, 3)}/3)
            </button>
            <button
              type="button"
              onClick={resetEnroll}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refazer
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={resetLiveness}
            disabled={busy || !cameraReady}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Trocar gesto
          </button>
          {aiFallback && (
            <button
              type="button"
              onClick={handleManualCapture}
              disabled={busy || !cameraReady || disabled}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
            >
              <Camera className="h-3.5 w-3.5" />
              Capturar Rosto
            </button>
          )}
        </div>
      )}
    </div>
  );
}
