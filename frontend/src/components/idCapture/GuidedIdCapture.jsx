import { useCallback, useEffect, useRef, useState } from "react";
import {
  analyzeFrame,
  createCaptureTracker,
  guideRect,
  GUIDANCE,
} from "../../lib/idCapture/detect.js";
import { canvasToJpegFile, cropDocument, grabFrame, rgbaToCanvas } from "../../lib/idCapture/compose.js";
import "./guided-id-capture.css";

const ANALYSIS_WIDTH = 480;
const ANALYSIS_INTERVAL_MS = 110;

function guidanceKey(g) {
  return `freelancerDashboard.idCapture.guidance.${g}`;
}

/**
 * Guided, banking-style ID capture for one document side.
 * - rear camera via getUserMedia (video only — never the microphone);
 * - live local frame analysis (edges → 4 corners, blur, exposure, glare, stability);
 * - auto-capture only when quality + stability are met; manual capture always available;
 * - review step with draggable corners, perspective-corrected preview and retake;
 * - camera released on capture, cancel, unmount and when the tab is hidden.
 */
export default function GuidedIdCapture({ side = "front", t, dir = "rtl", onConfirm, onCancel, onFallback }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const trackerRef = useRef(createCaptureTracker());
  const lastResultRef = useRef(null);
  const timerRef = useRef(null);
  const capturingRef = useRef(false);
  const [phase, setPhase] = useState("starting"); // starting | live | review | error
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [videoSize, setVideoSize] = useState({ w: 1280, h: 720 });
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [still, setStill] = useState(null); // { image, canvasUrl, width, height }
  const [corners, setCorners] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [turns, setTurns] = useState(0);
  const [busy, setBusy] = useState(false);

  const stopCamera = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const s = streamRef.current;
    if (s) {
      s.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    setPhase("starting");
    setError(null);
    trackerRef.current.reset();
    lastResultRef.current = null;
    capturingRef.current = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("unsupported");
      setPhase("error");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => {});
      const track = stream.getVideoTracks()[0];
      const caps = typeof track?.getCapabilities === "function" ? track.getCapabilities() : {};
      setTorchSupported(Boolean(caps && caps.torch));
      setTorchOn(false);
      setPhase("live");
    } catch (err) {
      const name = String(err?.name || "");
      setError(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" ? "nocamera" : "failed");
      setPhase("error");
    }
  }, [stopCamera]);

  useEffect(() => {
    void startCamera();
    const onVis = () => {
      if (document.visibilityState === "hidden") stopCamera();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  // Revoke object URLs created for the review step.
  useEffect(() => () => previewUrl && URL.revokeObjectURL(previewUrl), [previewUrl]);
  useEffect(() => () => still?.canvasUrl && URL.revokeObjectURL(still.canvasUrl), [still]);

  const capture = useCallback(
    (fromAuto = false) => {
      const video = videoRef.current;
      if (!video || !video.videoWidth || capturingRef.current) return;
      capturingRef.current = true;
      const { canvas, image } = grabFrame(video);
      const last = lastResultRef.current;
      const scale = video.videoWidth / ANALYSIS_WIDTH;
      const g = guideRect(video.videoWidth, video.videoHeight);
      const detected = last?.corners
        ? last.corners.map((p) => ({ x: p.x * scale, y: p.y * scale }))
        : [
            { x: g.x, y: g.y },
            { x: g.x + g.w, y: g.y },
            { x: g.x + g.w, y: g.y + g.h },
            { x: g.x, y: g.y + g.h },
          ];
      stopCamera();
      canvas.toBlob((blob) => {
        setStill({
          image,
          canvasUrl: blob ? URL.createObjectURL(blob) : null,
          width: image.width,
          height: image.height,
          auto: fromAuto,
          detected: Boolean(last?.corners),
        });
        setCorners(detected);
        setTurns(0);
        setPhase("review");
      }, "image/jpeg", 0.9);
    },
    [stopCamera],
  );

  // Live analysis loop (local only).
  useEffect(() => {
    if (phase !== "live") return undefined;
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      const video = videoRef.current;
      if (video && video.videoWidth && video.readyState >= 2) {
        if (video.videoWidth !== videoSize.w || video.videoHeight !== videoSize.h) {
          setVideoSize({ w: video.videoWidth, h: video.videoHeight });
        }
        const { image } = grabFrame(video, ANALYSIS_WIDTH);
        const raw = analyzeFrame({ data: image.data, width: image.width, height: image.height });
        const tracked = trackerRef.current.update(raw, image.width);
        lastResultRef.current = raw.corners ? raw : null;
        setResult(tracked);
        if (autoCapture && tracked.stable) {
          capture(true);
          return;
        }
      }
      timerRef.current = setTimeout(tick, ANALYSIS_INTERVAL_MS);
    };
    timerRef.current = setTimeout(tick, ANALYSIS_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [phase, autoCapture, capture, videoSize.w, videoSize.h]);

  // Processed (perspective-corrected) preview whenever corners / rotation change.
  useEffect(() => {
    if (phase !== "review" || !still || !corners) return undefined;
    let alive = true;
    const handle = setTimeout(() => {
      const out = cropDocument(still.image, corners, { longEdge: 900, extraTurns: turns });
      if (!out || !alive) return;
      rgbaToCanvas(out).toBlob((blob) => {
        if (!alive || !blob) return;
        setPreviewUrl(URL.createObjectURL(blob));
      }, "image/jpeg", 0.85);
    }, 120);
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [phase, still, corners, turns]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn }] });
      setTorchOn(!torchOn);
    } catch {
      setTorchSupported(false);
    }
  };

  const retake = () => {
    setStill(null);
    setCorners(null);
    setPreviewUrl(null);
    void startCamera();
  };

  const confirm = async () => {
    if (!still || !corners) return;
    setBusy(true);
    try {
      const out = cropDocument(still.image, corners, { longEdge: 1800, extraTurns: turns });
      if (!out) throw new Error("crop_failed");
      const file = await canvasToJpegFile(rgbaToCanvas(out), `identity_${side}.jpg`);
      onConfirm?.(file);
    } catch {
      setError("process");
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    stopCamera();
    onCancel?.();
  };

  // ---- corner dragging (review step) ----
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const toImageCoords = (evt) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    const m = svg.getScreenCTM();
    if (!m) return null;
    const p = pt.matrixTransform(m.inverse());
    return {
      x: Math.max(0, Math.min(still.width - 1, p.x)),
      y: Math.max(0, Math.min(still.height - 1, p.y)),
    };
  };
  const onPointerMove = (evt) => {
    if (dragRef.current == null) return;
    const p = toImageCoords(evt);
    if (!p) return;
    setCorners((prev) => prev.map((c, i) => (i === dragRef.current ? p : c)));
  };
  const nudge = (i, dx, dy) => {
    setCorners((prev) =>
      prev.map((c, k) =>
        k === i
          ? {
              x: Math.max(0, Math.min(still.width - 1, c.x + dx)),
              y: Math.max(0, Math.min(still.height - 1, c.y + dy)),
            }
          : c,
      ),
    );
  };

  const sideLabel = side === "front" ? t("freelancerDashboard.idCapture.sideFront") : t("freelancerDashboard.idCapture.sideBack");
  const guidance = result?.guidance || GUIDANCE.NO_DOCUMENT;
  const ready = Boolean(result?.stable) || guidance === GUIDANCE.READY;
  const g = guideRect(videoSize.w, videoSize.h);
  const bracket = Math.min(g.w, g.h) * 0.16;
  const scale = videoSize.w / ANALYSIS_WIDTH;
  const liveQuad = result?.corners ? result.corners.map((p) => `${p.x * scale},${p.y * scale}`).join(" ") : null;

  return (
    <div className="oh-idcap" role="dialog" aria-modal="true" aria-label={t("freelancerDashboard.idCapture.title", { side: sideLabel })} dir={dir}>
      <div className="oh-idcap__top">
        <button type="button" className="oh-idcap__btn oh-idcap__btn--ghost" onClick={cancel}>
          {t("freelancerDashboard.idCapture.cancel")}
        </button>
        <strong className="oh-idcap__title">{t("freelancerDashboard.idCapture.title", { side: sideLabel })}</strong>
        {phase === "live" && torchSupported ? (
          <button type="button" className="oh-idcap__btn oh-idcap__btn--ghost" aria-pressed={torchOn} onClick={() => void toggleTorch()}>
            {torchOn ? t("freelancerDashboard.idCapture.torchOff") : t("freelancerDashboard.idCapture.torchOn")}
          </button>
        ) : (
          <span style={{ width: 64 }} />
        )}
      </div>

      {phase === "error" ? (
        <div className="oh-idcap__error" role="alert">
          <p>{t(`freelancerDashboard.idCapture.error.${error || "failed"}`)}</p>
          <div className="oh-idcap__row">
            {error !== "unsupported" && error !== "nocamera" ? (
              <button type="button" className="oh-idcap__btn" onClick={() => void startCamera()}>
                {t("freelancerDashboard.idCapture.retry")}
              </button>
            ) : null}
            <button
              type="button"
              className="oh-idcap__btn oh-idcap__btn--ghost"
              onClick={() => {
                stopCamera();
                onFallback?.();
              }}
            >
              {t("freelancerDashboard.idCapture.useUpload")}
            </button>
          </div>
        </div>
      ) : null}

      <div className="oh-idcap__stage" hidden={phase === "review" || phase === "error"}>
        <video ref={videoRef} className="oh-idcap__video" playsInline muted autoPlay />
        <svg
          className="oh-idcap__overlay"
          viewBox={`0 0 ${videoSize.w} ${videoSize.h}`}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          <defs>
            <mask id="oh-idcap-mask">
              <rect width={videoSize.w} height={videoSize.h} fill="white" />
              <rect x={g.x} y={g.y} width={g.w} height={g.h} rx={g.h * 0.06} fill="black" />
            </mask>
          </defs>
          <rect width={videoSize.w} height={videoSize.h} fill="rgba(0,0,0,0.55)" mask="url(#oh-idcap-mask)" />
          <rect
            x={g.x}
            y={g.y}
            width={g.w}
            height={g.h}
            rx={g.h * 0.06}
            fill="none"
            className={ready ? "oh-idcap__guide is-ready" : "oh-idcap__guide"}
          />
          {[
            [g.x, g.y, 1, 1],
            [g.x + g.w, g.y, -1, 1],
            [g.x + g.w, g.y + g.h, -1, -1],
            [g.x, g.y + g.h, 1, -1],
          ].map(([x, y, sx, sy], i) => (
            <path
              // eslint-disable-next-line react/no-array-index-key
              key={i}
              d={`M ${x} ${y + sy * bracket} L ${x} ${y} L ${x + sx * bracket} ${y}`}
              className={ready ? "oh-idcap__corner is-ready" : "oh-idcap__corner"}
            />
          ))}
          {liveQuad ? <polygon points={liveQuad} className={ready ? "oh-idcap__quad is-ready" : "oh-idcap__quad"} /> : null}
        </svg>
        <div className={`oh-idcap__guidance${ready ? " is-ready" : ""}`} role="status" aria-live="polite">
          {ready ? "✓ " : ""}
          {t(guidanceKey(phase === "starting" ? "starting" : ready ? GUIDANCE.READY : guidance))}
        </div>
      </div>

      {phase === "live" || phase === "starting" ? (
        <div className="oh-idcap__bottom">
          <label className="oh-idcap__auto">
            <input type="checkbox" checked={autoCapture} onChange={(e) => setAutoCapture(e.target.checked)} />
            <span>{t("freelancerDashboard.idCapture.autoCapture")}</span>
          </label>
          <button
            type="button"
            className={`oh-idcap__shutter${ready ? " is-ready" : ""}`}
            onClick={() => capture(false)}
            disabled={phase !== "live"}
            aria-label={t("freelancerDashboard.idCapture.captureNow")}
          >
            <span />
          </button>
          <span className="oh-idcap__hint">{t("freelancerDashboard.idCapture.manualHint")}</span>
        </div>
      ) : null}

      {phase === "review" && still ? (
        <div className="oh-idcap__review">
          <p className="oh-idcap__review-hint">
            {still.detected ? t("freelancerDashboard.idCapture.reviewDetected") : t("freelancerDashboard.idCapture.reviewManual")}
          </p>
          <div className="oh-idcap__review-grid">
            <figure className="oh-idcap__figure">
              <figcaption>{t("freelancerDashboard.idCapture.adjustCorners")}</figcaption>
              <svg
                ref={svgRef}
                className="oh-idcap__still"
                viewBox={`0 0 ${still.width} ${still.height}`}
                onPointerMove={onPointerMove}
                onPointerUp={() => {
                  dragRef.current = null;
                }}
                onPointerLeave={() => {
                  dragRef.current = null;
                }}
              >
                {still.canvasUrl ? <image href={still.canvasUrl} width={still.width} height={still.height} /> : null}
                <polygon points={corners.map((p) => `${p.x},${p.y}`).join(" ")} className="oh-idcap__quad is-ready" />
                {corners.map((p, i) => (
                  <circle
                    // eslint-disable-next-line react/no-array-index-key
                    key={i}
                    cx={p.x}
                    cy={p.y}
                    r={Math.max(still.width, still.height) * 0.022}
                    className="oh-idcap__handle"
                    tabIndex={0}
                    role="slider"
                    aria-label={t("freelancerDashboard.idCapture.cornerLabel", { n: i + 1 })}
                    aria-valuetext={`${Math.round(p.x)}, ${Math.round(p.y)}`}
                    onPointerDown={(e) => {
                      e.currentTarget.ownerSVGElement?.setPointerCapture?.(e.pointerId);
                      dragRef.current = i;
                    }}
                    onKeyDown={(e) => {
                      const step = e.shiftKey ? 20 : 5;
                      if (e.key === "ArrowLeft") nudge(i, -step, 0);
                      else if (e.key === "ArrowRight") nudge(i, step, 0);
                      else if (e.key === "ArrowUp") nudge(i, 0, -step);
                      else if (e.key === "ArrowDown") nudge(i, 0, step);
                      else return;
                      e.preventDefault();
                    }}
                  />
                ))}
              </svg>
            </figure>
            <figure className="oh-idcap__figure">
              <figcaption>{t("freelancerDashboard.idCapture.processedPreview")}</figcaption>
              {previewUrl ? (
                <img src={previewUrl} alt={t("freelancerDashboard.idCapture.processedPreview")} className="oh-idcap__processed" />
              ) : (
                <div className="oh-idcap__processed oh-idcap__processed--empty" />
              )}
            </figure>
          </div>
          {error === "process" ? <p className="oh-idcap__error-text">{t("freelancerDashboard.idCapture.error.process")}</p> : null}
          <div className="oh-idcap__row">
            <button type="button" className="oh-idcap__btn oh-idcap__btn--ghost" onClick={retake} disabled={busy}>
              {t("freelancerDashboard.idCapture.retake")}
            </button>
            <button type="button" className="oh-idcap__btn oh-idcap__btn--ghost" onClick={() => setTurns((x) => (x + 1) % 4)} disabled={busy}>
              {t("freelancerDashboard.idCapture.rotate")}
            </button>
            <button type="button" className="oh-idcap__btn" onClick={() => void confirm()} disabled={busy}>
              {t("freelancerDashboard.idCapture.confirm")}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
