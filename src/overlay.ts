/** Draws the tracked face mesh over the camera preview. */
import { FaceLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { PUPIL_LEFT, PUPIL_RIGHT } from './face-math.ts';

type Connection = { start: number; end: number };

const LAYERS: readonly { connections: readonly Connection[]; color: string; width: number }[] = [
  { connections: FaceLandmarker.FACE_LANDMARKS_TESSELATION, color: 'rgba(255, 255, 255, 0.18)', width: 0.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_FACE_OVAL, color: '#e6e8ec', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_LIPS, color: '#ff8f7a', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, color: '#7ad7ff', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE, color: '#7ad7ff', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, color: '#7ad7ff', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, color: '#7ad7ff', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS, color: '#ffe27a', width: 1.5 },
  { connections: FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS, color: '#ffe27a', width: 1.5 },
];

export function drawOverlay(canvas: HTMLCanvasElement, landmarks: readonly NormalizedLandmark[] | null): void {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  if (!landmarks) return;
  for (const layer of LAYERS) {
    ctx.strokeStyle = layer.color;
    ctx.lineWidth = layer.width * ratio;
    ctx.beginPath();
    for (const { start, end } of layer.connections) {
      const a = landmarks[start], b = landmarks[end];
      if (!a || !b) continue;
      ctx.moveTo(a.x * w, a.y * h);
      ctx.lineTo(b.x * w, b.y * h);
    }
    ctx.stroke();
  }
  // Pupil centres.
  ctx.fillStyle = '#ffe27a';
  for (const index of [PUPIL_LEFT, PUPIL_RIGHT]) {
    const p = landmarks[index];
    if (!p) continue;
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, 2.5 * ratio, 0, Math.PI * 2);
    ctx.fill();
  }
}
