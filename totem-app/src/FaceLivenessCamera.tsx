import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { Camera, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

type LivenessChallenge = 'BLINK' | 'TURN_HEAD';

interface FaceLivenessCameraProps {
  busy?: boolean;
  onCapture: (imageBase64: string) => void;
}

let landmarkerPromise: Promise<FaceLandmarker | null> | null = null;

async function getLandmarker(): Promise<FaceLandmarker | null> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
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
  return landmarkerPromise;
}

function captureFrame(video: HTMLVideoElement): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, 640 / video.videoWidth);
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

function estimateYaw(landmarks: Array<{ x: number; y: number }>): number {
  const nose = landmarks[1];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  if (!nose || !leftCheek || !rightCheek) return 0;
  const midX = (leftCheek.x + rightCheek.x) / 2;
  const width = Math.max(0.05, Math.abs(rightCheek.x - leftCheek.x));
  return (nose.x - midX) / width;
}

function estimateFaceWidth(landmarks: Array<{ x: number; y: number }>): number {
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  if (!leftCheek || !rightCheek) return 0;
  return Math.abs(rightCheek.x - leftCheek.x);
}

export function FaceLivenessCamera({ busy = false, onCapture }: FaceLivenessCameraProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lmRef = useRef<FaceLandmarker | null>(null);

  const challengeRef = useRef<LivenessChallenge>(Math.random() < 0.5 ? 'BLINK' : 'TURN_HEAD');
  const blinkClosedRef = useRef(false);
  const headTurnedRef = useRef(false);
  const lockRef = useRef(false);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [aiReady, setAiReady] = useState(false);
  const [aiFallback, setAiFallback] = useState(false);
  const [faceOk, setFaceOk] = useState(false);
  const [challenge, setChallenge] = useState<LivenessChallenge>(challengeRef.current);
  const [statusText, setStatusText] = useState('Iniciando câmera...');

  const resetChallenge = useCallback(() => {
    const next: LivenessChallenge = Math.random() < 0.5 ? 'BLINK' : 'TURN_HEAD';
    challengeRef.current = next;
    setChallenge(next);
    blinkClosedRef.current = false;
    headTurnedRef.current = false;
    lockRef.current = false;
    setStatusText(
      next === 'BLINK'
        ? 'Centralize o rosto e pisque os olhos'
        : 'Centralize o rosto, vire levemente a cabeça e olhe de frente'
    );
  }, []);

  useEffect(() => {
    let mounted = true;
    async function init() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Câmera indisponível neste dispositivo.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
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
        setCameraError(
          `Permissão de câmera negada ou indisponível (${err instanceof Error ? err.message : 'erro'}).`
        );
        return;
      }

      const lm = await getLandmarker();
      if (!mounted) return;
      if (lm) {
        lmRef.current = lm;
        setAiReady(true);
        resetChallenge();
      } else {
        setAiFallback(true);
        setStatusText('Centralize o rosto e toque em Capturar Rosto');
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
  }, [resetChallenge]);

  useEffect(() => {
    if (!busy && lockRef.current) {
      resetChallenge();
    }
  }, [busy, resetChallenge]);

  useEffect(() => {
    if (!cameraReady || !aiReady) return;
    let lastTime = -1;

    const tick = () => {
      const video = videoRef.current;
      const lm = lmRef.current;
      if (video && lm && !busy && !lockRef.current && video.readyState >= 2) {
        if (video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          const res = lm.detectForVideo(video, performance.now());
          const count = res.faceLandmarks?.length ?? 0;

          if (count === 0) {
            setFaceOk(false);
            setStatusText('Nenhum rosto detectado. Centralize na moldura.');
          } else if (count > 1) {
            setFaceOk(false);
            setStatusText('Mais de um rosto detectado. Apenas 1 pessoa por vez.');
          } else {
            const landmarks = res.faceLandmarks[0];
            const faceWidth = estimateFaceWidth(landmarks);
            const yaw = estimateYaw(landmarks);

            if (faceWidth < 0.17) {
              setFaceOk(false);
              setStatusText('Aproxime-se um pouco mais da câmera.');
            } else {
              setFaceOk(true);
              const cats = res.faceBlendshapes?.[0]?.categories ?? [];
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
                  const frame = captureFrame(video);
                  if (frame) {
                    lockRef.current = true;
                    setStatusText('Identificando colaborador...');
                    onCapture(frame);
                  }
                }
              } else {
                if (!headTurnedRef.current) {
                  setStatusText('Prova de vida: Vire levemente a cabeça para o lado');
                  if (Math.abs(yaw) >= 0.16) {
                    headTurnedRef.current = true;
                    setStatusText('Movimento confirmado! Olhe de frente...');
                  }
                } else if (Math.abs(yaw) <= 0.1) {
                  const frame = captureFrame(video);
                  if (frame) {
                    lockRef.current = true;
                    setStatusText('Identificando colaborador...');
                    onCapture(frame);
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
  }, [aiReady, busy, cameraReady, onCapture]);

  const handleManual = () => {
    if (!videoRef.current || busy) return;
    const frame = captureFrame(videoRef.current);
    if (frame) {
      lockRef.current = true;
      onCapture(frame);
    }
  };

  if (cameraError) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 flex items-start gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
        <span>{cameraError}</span>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="relative overflow-hidden rounded-2xl bg-slate-900 aspect-[4/3] w-full ring-1 ring-slate-200/80 shadow-sm">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="h-full w-full object-cover -scale-x-100"
        />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div
            className={`h-48 w-36 rounded-full border-2 transition-all duration-200 ${
              busy
                ? 'border-blue-400 shadow-[0_0_28px_rgba(59,130,246,0.55)] animate-pulse'
                : faceOk
                  ? 'border-emerald-400 shadow-[0_0_28px_rgba(16,185,129,0.5)]'
                  : 'border-white/70 border-dashed'
            }`}
          />
        </div>
        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-slate-950/70 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur-md ring-1 ring-white/10">
          <Sparkles
            className={`h-3.5 w-3.5 ${
              faceOk ? 'text-emerald-400' : aiReady ? 'text-blue-300' : 'text-amber-300'
            }`}
          />
          {aiReady
            ? challenge === 'BLINK'
              ? 'Prova de Vida: Piscar'
              : 'Prova de Vida: Virar cabeça'
            : aiFallback
              ? 'Captura Manual'
              : 'Carregando IA local...'}
        </div>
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
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/60 to-transparent px-3.5 py-3 text-center">
          <p className="text-xs font-semibold text-white">
            {busy ? 'Validando biometria no servidor...' : statusText}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={resetChallenge}
          disabled={busy || !cameraReady}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 active:bg-slate-100"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Trocar gesto
        </button>
        {aiFallback && (
          <button
            type="button"
            onClick={handleManual}
            disabled={busy || !cameraReady}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white active:bg-blue-700 disabled:opacity-50"
          >
            <Camera className="h-3.5 w-3.5" />
            Capturar Rosto
          </button>
        )}
      </div>
    </div>
  );
}
