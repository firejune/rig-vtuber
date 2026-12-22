import { expect, test } from 'bun:test';
import { DEFAULT_PRESETS, eyeThresholds, PresetEngine, sampleScore, type Calibration } from './presets.ts';

const neutral = { mouthSmileLeft: 0.1, mouthSmileRight: 0.1, jawOpen: 0.05, browDownLeft: 0.2, eyeBlinkLeft: 0.3 };
const smile = { ...neutral, mouthSmileLeft: 0.7, mouthSmileRight: 0.7 };
const laugh = { ...neutral, mouthSmileLeft: 0.8, mouthSmileRight: 0.8, jawOpen: 0.7 };
const yawn = { ...neutral, jawOpen: 0.9 };
const calibration: Calibration = { neutral, closed: { ...neutral, eyeBlinkLeft: 0.8 }, samples: { smile, laugh, yawn } };

test('a sample scores 1 against itself and 0 against neutral or the opposite change', () => {
  expect(sampleScore(smile, neutral, smile)).toBeCloseTo(1, 6);
  expect(sampleScore(neutral, neutral, smile)).toBe(0);
  expect(sampleScore({ ...neutral, mouthSmileLeft: 0, mouthSmileRight: 0 }, neutral, smile)).toBe(0);
});

test('half an expression scores about half, and gaze does not move the score', () => {
  const half = { ...neutral, mouthSmileLeft: 0.4, mouthSmileRight: 0.4 };
  expect(sampleScore(half, neutral, smile)).toBeCloseTo(0.5, 6);
  expect(sampleScore({ ...half, eyeLookOutLeft: 0.9 }, neutral, smile)).toBeCloseTo(0.5, 6);
});

test('the engine separates smile, laugh and yawn', () => {
  const engine = new PresetEngine(DEFAULT_PRESETS, calibration);
  const settle = (shapes: Record<string, number>, from: number) => {
    engine.update(shapes, from);
    return engine.update(shapes, from + 1000).active?.id ?? null;
  };
  expect(settle(neutral, 0)).toBeNull();
  expect(settle(smile, 2000)).toBe('smile');
  expect(settle(laugh, 4000)).toBe('laugh');
  expect(settle(yawn, 6000)).toBe('yawn');
  expect(settle(neutral, 8000)).toBeNull();
});

test('a preset needs its minimum hold before turning on, then holds until below exit', () => {
  const engine = new PresetEngine(DEFAULT_PRESETS, calibration);
  expect(engine.update(smile, 0).active).toBeNull();
  expect(engine.update(smile, 100).active).toBeNull();
  expect(engine.update(smile, 130).active?.id).toBe('smile');
  // 45% of a smile is under enter (0.6) but over exit (0.4): stays on.
  const fading = { ...neutral, mouthSmileLeft: 0.37, mouthSmileRight: 0.37 };
  expect(engine.update(fading, 200).active?.id).toBe('smile');
  const gone = { ...neutral, mouthSmileLeft: 0.2, mouthSmileRight: 0.2 };
  expect(engine.update(gone, 300).active).toBeNull();
});

test('without calibration no sample preset fires', () => {
  const engine = new PresetEngine(DEFAULT_PRESETS, null);
  engine.update(laugh, 0);
  expect(engine.update(laugh, 5000).active).toBeNull();
});

test('eye thresholds sit between the person\'s neutral and closed values', () => {
  // Neutral 0.3 (a narrow eye), closed 0.8: enter 0.3 + 0.5 * 0.6, exit 0.3 + 0.5 * 0.35.
  const t = eyeThresholds(DEFAULT_PRESETS, calibration, 'eyeBlinkLeft');
  expect(t.enter).toBeCloseTo(0.6, 6);
  expect(t.exit).toBeCloseTo(0.475, 6);
  expect(eyeThresholds(DEFAULT_PRESETS, null, 'eyeBlinkLeft')).toEqual({ enter: 0.55, exit: 0.35 });
});
