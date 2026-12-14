import * as THREE from 'three';
import type { OlinEmotion, VisemeCue } from './types.js';

export type MouthShape = [number, number, number, number, number, number, number];

export const SHAPES: Record<string, MouthShape> = {
  neutral: [55, 0.5, 2, 4, 0, 0, 0],
  aa: [58.2, 23.27, 41.27, 9, 1, 0.9, 0],
  ih: [60.7, 13.6, 22.93, 6, 1, 0.5, 0],
  ee: [69.7, 12.93, 15.6, 8, 1, 0, 0.8],
  ou: [19.2, 22.27, 28.93, 0, 0.25, 0.7, 0],
  oh: [35.7, 24.93, 39.6, 0, 0.8, 0.8, 0],
  fv: [52.7, 13.6, 25.6, 6, 1, 0, 0],
  dental: [51.2, 16.93, 31.6, 8, 0.85, 1, 0],
  sz: [63.7, 11.6, 12.93, 4, 1, 0, 1],
  sh: [30.7, 18.6, 28.6, 3, 0.8, 0, 0.8],
  kg: [45.2, 14.27, 30.27, 8, 0.8, 0.5, 0],
  schwa: [37.7, 11.27, 23.93, 5, 0.75, 0.5, 0],
  rr: [40.2, 14.6, 27.27, 7, 0.75, 0.8, 0],
  mbp: [50, 0.15, 0.15, 1, 0, 0, 0],
  laugh: [74, 14, 34, 8, 1, 1, 0],
  crying: [53, 14, 4, -11, 0.4, 0, 0],
};

export const clamp = (n: number, a = 0, b = 1): number => Math.max(a, Math.min(b, n));

function cueIndex(cues: VisemeCue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  if (hi < 0 || t < cues[0].time) return -1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (cues[mid].time <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const mix = (a: MouthShape, b: MouthShape, t: number): MouthShape =>
  a.map((x, i) => x + (b[i] - x) * t) as MouthShape;

const ease = (t: number): number => {
  const c = clamp(t);
  return c * c * (3 - 2 * c);
};

export function articulation(
  cues: VisemeCue[],
  t: number,
  level = 0.8,
  emotion: OlinEmotion | string = 'neutral',
): { name: string; shape: MouthShape } {
  const i = cueIndex(cues, t);
  const name = i < 0 ? 'neutral' : cues[i].viseme;
  const a = SHAPES[name] || SHAPES.neutral;
  let shape: MouthShape = [...a] as MouthShape;

  if (i >= 0) {
    const elapsed = t - cues[i].time;
    const next = cues[i + 1];
    const prev = cues[i - 1];
    const dur = next ? next.time - cues[i].time : 0.09;
    const edge = Math.min(0.038, dur * 0.3);
    if (prev && elapsed < edge && edge > 0) {
      shape = mix(SHAPES[prev.viseme] || SHAPES.neutral, a, 0.5 + 0.5 * ease(elapsed / edge));
    } else if (next && dur - elapsed < edge && edge > 0) {
      shape = mix(a, SHAPES[next.viseme] || SHAPES.neutral, 0.5 * (1 - ease((dur - elapsed) / edge)));
    }
  }

  if (name === 'mbp') {
    shape[1] = Math.min(shape[1], 1);
    shape[2] = Math.min(shape[2], 1);
    shape[4] = 0;
    shape[5] = 0;
    shape[6] = 0;
  }

  const strength = clamp(level);
  shape[1] *= strength;
  shape[2] *= strength;
  if (name !== 'mbp' && name !== 'neutral') {
    if (emotion === 'happy' || emotion === 'helpful' || emotion === 'greeting') shape[3] += 4;
    if (emotion === 'surprised') {
      shape[0] = Math.min(shape[0], 11);
      shape[2] = Math.max(shape[2], 12);
    }
    if (emotion === 'sad' || emotion === 'annoyed' || emotion === 'angry') {
      shape[3] -= emotion === 'sad' ? 4 : 2;
    }
  }
  return { name, shape };
}

export class Envelope {
  value = 0;
  peak = 0.035;

  update(samples: ArrayLike<number>, dt: number): number {
    let ss = 0;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      ss += x * x;
    }
    const rms = Math.sqrt(ss / Math.max(1, samples.length));
    this.peak = Math.max(0.025, rms, this.peak * Math.exp(-dt * 0.8));
    const target = rms < 0.004 ? 0 : clamp((rms - 0.004) / Math.max(0.025, this.peak * 0.8));
    const tau = target > this.value ? 0.035 : 0.1;
    this.value += (target - this.value) * (1 - Math.exp(-dt / tau));
    return this.value;
  }

  reset(): void {
    this.value = 0;
    this.peak = 0.035;
  }
}

export class DynamicMouth {
  private mesh: THREE.Mesh;
  private source: THREE.Texture;
  private base: CanvasImageSource;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private last = '';

  constructor(mesh: THREE.Mesh) {
    this.mesh = mesh;
    const mat = mesh.material as THREE.MeshBasicMaterial;
    if (!mat.map) throw new Error('DynamicMouth mesh has no map');
    this.source = mat.map;
    this.base = this.source.image as CanvasImageSource;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 408;
    this.canvas.height = 204;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Could not create 2D context for DynamicMouth');
    this.ctx = ctx;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.flipY = false;
    this.texture.colorSpace = this.source.colorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;

    const cloned = mat.clone();
    cloned.map = this.texture;
    cloned.needsUpdate = true;
    mesh.material = cloned;
  }

  draw(shape: MouthShape): void {
    const key = shape.map((x) => Math.round(x * 5) / 5).join(',');
    if (key === this.last) return;
    this.last = key;

    const [w, u, d, c, teeth, tongue, bottom] = shape;
    const g = this.ctx;
    g.setTransform(2, 0, 0, 2, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, 204, 102);
    g.drawImage(this.base, 0, 0, 204, 102);

    const x = 102;
    const y = 51;
    const L = x - w;
    const R = x + w;
    const cy = y - c;

    const outline = () => {
      g.beginPath();
      g.moveTo(L, cy);
      g.bezierCurveTo(x - w * 0.55, y - u, x + w * 0.55, y - u, R, cy);
      g.bezierCurveTo(x + w * 0.65, y + d, x - w * 0.65, y + d, L, cy);
      g.closePath();
    };

    if (u + d < 3.5) {
      g.beginPath();
      g.moveTo(L, cy);
      g.quadraticCurveTo(x, y + 3, R, cy);
      g.strokeStyle = '#743a2c';
      g.lineWidth = 3;
      g.lineCap = 'round';
      g.stroke();
    } else {
      outline();
      const fill = g.createLinearGradient(0, y - u, 0, y + d);
      fill.addColorStop(0, '#442020');
      fill.addColorStop(1, '#8a342e');
      g.fillStyle = fill;
      g.fill();
      g.save();
      g.clip();

      if (teeth > 0.04) {
        g.globalAlpha = clamp(teeth);
        g.beginPath();
        g.moveTo(L + 3, cy - 2);
        g.quadraticCurveTo(x, y - u - 2, R - 3, cy - 2);
        g.lineTo(R - 5, cy + Math.min(9, (u + d) * 0.27));
        g.quadraticCurveTo(x, y - u + Math.min(15, (u + d) * 0.36), L + 5, cy + Math.min(9, (u + d) * 0.27));
        g.closePath();
        g.fillStyle = '#fff4e7';
        g.fill();
        g.globalAlpha = 1;
      }

      if (tongue > 0.04) {
        g.globalAlpha = clamp(tongue);
        g.beginPath();
        g.ellipse(x, y + d * 0.6, w * 0.53, Math.max(1, d * 0.29), 0, 0, Math.PI * 2);
        g.fillStyle = '#e88a80';
        g.fill();
        g.globalAlpha = 1;
      }

      if (bottom > 0.04) {
        g.globalAlpha = clamp(bottom);
        g.fillStyle = '#eedbcc';
        g.beginPath();
        g.ellipse(x, y + d * 0.78, w * 0.78, Math.max(1, d * 0.28), 0, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      }

      g.restore();
      outline();
      g.strokeStyle = '#713529';
      g.lineWidth = 2.6;
      g.lineJoin = 'round';
      g.stroke();
    }

    g.globalCompositeOperation = 'destination-in';
    g.drawImage(this.base, 0, 0, 204, 102);
    g.globalCompositeOperation = 'source-over';
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
