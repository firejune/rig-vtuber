import { Container, WebGLRenderer } from 'pixi.js';
import { loadModel } from '@rig-c/play';
import { PixiRig } from '@rig-c/pixi';
import { readModel } from 'rig-c/core';
import { FaceDials, readBindings } from './dials.ts';
import { FaceBones } from './face-bones.ts';
import {
  EXPRESSION_THRESHOLDS, toRequest, ZERO_EXPRESSIONS, ZERO_POSE, ZERO_REQUEST, type Expressions, type HeadPose,
} from './face-math.ts';
import { drawOverlay } from './overlay.ts';
import { DEFAULT_PRESETS, eyeThresholds, PresetEngine, type Calibration, type PresetDef, type PresetFile } from './presets.ts';
import { loadCalibration, Wizard } from './wizard.ts';
import { startTracker, type FaceReading, type Tracker } from './tracker.ts';

declare global {
  interface Window {
    rigVtuber?: {
      ready(info: unknown): void;
      saveCapture(label: string, pngDataUrl: string, json: string): Promise<string>;
      setAlwaysOnTop(on: boolean): void;
      setShadow(on: boolean): void;
    };
  }
}

/** Seconds without a face before the character eases back to neutral. */
const LOST_AFTER = 0.5;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stageEl = $('stage');
const statusEl = $('status');
const cameraBtn = $<HTMLButtonElement>('camera');
const neutralBtn = $<HTMLButtonElement>('neutral');
const mirrorBox = $<HTMLInputElement>('mirror');
const preview = $<HTMLVideoElement>('preview');
const readout = $('readout');
const cameraView = $('camera-view');
const overlay = $<HTMLCanvasElement>('overlay');
const expressionsEl = $('expressions');

const EXPRESSION_LABELS: Record<keyof Expressions, string> = {
  blinkLeft: '왼눈 감음',
  blinkRight: '오른눈 감음',
  mouthOpen: '입 벌림',
  tongue: '혀 내밈 (실험)',
  smile: '미소',
  browUp: '눈썹 올림',
  pucker: '입 오므림',
  cheekPuff: '볼 부풀림',
};
const expressionRows = new Map<keyof Expressions, { label: HTMLElement; fill: HTMLElement }>();
for (const key of Object.keys(EXPRESSION_LABELS) as (keyof Expressions)[]) {
  const label = document.createElement('span');
  label.textContent = EXPRESSION_LABELS[key];
  const bar = document.createElement('div');
  bar.className = 'bar';
  const fill = document.createElement('i');
  bar.append(fill);
  expressionsEl.append(label, bar);
  expressionRows.set(key, { label, fill });
}

function showExpressions(values: Expressions): void {
  for (const [key, row] of expressionRows) {
    const value = Math.max(0, Math.min(1, values[key]));
    row.fill.style.width = `${(value * 100).toFixed(0)}%`;
    row.label.classList.toggle('on', value >= EXPRESSION_THRESHOLDS[key]);
  }
}

function setStatus(text: string, error = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', error);
}

async function main(): Promise<void> {
  const modelUrl = new URL('./model/skeleton.model.json', document.baseURI).href;
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error(`모델을 읽지 못했어요 (${response.status})`);
  const modelText = await response.text();
  const assets = await loadModel({ modelUrl, setsUrl: null, regions: 'none' });
  const doc = readModel(modelText, modelUrl);

  const { bindings, skipped } = readBindings(doc);
  const dials = new FaceDials(doc, bindings);
  const faceBones = new FaceBones(JSON.parse(modelText).bones);

  const renderer = new WebGLRenderer();
  await renderer.init({
    width: stageEl.clientWidth,
    height: stageEl.clientHeight,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
    antialias: true,
    backgroundAlpha: 0,
  });
  stageEl.append(renderer.canvas);

  const stage = new Container();
  const rig = new PixiRig(assets, { ticker: null, autoUpdate: false });
  rig.environment({ wind: [0, 0], gravity: [0, 1] });
  stage.addChild(rig);

  const idle = assets.animations.find((a) => a.name === 'idle')?.name ?? assets.animations[0]?.name;
  if (idle) rig.play(idle, { loop: true });
  rig.draw();
  const bounds = rig.bounds() ?? { x: -350, y: -250, width: 700, height: 950 };

  function layout(): void {
    const w = Math.max(1, stageEl.clientWidth);
    const h = Math.max(1, stageEl.clientHeight);
    renderer.resize(w, h);
    const scale = Math.min((w * 0.88) / Math.max(1, bounds.width), (h * 0.88) / Math.max(1, bounds.height));
    rig.scale.set(scale);
    rig.position.set(
      w * 0.5 - (bounds.x + bounds.width * 0.5) * scale,
      h * 0.54 + (bounds.y + bounds.height * 0.5) * scale,
    );
  }
  layout();
  window.addEventListener('resize', layout);
  rig.adjust = (bones) => {
    dials.adjust(bones);
    faceBones.adjust(bones);
  };

  const delegate = new URLSearchParams(location.search).get('delegate') === 'cpu' ? 'CPU' : 'GPU';

  // Input: the camera when it is on, the pointer otherwise.
  let tracker: Tracker | null = null;
  let lastReading: FaceReading | null = null;
  let lastSeen = -Infinity;
  let neutral: HeadPose = ZERO_POSE;
  let neutralPupil = 0;
  const lastSeenNow = () => tracker !== null && lastReading !== null && performance.now() / 1000 - lastSeen < LOST_AFTER;

  window.addEventListener('pointermove', (event) => {
    if (tracker) return;
    const rect = stageEl.getBoundingClientRect();
    const fx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const fy = Math.max(-1, Math.min(1, 1 - ((event.clientY - rect.top) / rect.height) * 2));
    dials.setTarget({ headX: fx, headY: fy, roll: -fx * fy, gazeX: fx, gazeY: fy });
  });
  document.addEventListener('pointerleave', () => {
    if (!tracker) dials.setTarget(ZERO_REQUEST);
  });

  cameraBtn.addEventListener('click', async () => {
    if (tracker) {
      tracker.stop();
      tracker = null;
      lastReading = null;
      dials.setTarget(ZERO_REQUEST);
      drawOverlay(overlay, null);
      showExpressions(ZERO_EXPRESSIONS);
      cameraBtn.textContent = '카메라 켜기';
      neutralBtn.disabled = true;
      setCaptureEnabled(false);
      wizardBtn.disabled = true;
      wizard.close();
      drivePreset(engine.update(null, performance.now()).active);
      showPresets(null, {});
      setStatus('포인터로 움직이는 중');
      return;
    }
    cameraBtn.disabled = true;
    setStatus('카메라를 여는 중');
    try {
      tracker = await startTracker(preview, (reading) => {
        drawOverlay(overlay, reading?.landmarks ?? null);
        showExpressions(reading?.expressions ?? ZERO_EXPRESSIONS);
        if (!reading) return;
        lastReading = reading;
        lastSeen = performance.now() / 1000;
      }, delegate);
      cameraBtn.textContent = '카메라 끄기';
      neutralBtn.disabled = false;
      setCaptureEnabled(Boolean(window.rigVtuber));
      wizardBtn.disabled = false;
      setStatus('카메라로 움직이는 중');
    } catch (error) {
      setStatus(`카메라를 열지 못했어요: ${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      cameraBtn.disabled = false;
    }
  });
  neutralBtn.addEventListener('click', () => {
    if (!lastReading) return;
    neutral = { ...lastReading.pose };
    neutralPupil = lastReading.pupils?.left ?? 0;
  });
  // Presets: the character's preset file (built-in defaults when the model ships none) and the person's calibration.
  const presetFile: PresetFile = await fetch(new URL('./model/presets.json', document.baseURI).href)
    .then((res) => (res.ok ? res.json() : DEFAULT_PRESETS))
    .catch(() => DEFAULT_PRESETS);
  let calibration: Calibration | null = loadCalibration();
  const engine = new PresetEngine(presetFile, calibration);
  // A preset's animation layers on track 1 over the idle loop, which needs the player's multi-track mixer.
  const animationNames = new Set(rig.composed ? assets.animations.map((a) => a.name) : []);
  const presetActiveEl = $('preset-active');
  const presetScoresEl = $('preset-scores');
  const presetRows = new Map<string, { label: HTMLElement; fill: HTMLElement }>();
  for (const def of presetFile.presets) {
    const label = document.createElement('span');
    const playable = def.drive ? animationNames.has(def.drive.name) : false;
    label.textContent = def.label;
    if (!playable) {
      label.classList.add('missing');
      label.title = def.drive ? `리그에 ${def.drive.name} 애니메이션이 없어서 감지만 해요` : '연결된 애니메이션이 없어요';
    }
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    bar.append(fill);
    presetScoresEl.append(label, bar);
    presetRows.set(def.id, { label, fill });
  }
  function applyCalibration(next: Calibration | null): void {
    calibration = next;
    engine.setCalibration(next);
    faceBones.thresholds = {
      left: eyeThresholds(presetFile, next, 'eyeBlinkLeft'),
      right: eyeThresholds(presetFile, next, 'eyeBlinkRight'),
    };
  }
  applyCalibration(calibration);

  let playing: PresetDef | null = null;
  function drivePreset(active: PresetDef | null): void {
    if (active === playing) return;
    const was = playing?.drive, now = active?.drive;
    playing = active;
    faceBones.browMuted = Boolean(active?.mutes?.includes('brow'));
    if (now && animationNames.has(now.name)) {
      rig.play(now.name, { track: 1, loop: now.mode === 'hold', mix: (now.mixMs ?? 0) / 1000 });
    } else if (was && animationNames.has(was.name)) {
      rig.clear(1, { mix: (was.mixMs ?? 0) / 1000 });
    }
  }
  function showPresets(active: PresetDef | null, scores: Record<string, number>): void {
    presetActiveEl.textContent = !calibration ? '맞추기 전' : active ? active.label : '없음';
    for (const [id, row] of presetRows) {
      row.fill.style.width = `${(Math.max(0, Math.min(1, scores[id] ?? 0)) * 100).toFixed(0)}%`;
      row.label.classList.toggle('on', active?.id === id);
    }
  }

  const wizard = new Wizard(presetFile, () => (lastSeenNow() ? lastReading!.shapes : null), applyCalibration);
  const wizardBtn = $<HTMLButtonElement>('wizard-open');
  wizardBtn.addEventListener('click', () => wizard.open(calibration));

  // Output: stage background, always-on-top, and broadcast mode (rig only, panel hidden).
  const backgroundSelect = $<HTMLSelectElement>('background');
  const onTopBox = $<HTMLInputElement>('on-top');
  const hint = $('hint');
  backgroundSelect.addEventListener('change', () => {
    document.body.dataset.bg = backgroundSelect.value;
    // A window shadow would outline the transparent stage.
    window.rigVtuber?.setShadow(backgroundSelect.value !== 'transparent');
  });
  onTopBox.addEventListener('change', () => window.rigVtuber?.setAlwaysOnTop(onTopBox.checked));
  function setBroadcast(on: boolean): void {
    document.body.classList.toggle('broadcast', on);
    layout();
    hint.classList.toggle('show', on);
    if (on) setTimeout(() => hint.classList.remove('show'), 2500);
  }
  $('broadcast').addEventListener('click', () => setBroadcast(true));
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setBroadcast(false);
  });
  (window as unknown as { rigVtuberOutput: unknown }).rigVtuberOutput = {
    set: (bg: string, broadcast: boolean) => {
      backgroundSelect.value = bg;
      backgroundSelect.dispatchEvent(new Event('change'));
      setBroadcast(broadcast);
    },
  };

  // Diagnostic capture: the unmirrored camera frame and everything the tracker read from it.
  const captureButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-capture]')];
  const setCaptureEnabled = (on: boolean) => captureButtons.forEach((b) => (b.disabled = !on));
  let countdown: string | null = null;
  for (const button of captureButtons) {
    button.addEventListener('click', async () => {
      if (!tracker || !window.rigVtuber) return;
      setCaptureEnabled(false);
      for (let n = 3; n > 0; n--) {
        countdown = `${button.textContent} 캡처까지 ${n}`;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      const reading = lastReading;
      const shot = document.createElement('canvas');
      shot.width = preview.videoWidth;
      shot.height = preview.videoHeight;
      shot.getContext('2d')!.drawImage(preview, 0, 0);
      const saved = await window.rigVtuber.saveCapture(
        button.dataset.capture!,
        shot.toDataURL('image/png'),
        JSON.stringify({ label: button.dataset.capture, width: shot.width, height: shot.height, ...reading }),
      );
      countdown = `저장: ${saved.split('/').pop()}`;
      setTimeout(() => (countdown = null), 2000);
      setCaptureEnabled(tracker !== null);
    });
  }

  mirrorBox.addEventListener('change', () => cameraView.classList.toggle('mirror', mirrorBox.checked));

  // Test hook: hold a fixed set of expressions on the rig without a camera.
  let debugExpressions: Expressions | null = null;
  (window as unknown as { rigVtuberDebug: unknown }).rigVtuberDebug = {
    setExpressions: (e: Partial<Expressions> | null) => {
      debugExpressions = e ? { ...ZERO_EXPRESSIONS, ...e } : null;
    },
  };

  let previous = performance.now();
  let renderFps = 0;
  let renderFrames = 0;
  let renderWindow = previous;
  function frame(now: number): void {
    const dt = Math.min(Math.max((now - previous) / 1000, 0), 0.05);
    previous = now;
    if (tracker) {
      const seen = lastReading !== null && now / 1000 - lastSeen < LOST_AFTER;
      if (seen) {
        // Horizontal gaze follows the pupils; vertical stays on the blendshapes, as eyelids move the corner line.
        const r = lastReading!;
        const gaze = r.pupils ? { left: r.pupils.left - neutralPupil, up: r.gaze.up } : r.gaze;
        dials.setTarget(toRequest(r.pose, gaze, neutral, mirrorBox.checked));
        faceBones.setExpressions(r.expressions, mirrorBox.checked);
        const state = engine.update(r.shapes, now);
        drivePreset(state.active);
        showPresets(state.active, state.scores);
      } else {
        drivePreset(engine.update(null, now).active);
        showPresets(null, {});
        dials.setTarget(ZERO_REQUEST);
        faceBones.setExpressions(ZERO_EXPRESSIONS, mirrorBox.checked);
      }
      if (countdown) setStatus(countdown);
      else if (!seen && lastReading) setStatus('얼굴을 찾는 중');
      else if (seen) setStatus('카메라로 움직이는 중');
    }
    // The camera owns the face bones while it is on; otherwise the idle loop's own blink plays.
    faceBones.active = tracker !== null || debugExpressions !== null;
    if (debugExpressions) faceBones.setExpressions(debugExpressions, false);
    dials.step(dt);
    faceBones.step(dt);
    rig.advance(dt);
    renderer.render({ container: stage });
    renderFrames += 1;
    if (now - renderWindow >= 1000) {
      renderFps = (renderFrames * 1000) / (now - renderWindow);
      renderFrames = 0;
      renderWindow = now;
    }
    const stats = tracker?.stats();
    readout.textContent = [
      `화면 ${renderFps.toFixed(0)} fps`,
      ...(stats ? [`카메라 ${stats.fps.toFixed(0)} fps · 인식 ${stats.detectMs.toFixed(1)} ms`,
        `${stats.width}×${stats.height} · ${stats.delegate}`] : []),
      ...(tracker && lastReading?.pupils ? [`동공 좌우 ${(lastReading.pupils.left - neutralPupil).toFixed(2)} · 상하 ${lastReading.pupils.up.toFixed(2)}`] : []),
      ...Object.entries(dials.values)
        .map(([axis, value]) => `${axis.padEnd(6)} ${(value >= 0 ? '+' : '−') + Math.abs(value).toFixed(1)}`),
    ].join('\n');
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  cameraBtn.disabled = false;
  setStatus(skipped.length ? `포인터로 움직이는 중 · 못 쓴 다이얼: ${skipped.join(', ')}` : '포인터로 움직이는 중');
  window.rigVtuber?.ready({ dials: Object.keys(bindings), skipped, faceBones: faceBones.bound, animations: assets.animations.map((a) => a.name) });
}

main().catch((error) => {
  console.error(error);
  setStatus(`시작하지 못했어요: ${error instanceof Error ? error.message : String(error)}`, true);
  window.rigVtuber?.ready({ error: String(error) });
});
