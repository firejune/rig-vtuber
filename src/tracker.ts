/** Webcam -> MediaPipe Face Landmarker -> head pose and gaze, one reading per video frame. */
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { gazeFromBlendshapes, poseFromMatrix, type Gaze, type HeadPose } from './face-math.ts';

export interface FaceReading {
  pose: HeadPose;
  gaze: Gaze;
}

export interface Tracker {
  stop(): void;
}

/**
 * Starts the camera on `video` and calls `onReading` per frame: a reading, or null when no face is seen.
 * Rejects when the camera or the model cannot be opened.
 */
export async function startTracker(
  video: HTMLVideoElement,
  onReading: (reading: FaceReading | null) => void,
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
      baseOptions: { modelAssetPath: `${base}face_landmarker.task`, delegate: 'GPU' },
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
  const tick = () => {
    if (!running) return;
    if (video.readyState >= 2 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      const result = landmarker.detectForVideo(video, performance.now());
      const matrix = result.facialTransformationMatrixes?.[0]?.data;
      const shapes = result.faceBlendshapes?.[0]?.categories;
      onReading(matrix ? { pose: poseFromMatrix(matrix), gaze: gazeFromBlendshapes(shapes ?? []) } : null);
    }
    video.requestVideoFrameCallback(tick);
  };
  video.requestVideoFrameCallback(tick);

  return {
    stop() {
      running = false;
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      landmarker.close();
    },
  };
}
