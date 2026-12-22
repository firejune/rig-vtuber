import { Container, WebGLRenderer } from 'pixi.js';
import { loadModel } from '@rig-c/play';
import { PixiRig } from '@rig-c/pixi';
import { readModel } from 'rig-c/core';
import { FaceDials, readBindings } from './dials.ts';
import { toRequest, ZERO_POSE, ZERO_REQUEST, type HeadPose } from './face-math.ts';
import { startTracker, type FaceReading, type Tracker } from './tracker.ts';

declare global {
  interface Window {
    rigVtuber?: { ready(info: unknown): void };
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

  const renderer = new WebGLRenderer();
  await renderer.init({
    width: window.innerWidth,
    height: window.innerHeight,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
    antialias: true,
    backgroundColor: 0x20232a,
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
    const w = window.innerWidth;
    const h = window.innerHeight;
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
  rig.adjust = dials.adjust;

  const delegate = new URLSearchParams(location.search).get('delegate') === 'cpu' ? 'CPU' : 'GPU';

  // Input: the camera when it is on, the pointer otherwise.
  let tracker: Tracker | null = null;
  let lastReading: FaceReading | null = null;
  let lastSeen = -Infinity;
  let neutral: HeadPose = ZERO_POSE;

  window.addEventListener('pointermove', (event) => {
    if (tracker) return;
    const fx = (event.clientX / window.innerWidth) * 2 - 1;
    const fy = 1 - (event.clientY / window.innerHeight) * 2;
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
      cameraBtn.textContent = '카메라 켜기';
      neutralBtn.disabled = true;
      setStatus('포인터로 움직이는 중');
      return;
    }
    cameraBtn.disabled = true;
    setStatus('카메라를 여는 중');
    try {
      tracker = await startTracker(preview, (reading) => {
        if (!reading) return;
        lastReading = reading;
        lastSeen = performance.now() / 1000;
      }, delegate);
      cameraBtn.textContent = '카메라 끄기';
      neutralBtn.disabled = false;
      setStatus('카메라로 움직이는 중');
    } catch (error) {
      setStatus(`카메라를 열지 못했어요: ${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      cameraBtn.disabled = false;
    }
  });
  neutralBtn.addEventListener('click', () => {
    if (lastReading) neutral = { ...lastReading.pose };
  });
  mirrorBox.addEventListener('change', () => preview.classList.toggle('mirror', mirrorBox.checked));

  let previous = performance.now();
  let renderFps = 0;
  let renderFrames = 0;
  let renderWindow = previous;
  function frame(now: number): void {
    const dt = Math.min(Math.max((now - previous) / 1000, 0), 0.05);
    previous = now;
    if (tracker) {
      const seen = lastReading !== null && now / 1000 - lastSeen < LOST_AFTER;
      dials.setTarget(seen ? toRequest(lastReading!.pose, lastReading!.gaze, neutral, mirrorBox.checked) : ZERO_REQUEST);
      if (!seen && lastReading) setStatus('얼굴을 찾는 중');
      else if (seen) setStatus('카메라로 움직이는 중');
    }
    dials.step(dt);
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
      ...Object.entries(dials.values)
        .map(([axis, value]) => `${axis.padEnd(6)} ${(value >= 0 ? '+' : '−') + Math.abs(value).toFixed(1)}`),
    ].join('\n');
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  cameraBtn.disabled = false;
  setStatus(skipped.length ? `포인터로 움직이는 중 · 못 쓴 다이얼: ${skipped.join(', ')}` : '포인터로 움직이는 중');
  window.rigVtuber?.ready({ dials: Object.keys(bindings), skipped, animations: assets.animations.map((a) => a.name) });
}

main().catch((error) => {
  console.error(error);
  setStatus(`시작하지 못했어요: ${error instanceof Error ? error.message : String(error)}`, true);
  window.rigVtuber?.ready({ error: String(error) });
});
