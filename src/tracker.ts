/** Webcam -> MediaPipe Face Landmarker -> head pose, gaze and expressions, one reading per video frame. */
import { FaceLandmarker, FilesetResolver, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  expressionsFromBlendshapes, gazeFromBlendshapes, gazeFromPupils, poseFromMatrix, tongueScore,
  type Expressions, type Gaze, type HeadPose, type Rgb,
} from './face-math.ts';

export interface FaceReading {
  pose: HeadPose;
  gaze: Gaze;
  /** Gaze measured from the pupil centres between the eye corners; null when those points are missing. */
  pupils: Gaze | null;
  expressions: Expressions;
  /** Face mesh points, x and y normalized to the camera image. */
  landmarks: readonly NormalizedLandmark[];
  /** Every blendshape score as the model reported it, by name. */
  shapes: Record<string, number>;
}

export interface TrackerStats {
  /** Camera frames delivered per second. */
  fps: number;
  /** Milliseconds one detection took, averaged over the last second. */
  detectMs: number;
  width: number;
  height: number;
  delegate: 'GPU' | 'CPU';
}

export interface Tracker {
  stop(): void;
  stats(): TrackerStats;
}

/** Face mesh indices: lower lip bottom edge, chin, mouth corners, cheeks. */
const LIP_BOTTOM = 17, CHIN = 152, MOUTH_LEFT = 61, MOUTH_RIGHT = 291, CHEEK_A = 50, CHEEK_B = 280;
const SAMPLE_W = 160, SAMPLE_H = 120;

/** Mean colour of a square patch around a normalized point. */
function patch(pixels: ImageData, nx: number, ny: number, radius: number): Rgb {
  const cx = Math.round(nx * pixels.width), cy = Math.round(ny * pixels.height);
  const r = Math.max(1, Math.round(radius * pixels.width));
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let y = Math.max(0, cy - r); y <= Math.min(pixels.height - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(pixels.width - 1, cx + r); x++) {
      const i = (y * pixels.width + x) * 4;
      sr += pixels.data[i]; sg += pixels.data[i + 1]; sb += pixels.data[i + 2]; n++;
    }
  }
  return n ? [sr / n, sg / n, sb / n] : [0, 0, 0];
}

function readTongue(pixels: ImageData, lm: readonly NormalizedLandmark[], mouthOpen: number): number {
  const lip = lm[LIP_BOTTOM], chin = lm[CHIN], a = lm[CHEEK_A], b = lm[CHEEK_B];
  if (!lip || !chin || !a || !b) return 0;
  const mouthWidth = Math.hypot(lm[MOUTH_RIGHT].x - lm[MOUTH_LEFT].x, lm[MOUTH_RIGHT].y - lm[MOUTH_LEFT].y);
  const radius = Math.max(0.01, mouthWidth * 0.15);
  // A third of the way from the lip edge to the chin: skin at rest, covered by an extended tongue.
  const below = patch(pixels, lip.x + (chin.x - lip.x) * 0.33, lip.y + (chin.y - lip.y) * 0.33, radius);
  const ca = patch(pixels, a.x, a.y, radius), cb = patch(pixels, b.x, b.y, radius);
  return tongueScore(below, [(ca[0] + cb[0]) / 2, (ca[1] + cb[1]) / 2, (ca[2] + cb[2]) / 2], mouthOpen);
}

/**
 * Starts the camera on `video` and calls `onReading` per frame: a reading, or null when no face is seen.
 * Rejects when the camera or the model cannot be opened.
 */
export async function startTracker(
  video: HTMLVideoElement,
  onReading: (reading: FaceReading | null) => void,
  delegate: 'GPU' | 'CPU' = 'GPU',
): Promise<Tracker> {
  const base = new URL('./tracker/', document.baseURI).href;
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: 'user' },
    audio: false,
  });
  let landmarker: FaceLandmarker;
  try {
    const fileset = await FilesetResolver.forVisionTasks(`${base}wasm`);
    landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${base}face_landmarker.task`, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  } catch (error) {
    stream.getTracks().forEach((t) => t.stop());
    throw error;
  }

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();

  const sampler = document.createElement('canvas');
  sampler.width = SAMPLE_W;
  sampler.height = SAMPLE_H;
  const sampleCtx = sampler.getContext('2d', { willReadFrequently: true });

  let running = true;
  let lastTime = -1;
  let frames = 0;
  let spent = 0;
  let windowStart = performance.now();
  let fps = 0;
  let detectMs = 0;
  const tick = () => {
    if (!running) return;
    if (video.readyState >= 2 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      const t0 = performance.now();
      const result = landmarker.detectForVideo(video, t0);
      const matrix = result.facialTransformationMatrixes?.[0]?.data;
      const shapes = result.faceBlendshapes?.[0]?.categories ?? [];
      const landmarks = result.faceLandmarks?.[0];
      let reading: FaceReading | null = null;
      if (matrix && landmarks) {
        const mouthOpen = shapes.find((c) => c.categoryName === 'jawOpen')?.score ?? 0;
        let tongue = 0;
        if (sampleCtx && mouthOpen > 0.1) {
          sampleCtx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
          tongue = readTongue(sampleCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H), landmarks, mouthOpen);
        }
        reading = {
          pose: poseFromMatrix(matrix),
          gaze: gazeFromBlendshapes(shapes),
          pupils: gazeFromPupils(landmarks, video.videoWidth / Math.max(1, video.videoHeight)),
          expressions: expressionsFromBlendshapes(shapes, tongue),
          landmarks,
          shapes: Object.fromEntries(shapes.map((c) => [c.categoryName, c.score])),
        };
      }
      const t1 = performance.now();
      frames += 1;
      spent += t1 - t0;
      if (t1 - windowStart >= 1000) {
        fps = (frames * 1000) / (t1 - windowStart);
        detectMs = spent / frames;
        frames = 0;
        spent = 0;
        windowStart = t1;
      }
      onReading(reading);
    }
    video.requestVideoFrameCallback(tick);
  };
  video.requestVideoFrameCallback(tick);

  return {
    stats: () => ({ fps, detectMs, width: video.videoWidth, height: video.videoHeight, delegate }),
    stop() {
      running = false;
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      landmarker.close();
    },
  };
}
