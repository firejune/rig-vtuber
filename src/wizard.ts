/**
 * Calibration wizard: asks for one face at a time ("smile!"), counts down, and averages the
 * tracker's blendshapes over a short window. The result is the person's calibration.
 */
import type { Calibration, PresetFile, Shapes } from './presets.ts';

const COUNTDOWN_S = 3;
/** Milliseconds of readings averaged into one capture. */
const CAPTURE_MS = 600;
const STORAGE_KEY = 'rig-vtuber:calibration:v1';

interface Step { id: string; prompt: string }

export function loadCalibration(): Calibration | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return parsed && parsed.neutral && parsed.samples ? (parsed as Calibration) : null;
  } catch {
    return null;
  }
}

function average(frames: Shapes[]): Shapes {
  const out: Shapes = {};
  for (const frame of frames) for (const key in frame) out[key] = (out[key] ?? 0) + frame[key] / frames.length;
  return out;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Wizard {
  private readonly root = document.getElementById('wizard')!;
  private readonly stepEl = document.getElementById('wizard-step')!;
  private readonly promptEl = document.getElementById('wizard-prompt')!;
  private readonly countEl = document.getElementById('wizard-count')!;
  private readonly shootBtn = document.getElementById('wizard-shoot') as HTMLButtonElement;
  private readonly skipBtn = document.getElementById('wizard-skip') as HTMLButtonElement;
  private readonly closeBtn = document.getElementById('wizard-close') as HTMLButtonElement;
  private steps: Step[] = [];
  private index = 0;
  private draft: Calibration = { neutral: {}, samples: {} };
  private busy = false;

  /**
   * `latest` returns the tracker's current blendshapes, or null when no face is seen.
   * `onDone` receives the calibration each time a capture changes it.
   */
  constructor(
    private readonly file: PresetFile,
    private readonly latest: () => Shapes | null,
    private readonly onDone: (calibration: Calibration) => void,
  ) {
    this.shootBtn.addEventListener('click', () => void this.shoot());
    this.skipBtn.addEventListener('click', () => this.next());
    this.closeBtn.addEventListener('click', () => this.close());
  }

  open(existing: Calibration | null): void {
    this.steps = [
      { id: '@neutral', prompt: '힘을 빼고 화면을 바라보세요' },
      { id: '@closed', prompt: '두 눈을 감아 보세요' },
      ...this.file.presets.filter((p) => p.detect.kind === 'sample').map((p) => ({ id: p.id, prompt: p.prompt })),
    ];
    this.draft = existing ? structuredClone(existing) : { neutral: {}, samples: {} };
    this.index = 0;
    this.root.classList.add('open');
    this.show();
  }

  close(): void {
    this.root.classList.remove('open');
  }

  private show(text = ''): void {
    const step = this.steps[this.index];
    this.stepEl.textContent = `${this.index + 1} / ${this.steps.length}`;
    this.promptEl.textContent = step.prompt;
    this.countEl.textContent = text;
    this.shootBtn.disabled = this.busy;
    // The neutral face is the reference for everything else, so it cannot be skipped the first time.
    this.skipBtn.disabled = this.busy || (step.id === '@neutral' && !Object.keys(this.draft.neutral).length);
  }

  private next(): void {
    if (this.index + 1 >= this.steps.length) {
      this.promptEl.textContent = '다 됐어요';
      this.countEl.textContent = '';
      this.stepEl.textContent = '';
      setTimeout(() => this.close(), 900);
      return;
    }
    this.index += 1;
    this.show();
  }

  private async shoot(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (let n = COUNTDOWN_S; n > 0; n--) {
      this.show(String(n));
      await sleep(1000);
    }
    this.show('찍는 중');
    const frames: Shapes[] = [];
    const until = performance.now() + CAPTURE_MS;
    while (performance.now() < until) {
      const shapes = this.latest();
      if (shapes) frames.push({ ...shapes });
      await sleep(33);
    }
    this.busy = false;
    if (frames.length < 3) {
      this.show('얼굴이 안 보여요. 다시 찍어 주세요');
      return;
    }
    const step = this.steps[this.index];
    const captured = average(frames);
    if (step.id === '@neutral') this.draft.neutral = captured;
    else if (step.id === '@closed') this.draft.closed = captured;
    else this.draft.samples[step.id] = captured;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.draft));
    this.onDone(structuredClone(this.draft));
    this.show('✓');
    await sleep(500);
    this.next();
  }
}
