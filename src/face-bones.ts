/**
 * Drives the rig's face bones from live expressions, through the same adjust hook as the dials.
 *
 * rig-c/parts builds a blink as a vertical squash of each eye bone with a small brow drop, keyed
 * into the idle loop. Writing those channels each pose makes the character blink when the user
 * does and replaces the baked blink while the camera is on.
 */
import type { Expressions } from './face-math.ts';

/** Eye bone scaleY at a full blink, and the brow drop that goes with it: the values parts keys into idle. */
export const BLINK_SQUASH = 0.12;
export const BLINK_BROW_DROP = 1.2;
/** Brow lift, in rig units, at a full brow raise. */
export const BROW_RAISE = 9;
/** How fast the brows follow the reading, per second. */
export const EXPRESSION_RATE = 45;
/** Seconds an eye takes to shut and to reopen: the timing parts keys into the idle blink. */
export const EYE_CLOSE_S = 0.07;
export const EYE_OPEN_S = 0.16;

export interface EyeThresholds { enter: number; exit: number }

interface FaceBoneNames { eyeL: string; eyeR: string; browL: string; browR: string }

const NAMES: FaceBoneNames = { eyeL: 'eye_l', eyeR: 'eye_r', browL: 'brow_l', browR: 'brow_r' };

export class FaceBones {
  private readonly present: Partial<Record<keyof FaceBoneNames, { name: string; y: number }>> = {};
  private target = { blinkL: 0, blinkR: 0, brow: 0 };
  private value = { blinkL: 0, blinkR: 0, brow: 0 };
  private closed = { left: false, right: false };
  /** Blink values at which the subject's left and right eyes count as closed and as open again. */
  thresholds: { left: EyeThresholds; right: EyeThresholds } = {
    left: { enter: 0.55, exit: 0.35 }, right: { enter: 0.55, exit: 0.35 },
  };
  /** Silences the live brow while a preset owns the face. */
  browMuted = false;
  active = false;

  /** `bones` is the compiled model's bone list (name and setup pose). */
  constructor(bones: readonly { name: string; y?: number }[]) {
    for (const key of Object.keys(NAMES) as (keyof FaceBoneNames)[]) {
      const bone = bones.find((b) => b.name === NAMES[key]);
      if (bone) this.present[key] = { name: bone.name, y: bone.y ?? 0 };
    }
  }

  get bound(): string[] {
    return Object.values(this.present).map((b) => b.name);
  }

  /** With `mirror`, the user's left eye drives the eye on the viewer's left (the character's right). */
  setExpressions(e: Expressions, mirror: boolean): void {
    // Each eye is a gate: closed above `enter`, open again below `exit`, nothing in between.
    const gate = (side: 'left' | 'right', value: number) => {
      const t = this.thresholds[side];
      this.closed[side] = this.closed[side] ? value > t.exit : value >= t.enter;
      return this.closed[side] ? 1 : 0;
    };
    const left = gate('left', e.blinkLeft), right = gate('right', e.blinkRight);
    this.target = { blinkL: mirror ? right : left, blinkR: mirror ? left : right, brow: e.browUp };
  }

  step(dt: number): void {
    const t = Math.max(0, dt);
    for (const key of ['blinkL', 'blinkR'] as const) {
      const toward = this.target[key];
      const rate = t / (toward > this.value[key] ? EYE_CLOSE_S : EYE_OPEN_S);
      this.value[key] = toward > this.value[key] ? Math.min(toward, this.value[key] + rate) : Math.max(toward, this.value[key] - rate);
    }
    const brow = this.browMuted ? 0 : this.target.brow;
    this.value.brow += (brow - this.value.brow) * (1 - Math.exp(-EXPRESSION_RATE * t));
  }

  readonly adjust = (bones: { bone(name: string): object }): void => {
    if (!this.active) return;
    const { blinkL, blinkR, brow } = this.value;
    const write = (key: keyof FaceBoneNames, channel: 'scaleY' | 'y', value: number) => {
      const bone = this.present[key];
      if (bone) (bones.bone(bone.name) as Record<string, number>)[channel] = value;
    };
    write('eyeL', 'scaleY', 1 - blinkL * (1 - BLINK_SQUASH));
    write('eyeR', 'scaleY', 1 - blinkR * (1 - BLINK_SQUASH));
    if (this.present.browL) write('browL', 'y', this.present.browL.y + brow * BROW_RAISE - blinkL * BLINK_BROW_DROP);
    if (this.present.browR) write('browR', 'y', this.present.browR.y + brow * BROW_RAISE - blinkR * BLINK_BROW_DROP);
  };
}
