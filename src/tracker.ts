/** Webcam -> MediaPipe Face Landmarker -> head pose and gaze, one reading per video frame. */
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { gazeFromBlendshapes, poseFromMatrix, type Gaze, type HeadPose } from './face-math.ts';

export interface FaceReading {
  pose: HeadPose;
  gaze: Gaze;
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
      const matrix = result.facialTransformationMatrixes?.[0]?.data;
      const shapes = result.faceBlendshapes?.[0]?.categories;
      onReading(matrix ? { pose: poseFromMatrix(matrix), gaze: gazeFromBlendshapes(shapes ?? []) } : null);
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
