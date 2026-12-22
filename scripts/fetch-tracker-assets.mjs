// Puts the face tracker's runtime files under public/tracker/ so the app runs offline:
// the MediaPipe WASM loader from node_modules, and the face landmarker model (downloaded once).
import { cpSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'tracker');
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const model = join(out, 'face_landmarker.task');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

mkdirSync(out, { recursive: true });
if (!existsSync(wasmSrc)) {
  console.error(`fetch-tracker-assets: ${wasmSrc} is missing; install dependencies first`);
  process.exit(1);
}
cpSync(wasmSrc, join(out, 'wasm'), { recursive: true });

if (existsSync(model) && statSync(model).size > 1_000_000) {
  console.log('fetch-tracker-assets: model already present');
} else {
  const res = await fetch(MODEL_URL);
  if (!res.ok) {
    console.error(`fetch-tracker-assets: model download failed (${res.status})`);
    process.exit(1);
  }
  const tmp = `${model}.part`;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  renameSync(tmp, model);
  console.log(`fetch-tracker-assets: model downloaded (${statSync(model).size} bytes)`);
}
