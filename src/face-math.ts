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

/** Expression strengths, each 0..1. "Left" and "Right" are the subject's own sides. */
export interface Expressions {
  blinkLeft: number;
  blinkRight: number;
  mouthOpen: number;
  smile: number;
  browUp: number;
  pucker: number;
  cheekPuff: number;
  /** Not a blendshape: read from mouth-area colour, see `tongueScore`. */
  tongue: number;
}

export const ZERO_EXPRESSIONS: Expressions = {
  blinkLeft: 0, blinkRight: 0, mouthOpen: 0, smile: 0, browUp: 0, pucker: 0, cheekPuff: 0, tongue: 0,
};

/** Strength at which an expression counts as detected. */
export const EXPRESSION_THRESHOLDS: Expressions = {
  blinkLeft: 0.5, blinkRight: 0.5, mouthOpen: 0.3, smile: 0.5, browUp: 0.5, pucker: 0.6, cheekPuff: 0.5, tongue: 0.5,
};

export function expressionsFromBlendshapes(
  categories: readonly { categoryName: string; score: number }[],
  tongue = 0,
): Expressions {
  const s: Record<string, number> = {};
  for (const c of categories) s[c.categoryName] = c.score;
  const v = (name: string) => s[name] ?? 0;
  return {
    blinkLeft: v('eyeBlinkLeft'),
    blinkRight: v('eyeBlinkRight'),
    mouthOpen: v('jawOpen'),
    smile: (v('mouthSmileLeft') + v('mouthSmileRight')) / 2,
    browUp: Math.max(v('browInnerUp'), (v('browOuterUpLeft') + v('browOuterUpRight')) / 2),
    pucker: v('mouthPucker'),
    cheekPuff: v('cheekPuff'),
    tongue,
  };
}

export type Rgb = readonly [number, number, number];

/** Share of red over green in a colour, brightness-normalized. Skin is mildly positive; a tongue is higher. */
export function redness([r, g, b]: Rgb): number {
  const sum = r + g + b;
  return sum > 0 ? (r - g) / sum : 0;
}

/** Redness the patch below the lower lip must exceed the cheeks by before it starts to count. */
export const TONGUE_FLOOR = 0.03;
/** Excess redness, above the floor, that reads as a fully extended tongue. */
export const TONGUE_SPAN = 0.07;

/**
 * Tongue-out strength from colour. MediaPipe's blendshapes carry no tongue channel, so this
 * compares the patch just below the lower lip (covered by an extended tongue) with cheek skin.
 * It needs an open mouth: a closed mouth scores zero whatever the colours.
 */
export function tongueScore(belowLip: Rgb, cheek: Rgb, mouthOpen: number): number {
  if (!(mouthOpen > 0.1)) return 0;
  const excess = redness(belowLip) - redness(cheek) - TONGUE_FLOOR;
  return Math.max(0, Math.min(1, excess / TONGUE_SPAN));
}

export interface Point { x: number; y: number }

/** Face mesh indices. "Left" is the subject's left eye, which sits at image right in the unmirrored frame. */
export const PUPIL_LEFT = 473, PUPIL_RIGHT = 468;
const EYE_LEFT_INNER = 362, EYE_LEFT_OUTER = 263, EYE_RIGHT_OUTER = 33, EYE_RIGHT_INNER = 133;

/** Pupil travel along the eye, as a share of eye width, that reads as a gaze of 0.6 (a full dial). */
export const PUPIL_SPAN = 0.15;

/**
 * Where the pupil sits between the eye corners. `along` is 0 at the midpoint and grows toward
 * `to`; `across` is the perpendicular offset, positive toward image down. Both are shares of eye width.
 */
export function pupilOffset(pupil: Point, from: Point, to: Point, aspect: number): { along: number; across: number } {
  const ax = (to.x - from.x) * aspect, ay = to.y - from.y;
  const px = (pupil.x - from.x) * aspect, py = pupil.y - from.y;
  const len2 = ax * ax + ay * ay;
  if (!(len2 > 0)) return { along: 0, across: 0 };
  return { along: (px * ax + py * ay) / len2 - 0.5, across: (ax * py - ay * px) / len2 };
}

/**
 * Gaze from the pupil centres. `left` is on the same scale as `gazeFromBlendshapes` (0.6 is a full dial);
 * `up` is the raw perpendicular share, kept for reading only since eyelids move the corner line.
 * `aspect` is the camera image's width over height.
 */
export function gazeFromPupils(landmarks: readonly Point[], aspect: number): Gaze | null {
  const need = [PUPIL_LEFT, PUPIL_RIGHT, EYE_LEFT_INNER, EYE_LEFT_OUTER, EYE_RIGHT_OUTER, EYE_RIGHT_INNER];
  if (need.some((i) => !landmarks[i])) return null;
  // Each eye is measured from its image-left corner to its image-right corner.
  const l = pupilOffset(landmarks[PUPIL_LEFT], landmarks[EYE_LEFT_INNER], landmarks[EYE_LEFT_OUTER], aspect);
  const r = pupilOffset(landmarks[PUPIL_RIGHT], landmarks[EYE_RIGHT_OUTER], landmarks[EYE_RIGHT_INNER], aspect);
  return { left: (((l.along + r.along) / 2) / PUPIL_SPAN) * 0.6, up: -(l.across + r.across) / 2 };
}
