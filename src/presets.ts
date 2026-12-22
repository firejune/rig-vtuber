/**
 * Expression presets: named faces (smile, laugh, yawn...) recognised from the tracker's
 * blendshapes and tied to a rig animation.
 *
 * Two files meet here. The preset file belongs to the character: which presets exist and
 * what each one plays. The calibration belongs to the person: their neutral face and one
 * captured sample per preset, because the same expression reads as different numbers on
 * different faces.
 */

export type Shapes = Record<string, number>;

export interface PresetDetect {
  /** `sample`: distance to the person's captured sample. `rule`: a weighted sum of raw blendshapes. */
  kind: 'sample' | 'rule';
  /** Rule only: blendshape name -> weight. */
  shapes?: Record<string, number>;
  /** Score at which the preset turns on, and the lower score at which it turns off. */
  enter: number;
  exit: number;
  /** Milliseconds the score must stay above `enter` before the preset turns on. */
  minMs?: number;
}

export interface PresetDrive {
  kind: 'animation';
  /** Animation name in the compiled model. A model without it shows the preset as detected and plays nothing. */
  name: string;
  /** `hold`: loops while the preset is on. `once`: plays through each time it turns on. */
  mode: 'hold' | 'once';
  mixMs?: number;
}

export interface PresetDef {
  id: string;
  /** Shown in the panel. */
  label: string;
  /** What the calibration wizard asks the person to do. */
  prompt: string;
  detect: PresetDetect;
  drive?: PresetDrive;
  /** Breaks near-ties between presets that are both on; higher wins. */
  priority?: number;
  /** Live inputs to silence while the preset is on: `brow`. */
  mutes?: string[];
}

export interface PresetFile {
  version: 1;
  /**
   * Eye gate, as shares of the way from the person's neutral blink value to their closed-eye
   * value. Eyes are open or closed, never in between, so a naturally narrow eye stays open.
   */
  eyes: { enter: number; exit: number };
  presets: PresetDef[];
}

export interface Calibration {
  neutral: Shapes;
  /** Eyes held shut. */
  closed?: Shapes;
  /** Preset id -> captured blendshapes. */
  samples: Record<string, Shapes>;
}

export const DEFAULT_PRESETS: PresetFile = {
  version: 1,
  eyes: { enter: 0.6, exit: 0.35 },
  presets: [
    { id: 'smile', label: '미소', prompt: '살짝 미소 지어 보세요',
      detect: { kind: 'sample', enter: 0.6, exit: 0.4, minMs: 120 },
      drive: { kind: 'animation', name: 'expr_smile', mode: 'hold', mixMs: 150 }, priority: 10 },
    { id: 'laugh', label: '크게 웃기', prompt: '크게 웃어 보세요!',
      detect: { kind: 'sample', enter: 0.6, exit: 0.4, minMs: 120 },
      drive: { kind: 'animation', name: 'expr_laugh', mode: 'hold', mixMs: 120 }, priority: 20, mutes: ['brow'] },
    { id: 'sad', label: '슬픔', prompt: '슬픈 표정을 지어 보세요',
      detect: { kind: 'sample', enter: 0.6, exit: 0.4, minMs: 200 },
      drive: { kind: 'animation', name: 'expr_sad', mode: 'hold', mixMs: 200 }, priority: 10, mutes: ['brow'] },
    { id: 'yawn', label: '하품', prompt: '하품하듯 입을 크게 벌려 보세요',
      detect: { kind: 'sample', enter: 0.65, exit: 0.4, minMs: 400 },
      drive: { kind: 'animation', name: 'expr_yawn', mode: 'hold', mixMs: 200 }, priority: 30, mutes: ['brow'] },
    { id: 'suspicious', label: '의심스러움', prompt: '의심스럽다는 표정을 지어 보세요',
      detect: { kind: 'sample', enter: 0.6, exit: 0.4, minMs: 200 },
      drive: { kind: 'animation', name: 'expr_suspicious', mode: 'hold', mixMs: 150 }, priority: 10, mutes: ['brow'] },
  ],
};

/** Gaze and the model's own neutral channel say nothing about the expression. */
const IGNORED = /^(eyeLook|_neutral)/;

function dot(a: Shapes, b: Shapes): number {
  let sum = 0;
  for (const key in a) if (key in b) sum += a[key] * b[key];
  return sum;
}

function minus(a: Shapes, b: Shapes): Shapes {
  const out: Shapes = {};
  for (const key in a) if (!IGNORED.test(key)) out[key] = a[key] - (b[key] ?? 0);
  return out;
}

/**
 * How much of a captured sample the current face shows, 0..1: the share of the way from
 * neutral to the sample, scaled down as the direction of change departs from the sample's.
 */
export function sampleScore(current: Shapes, neutral: Shapes, sample: Shapes): number {
  const d = minus(current, neutral);
  const p = minus(sample, neutral);
  const pp = dot(p, p);
  const dd = dot(d, d);
  if (pp < 1e-4 || dd < 1e-8) return 0;
  const dp = dot(d, p);
  if (dp <= 0) return 0;
  return Math.min(1, dp / pp) * Math.min(1, dp / Math.sqrt(dd * pp));
}

export function ruleScore(current: Shapes, weights: Record<string, number>): number {
  let sum = 0;
  for (const key in weights) sum += (current[key] ?? 0) * weights[key];
  return Math.max(0, Math.min(1, sum));
}

/** Absolute blink values at which one eye closes and reopens. */
export function eyeThresholds(file: PresetFile, calibration: Calibration | null, shape: string): { enter: number; exit: number } {
  const n = calibration?.neutral[shape];
  const c = calibration?.closed?.[shape];
  // Uncalibrated, or a closed capture that barely differs from neutral: fixed values.
  if (n === undefined || c === undefined || c - n < 0.15) return { enter: 0.55, exit: 0.35 };
  return { enter: n + (c - n) * file.eyes.enter, exit: n + (c - n) * file.eyes.exit };
}

/** A near-tie: the lower-scored preset can still win on priority. */
const TIE = 0.1;

export interface PresetState {
  active: PresetDef | null;
  scores: Record<string, number>;
}

/** Picks at most one active preset per reading, with hysteresis and a minimum hold before entering. */
export class PresetEngine {
  private active: PresetDef | null = null;
  private candidate: PresetDef | null = null;
  private candidateSince = 0;

  constructor(readonly file: PresetFile, private calibration: Calibration | null) {}

  setCalibration(calibration: Calibration | null): void {
    this.calibration = calibration;
    this.active = null;
    this.candidate = null;
  }

  score(def: PresetDef, shapes: Shapes): number {
    if (def.detect.kind === 'rule') return ruleScore(shapes, def.detect.shapes ?? {});
    const sample = this.calibration?.samples[def.id];
    return sample && this.calibration ? sampleScore(shapes, this.calibration.neutral, sample) : 0;
  }

  update(shapes: Shapes | null, nowMs: number): PresetState {
    const scores: Record<string, number> = {};
    if (!shapes) {
      this.active = null;
      this.candidate = null;
      return { active: null, scores };
    }
    let best: PresetDef | null = null;
    for (const def of this.file.presets) {
      const s = (scores[def.id] = this.score(def, shapes));
      if (s < def.detect.enter) continue;
      if (!best) best = def;
      else {
        const gap = s - scores[best.id];
        if (gap > TIE || (gap > -TIE && (def.priority ?? 0) > (best.priority ?? 0))) best = def;
      }
    }
    if (this.active && scores[this.active.id] < this.active.detect.exit) this.active = null;
    if (best && best !== this.active) {
      if (this.candidate !== best) {
        this.candidate = best;
        this.candidateSince = nowMs;
      }
      if (nowMs - this.candidateSince >= (best.detect.minMs ?? 0)) {
        this.active = best;
        this.candidate = null;
      }
    } else {
      this.candidate = null;
    }
    return { active: this.active, scores };
  }
}
