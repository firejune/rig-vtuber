import { expect, test } from 'bun:test';
import {
  expressionsFromBlendshapes, gazeFromBlendshapes, gazeFromPupils, pupilOffset, poseFromMatrix, tongueScore, toRequest, ZERO_POSE,
} from './face-math.ts';

const rad = (d: number) => (d * Math.PI) / 180;

/** Column-major rotation: R = Rz(roll) * Ry(yaw) * Rx(-pitch-up). */
function rotY(deg: number): number[] {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}
function rotX(deg: number): number[] {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}
function rotZ(deg: number): number[] {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

test('identity matrix reads as a level, forward face', () => {
  const p = poseFromMatrix(rotY(0));
  expect(p.yaw).toBeCloseTo(0, 6);
  expect(p.pitch).toBeCloseTo(0, 6);
  expect(p.roll).toBeCloseTo(0, 6);
});

test('yaw is positive toward image +x', () => {
  expect(poseFromMatrix(rotY(20)).yaw).toBeCloseTo(20, 4);
  expect(poseFromMatrix(rotY(-35)).yaw).toBeCloseTo(-35, 4);
});

test('pitch is positive looking up, roll positive leaning toward image +x', () => {
  // rotX(-15) tips the forward axis toward +y.
  expect(poseFromMatrix(rotX(-15)).pitch).toBeCloseTo(15, 4);
  // rotZ(-10) (clockwise seen from the camera) leans the up axis toward +x.
  expect(poseFromMatrix(rotZ(-10)).roll).toBeCloseTo(10, 4);
});

test('a scaled matrix reads the same angles', () => {
  const m = rotY(20).map((v, i) => (i < 12 ? v * 7.5 : v));
  expect(poseFromMatrix(m).yaw).toBeCloseTo(20, 4);
});

test('mirror: turning to the subject\'s right turns the character viewer-right', () => {
  // Subject's right is image -x: yaw -30 is a full turn.
  const r = toRequest({ yaw: -30, pitch: 10, roll: 0 }, { left: 0, up: 0 });
  expect(r.headX).toBeCloseTo(1, 6);
  expect(r.headY).toBeCloseTo(0.5, 6);
  const unmirrored = toRequest({ yaw: -30, pitch: 10, roll: 0 }, { left: 0, up: 0 }, ZERO_POSE, false);
  expect(unmirrored.headX).toBeCloseTo(-1, 6);
  expect(unmirrored.headY).toBeCloseTo(0.5, 6);
});

test('neutral offset is subtracted and the result clamps', () => {
  const r = toRequest({ yaw: -10, pitch: 5, roll: 3 }, { left: 0, up: 0 }, { yaw: -10, pitch: 5, roll: 3 });
  expect(r).toEqual({ headX: 0, headY: 0, roll: 0, gazeX: 0, gazeY: 0 });
  expect(toRequest({ yaw: 90, pitch: 0, roll: 0 }, { left: 0, up: 0 }).headX).toBe(-1);
});

test('gaze reads the subject\'s left and up from blendshapes', () => {
  const g = gazeFromBlendshapes([
    { categoryName: 'eyeLookOutLeft', score: 0.5 },
    { categoryName: 'eyeLookInRight', score: 0.4 },
    { categoryName: 'eyeLookUpLeft', score: 0.3 },
    { categoryName: 'eyeLookUpRight', score: 0.3 },
    { categoryName: 'jawOpen', score: 0.9 },
  ]);
  expect(g.left).toBeCloseTo(0.45, 6);
  expect(g.up).toBeCloseTo(0.3, 6);
  // Mirror: subject looks left -> character looks viewer-left.
  expect(toRequest(ZERO_POSE, g).gazeX).toBeCloseTo(-0.75, 6);
});

test('expressions read blink, mouth, smile and brows from blendshapes', () => {
  const e = expressionsFromBlendshapes([
    { categoryName: 'eyeBlinkLeft', score: 0.9 },
    { categoryName: 'jawOpen', score: 0.6 },
    { categoryName: 'mouthSmileLeft', score: 0.4 },
    { categoryName: 'mouthSmileRight', score: 0.8 },
    { categoryName: 'browInnerUp', score: 0.2 },
    { categoryName: 'browOuterUpLeft', score: 0.7 },
    { categoryName: 'browOuterUpRight', score: 0.7 },
  ], 0.25);
  expect(e.blinkLeft).toBeCloseTo(0.9, 6);
  expect(e.blinkRight).toBe(0);
  expect(e.mouthOpen).toBeCloseTo(0.6, 6);
  expect(e.smile).toBeCloseTo(0.6, 6);
  expect(e.browUp).toBeCloseTo(0.7, 6);
  expect(e.tongue).toBe(0.25);
});

test('tongue needs an open mouth and a patch redder than the cheeks', () => {
  const skin = [200, 160, 140] as const;
  const tongue = [210, 110, 120] as const;
  expect(tongueScore(tongue, skin, 0.5)).toBe(1);
  expect(tongueScore(skin, skin, 0.5)).toBe(0);
  expect(tongueScore(tongue, skin, 0.05)).toBe(0);
  // Brightness alone does not move the score.
  expect(tongueScore([100, 80, 70], skin, 0.5)).toBe(0);
});

test('pupil offset is zero at the midpoint and independent of image aspect', () => {
  const o = pupilOffset({ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, 4 / 3);
  expect(o.along).toBeCloseTo(0, 9);
  expect(o.across).toBeCloseTo(0, 9);
  const shifted = pupilOffset({ x: 0.53, y: 0.5 }, { x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, 4 / 3);
  expect(shifted.along).toBeCloseTo(0.15, 9);
  // Below the corner line by 10% of eye width, in pixels: 0.2 * (4/3) * 0.1 of image height.
  const below = pupilOffset({ x: 0.5, y: 0.5 + 0.2 * (4 / 3) * 0.1 }, { x: 0.4, y: 0.5 }, { x: 0.6, y: 0.5 }, 4 / 3);
  expect(below.across).toBeCloseTo(0.1, 9);
});

test('pupils shifted toward image right read as looking to the subject\'s left', () => {
  const lm: { x: number; y: number }[] = [];
  // Subject's right eye at image left, subject's left eye at image right.
  lm[33] = { x: 0.30, y: 0.4 }; lm[133] = { x: 0.40, y: 0.4 };
  lm[362] = { x: 0.60, y: 0.4 }; lm[263] = { x: 0.70, y: 0.4 };
  lm[468] = { x: 0.365, y: 0.4 }; lm[473] = { x: 0.665, y: 0.4 };
  const g = gazeFromPupils(lm, 4 / 3)!;
  expect(g.left).toBeCloseTo(0.6, 6);
  expect(g.up).toBeCloseTo(0, 9);
  expect(gazeFromPupils([], 4 / 3)).toBeNull();
});
