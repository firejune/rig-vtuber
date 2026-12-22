/**
 * Binds the rig's dial bones (slider constraints in the compiled model) and drives them
 * from normalized requests through critically damped springs.
 *
 * The binding and direction reads follow the rig-c head-turn demo's consumer page
 * (rig-c/rig-c.github.io, demos/head-turn/bundle/app.js, MIT).
 */
import type { FaceRequest } from './face-math.ts';

export type Axis = 'yaw' | 'pitch' | 'roll' | 'body' | 'gazeX' | 'gazeY';

export interface DialBinding {
  bone: string;
  slider: string;
  animation: string;
  channel: string;
  range: readonly [number, number];
}

export type Bindings = Partial<Record<Axis, DialBinding>>;

/** The parsed model document `readModel` returns, as far as this module reads it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ModelDoc = any;

const DIAL_BONES: Record<Axis, readonly string[]> = {
  yaw: ['yaw_dial'],
  pitch: ['pitch_dial'],
  roll: ['roll_dial'],
  body: ['body_yaw_dial', 'body_dial'],
  gazeX: ['gaze_x_dial'],
  gazeY: ['gaze_y_dial'],
};

export function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  const c = Math.max(min, Math.min(max, value));
  return c === 0 ? 0 : c;
}

/** Every axis whose dial bone has exactly one local, non-looping slider. Others are skipped. */
export function readBindings(doc: ModelDoc): { bindings: Bindings; skipped: string[] } {
  const bindings: Bindings = {};
  const skipped: string[] = [];
  const used = new Set<string>();
  for (const axis of Object.keys(DIAL_BONES) as Axis[]) {
    const bone = DIAL_BONES[axis].find((name) => doc.bones.some((b: ModelDoc) => b.name === name));
    if (!bone) continue;
    const matches = doc.constraints.filter(
      (c: ModelDoc) => c.kind === 'slider' && c.record?.kind === 'slider' && c.record.bone === bone,
    );
    const record = matches[0]?.record;
    const duration = record?.timelines?.duration;
    const { from, to, scale } = record ?? {};
    const a = from - to / scale;
    const b = from + (duration - to) / scale;
    const channel = record?.property === 'rotate' ? 'rotation' : record?.property;
    const key = `${bone}/${channel}`;
    const usable =
      matches.length === 1 && record.local && !record.loop &&
      [from, to, scale, duration, a, b].every(Number.isFinite) && scale !== 0 && duration > 0 && a !== b &&
      typeof channel === 'string' && !used.has(key);
    if (!usable) {
      skipped.push(`${axis} (${bone})`);
      continue;
    }
    used.add(key);
    bindings[axis] = {
      bone,
      slider: matches[0].name,
      animation: matches[0].animation,
      channel,
      range: a < b ? [a, b] : [b, a],
    };
  }
  return { bindings, skipped };
}

/** +1 when a growing dial moves the probe bone toward +x / +y in the slider's animation, else -1. */
export function directionSign(doc: ModelDoc, animationName: string | undefined, channel: string): 1 | -1 {
  const anim = doc.animations.find((a: ModelDoc) => a.name === animationName);
  const bones: ModelDoc[] = anim?.timelines?.bones ?? [];
  const probe =
    ['faceshift', 'bodyshift', 'nose', 'eye_r'].map((n) => bones.find((b) => b.name === n)).find(Boolean) ?? bones[0];
  const tl = probe?.timelines.find((t: ModelDoc) => t.kind === channel);
  if (!tl || tl.keys.length < 2) return 1;
  const value = (k: ModelDoc) => k?.values?.[0] ?? k?.value ?? 0;
  return value(tl.keys[tl.keys.length - 1]) < value(tl.keys[0]) ? -1 : 1;
}

function normalizedToDial(n: number, range: readonly [number, number]): number {
  const u = clampRange(n, -1, 1);
  const neutral = clampRange(0, range[0], range[1]);
  return clampRange(neutral + Math.abs(u) * ((u < 0 ? range[0] : range[1]) - neutral), range[0], range[1]);
}

interface Spring { x: number; v: number }

function stepSpring(s: Spring, target: number, dt: number, omega: number): void {
  if (!(dt > 0) || !Number.isFinite(dt)) return;
  const e = s.x - target;
  const tau = omega * dt;
  const exp = Math.exp(-tau);
  const x = target + (e * (1 + tau) + s.v * dt) * exp;
  const v = (s.v * (1 - tau) - omega * omega * dt * e) * exp;
  const settled = Math.abs(x - target) < 1e-9 && Math.abs(v) < 1e-7;
  s.x = settled ? target : x;
  s.v = settled ? 0 : v;
}

export const HEAD_OMEGA = 20;
export const GAZE_OMEGA = 35;
/** Share of the head turn the torso follows. */
export const BODY_FOLLOW = 0.6;

const REQUEST_KEYS = ['headX', 'headY', 'roll', 'gazeX', 'gazeY'] as const;

export class FaceDials {
  readonly bindings: Bindings;
  private readonly direction: { yaw: number; pitch: number; body: number };
  private target: FaceRequest = { headX: 0, headY: 0, roll: 0, gazeX: 0, gazeY: 0 };
  private readonly springs: Record<(typeof REQUEST_KEYS)[number], Spring> = {
    headX: { x: 0, v: 0 }, headY: { x: 0, v: 0 }, roll: { x: 0, v: 0 }, gazeX: { x: 0, v: 0 }, gazeY: { x: 0, v: 0 },
  };
  values: Partial<Record<Axis, number>> = {};

  constructor(doc: ModelDoc, bindings: Bindings) {
    this.bindings = bindings;
    this.direction = {
      yaw: directionSign(doc, bindings.yaw?.animation, 'translatex'),
      pitch: directionSign(doc, bindings.pitch?.animation, 'translatey'),
      body: directionSign(doc, bindings.body?.animation, 'translatex'),
    };
    this.step(0);
  }

  setTarget(request: FaceRequest): void {
    this.target = request;
  }

  /** The hook @rig-c/play calls each pose: writes the dial bones' local channels. */
  readonly adjust = (bones: { bone(name: string): object }): void => {
    for (const axis of Object.keys(this.bindings) as Axis[]) {
      const dial = this.bindings[axis]!;
      (bones.bone(dial.bone) as Record<string, number>)[dial.channel] = clampRange(this.values[axis] ?? 0, dial.range[0], dial.range[1]);
    }
  };

  step(dt: number): void {
    for (const key of REQUEST_KEYS) {
      stepSpring(this.springs[key], this.target[key], dt, key.startsWith('gaze') ? GAZE_OMEGA : HEAD_OMEGA);
    }
    const s = this.springs;
    const normalized: Record<Axis, number> = {
      yaw: s.headX.x * this.direction.yaw,
      pitch: s.headY.x * this.direction.pitch,
      roll: s.roll.x,
      body: s.headX.x * BODY_FOLLOW * this.direction.body,
      gazeX: s.gazeX.x,
      gazeY: s.gazeY.x,
    };
    const values: Partial<Record<Axis, number>> = {};
    for (const axis of Object.keys(this.bindings) as Axis[]) {
      values[axis] = normalizedToDial(normalized[axis], this.bindings[axis]!.range);
    }
    this.values = values;
  }
}
