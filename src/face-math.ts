/**
 * Camera face readings -> normalized rig requests. Pure math, no DOM.
 *
 * Screen convention for every normalized value: x > 0 is viewer-right, y > 0 is up,
 * roll > 0 is counter-clockwise on screen.
 */

export interface HeadPose {
  /** Degrees. Positive when the face points toward image +x (camera space, unmirrored). */
  yaw: number;
  /** Degrees. Positive when the face points up. */
  pitch: number;
  /** Degrees. Positive when the top of the head leans toward image +x. */
  roll: number;
}

export interface Gaze {
  /** Positive when the eyes look toward the subject's own left. Roughly -1..1. */
  left: number;
  /** Positive when the eyes look up. Roughly -1..1. */
  up: number;
}

export interface FaceRequest {
  headX: number;
  headY: number;
  roll: number;
  gazeX: number;
  gazeY: number;
}

export interface FaceRanges {
  /** Head angle, in degrees, that maps to a full dial. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Blendshape difference that maps to a full gaze dial. */
  gaze: number;
}

export const DEFAULT_RANGES: FaceRanges = { yaw: 30, pitch: 20, roll: 25, gaze: 0.6 };
export const ZERO_POSE: HeadPose = { yaw: 0, pitch: 0, roll: 0 };
export const ZERO_REQUEST: FaceRequest = { headX: 0, headY: 0, roll: 0, gazeX: 0, gazeY: 0 };

const DEG = 180 / Math.PI;

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const c = Math.max(-1, Math.min(1, value));
  return c === 0 ? 0 : c;
}

/**
 * Head angles from MediaPipe's facial transformation matrix (4x4, column-major,
 * canonical face -> camera space with x right, y up, z toward the camera).
 */
export function poseFromMatrix(m: ArrayLike<number>): HeadPose {
  const fx = m[8], fy = m[9], fz = m[10];
  const ux = m[4], uy = m[5];
  const flen = Math.hypot(fx, fy, fz);
  if (!(flen > 0)) return { ...ZERO_POSE };
  return {
    yaw: Math.atan2(fx, fz) * DEG,
    pitch: Math.asin(Math.max(-1, Math.min(1, fy / flen))) * DEG,
    roll: Math.atan2(ux, uy) * DEG,
  };
}

/** Eye direction from MediaPipe's ARKit-style blendshapes ("Left" is the subject's left eye). */
export function gazeFromBlendshapes(categories: readonly { categoryName: string; score: number }[]): Gaze {
  const s: Record<string, number> = {};
  for (const c of categories) if (c.categoryName.startsWith('eyeLook')) s[c.categoryName] = c.score;
  const v = (name: string) => s[name] ?? 0;
  const left = (v('eyeLookOutLeft') + v('eyeLookInRight') - v('eyeLookInLeft') - v('eyeLookOutRight')) / 2;
  const up = (v('eyeLookUpLeft') + v('eyeLookUpRight') - v('eyeLookDownLeft') - v('eyeLookDownRight')) / 2;
  return { left, up };
}

/**
 * Normalized rig request for one camera reading. `neutral` is the pose captured as
 * "facing the screen". With `mirror`, the character moves like the user's reflection.
 */
export function toRequest(
  pose: HeadPose,
  gaze: Gaze,
  neutral: HeadPose = ZERO_POSE,
  mirror = true,
  ranges: FaceRanges = DEFAULT_RANGES,
): FaceRequest {
  // In the unmirrored camera image the subject's right is image -x, so a reflection negates x.
  const side = mirror ? -1 : 1;
  return {
    headX: clampUnit((side * (pose.yaw - neutral.yaw)) / ranges.yaw),
    headY: clampUnit((pose.pitch - neutral.pitch) / ranges.pitch),
    // Lean toward image +x is clockwise on screen; a reflection flips it.
    roll: clampUnit((-side * (pose.roll - neutral.roll)) / ranges.roll),
    // Looking toward the subject's left is image +x.
    gazeX: clampUnit((side * gaze.left) / ranges.gaze),
    gazeY: clampUnit(gaze.up / ranges.gaze),
  };
}
