const STORAGE_KEY = 'oline_wake_templates_v1';
const SAMPLE_RATE = 16000;
const FRAME_LEN = 400; // 25ms at 16kHz
const HOP_LEN = 160; // 10ms at 16kHz
const FFT_SIZE = 512;
const NUM_MEL_FILTERS = 26;
const NUM_MFCC = 13;
const MAX_TEMPLATES = 4;
const DTW_THRESHOLD = 1.38;

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

// Precompute Hamming window, Mel filterbank, and DCT-II matrix once
const HAMMING = new Float32Array(FRAME_LEN);
for (let i = 0; i < FRAME_LEN; i++) {
  HAMMING[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME_LEN - 1));
}

const MEL_BANK: Float32Array[] = (() => {
  const lowMel = hzToMel(80);
  const highMel = hzToMel(7600);
  const bins = new Int32Array(NUM_MEL_FILTERS + 2);
  for (let i = 0; i < bins.length; i++) {
    const mel = lowMel + ((highMel - lowMel) * i) / (NUM_MEL_FILTERS + 1);
    bins[i] = Math.min(FFT_SIZE / 2, Math.floor(((FFT_SIZE + 1) * melToHz(mel)) / SAMPLE_RATE));
  }
  const bank: Float32Array[] = [];
  const half = FFT_SIZE / 2 + 1;
  for (let m = 1; m <= NUM_MEL_FILTERS; m++) {
    const f = new Float32Array(half);
    const left = bins[m - 1];
    const center = bins[m];
    const right = bins[m + 1];
    for (let k = left; k < center; k++) {
      f[k] = (k - left) / Math.max(1, center - left);
    }
    for (let k = center; k <= right; k++) {
      f[k] = (right - k) / Math.max(1, right - center);
    }
    bank.push(f);
  }
  return bank;
})();

const DCT_MATRIX: Float32Array[] = (() => {
  const mat: Float32Array[] = [];
  for (let c = 0; c < NUM_MFCC; c++) {
    const row = new Float32Array(NUM_MEL_FILTERS);
    for (let m = 0; m < NUM_MEL_FILTERS; m++) {
      row[m] = Math.cos((Math.PI * c * (m + 0.5)) / NUM_MEL_FILTERS);
    }
    mat.push(row);
  }
  return mat;
})();

function fftPowerSpectrum(frame: Float32Array): Float32Array {
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  re.set(frame);

  // Bit-reversal permutation
  let j = 0;
  for (let i = 0; i < FFT_SIZE; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
    }
    let m = FFT_SIZE >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k++) {
        const angle = step * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const even = start + k;
        const odd = even + half;
        const tr = wr * re[odd] - wi * im[odd];
        const ti = wr * im[odd] + wi * re[odd];
        re[odd] = re[even] - tr;
        im[odd] = im[even] - ti;
        re[even] += tr;
        im[even] += ti;
      }
    }
  }

  const power = new Float32Array(FFT_SIZE / 2 + 1);
  for (let k = 0; k < power.length; k++) {
    power[k] = (re[k] * re[k] + im[k] * im[k]) / FFT_SIZE;
  }
  return power;
}

/**
 * Trim leading/trailing silence from a 16kHz float32 buffer and extract
 * cepstral-mean-normalized 13-band MFCC frames (max 1.2s prefix).
 */
export function extractMfccFrames(samples: Float32Array, maxSec = 1.2): number[][] {
  // Trim silence (RMS > 0.012)
  let start = 0;
  let end = samples.length;
  const win = 160;
  while (start + win < end) {
    let s = 0;
    for (let i = 0; i < win; i++) s += samples[start + i] * samples[start + i];
    if (Math.sqrt(s / win) > 0.012) break;
    start += win;
  }
  while (end - win > start) {
    let s = 0;
    for (let i = 0; i < win; i++) s += samples[end - 1 - i] * samples[end - 1 - i];
    if (Math.sqrt(s / win) > 0.012) break;
    end -= win;
  }

  const maxLen = Math.min(end, start + Math.floor(maxSec * SAMPLE_RATE));
  const frames: number[][] = [];
  const windowed = new Float32Array(FRAME_LEN);
  const logMel = new Float32Array(NUM_MEL_FILTERS);

  for (let pos = start; pos + FRAME_LEN <= maxLen; pos += HOP_LEN) {
    for (let i = 0; i < FRAME_LEN; i++) {
      windowed[i] = samples[pos + i] * HAMMING[i];
    }
    const power = fftPowerSpectrum(windowed);
    for (let m = 0; m < NUM_MEL_FILTERS; m++) {
      let energy = 1e-10;
      const filt = MEL_BANK[m];
      for (let k = 0; k < power.length; k++) {
        energy += power[k] * filt[k];
      }
      logMel[m] = Math.log(energy);
    }
    const mfcc = new Array<number>(NUM_MFCC);
    for (let c = 0; c < NUM_MFCC; c++) {
      let sum = 0;
      const row = DCT_MATRIX[c];
      for (let m = 0; m < NUM_MEL_FILTERS; m++) {
        sum += logMel[m] * row[m];
      }
      mfcc[c] = sum;
    }
    frames.push(mfcc);
  }

  if (frames.length === 0) return frames;

  // Cepstral Mean & Variance Normalization (CMVN) for mic invariance
  for (let c = 0; c < NUM_MFCC; c++) {
    let mean = 0;
    for (const f of frames) mean += f[c];
    mean /= frames.length;
    let variance = 0;
    for (const f of frames) {
      const d = f[c] - mean;
      variance += d * d;
    }
    const std = Math.sqrt(variance / frames.length) || 1;
    for (const f of frames) {
      f[c] = (f[c] - mean) / std;
    }
  }

  return frames;
}

function frameDistance(a: number[], b: number[]): number {
  let sum = 0;
  // Skip c0 (energy) so matching is volume-invariant
  for (let c = 1; c < NUM_MFCC; c++) {
    const d = a[c] - b[c];
    sum += d * d;
  }
  return Math.sqrt(sum / (NUM_MFCC - 1));
}

/**
 * Subsequence DTW: checks whether `template` appears as a prefix/subsequence
 * inside `utterance` and returns the normalized minimum DTW distance.
 */
function subsequenceDtwDistance(template: number[][], utterance: number[][]): number {
  const n = template.length;
  const m = utterance.length;
  if (n < 8 || m < 8) return Infinity;

  const prev = new Float64Array(m + 1).fill(Infinity);
  const curr = new Float64Array(m + 1).fill(Infinity);
  prev.fill(0); // Free start anywhere in utterance prefix

  for (let i = 1; i <= n; i++) {
    curr[0] = Infinity;
    for (let j = 1; j <= m; j++) {
      const cost = frameDistance(template[i - 1], utterance[j - 1]);
      curr[j] = cost + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    prev.set(curr);
  }

  let best = Infinity;
  for (let j = Math.max(1, Math.floor(n * 0.55)); j <= m; j++) {
    if (prev[j] < best) best = prev[j];
  }
  return best / n;
}

export class OnDeviceWakeWord {
  private templates: number[][][] = [];

  constructor() {
    this.load();
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.templates = parsed.filter((t) => Array.isArray(t) && t.length >= 8);
      }
    } catch {
      this.templates = [];
    }
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.templates));
    } catch {
      // Ignore storage quota errors
    }
  }

  public hasTemplates(): boolean {
    return this.templates.length >= 2;
  }

  public getTemplateCount(): number {
    return this.templates.length;
  }

  public learnFromAudio(samples: Float32Array): boolean {
    const frames = extractMfccFrames(samples, 0.95);
    if (frames.length < 10 || frames.length > 105) return false;
    this.templates.push(frames);
    if (this.templates.length > MAX_TEMPLATES) {
      this.templates.shift();
    }
    this.save();
    return true;
  }

  public reset(): void {
    this.templates = [];
    localStorage.removeItem(STORAGE_KEY);
  }

  public matches(samples: Float32Array): { matched: boolean; score: number; bypassed: boolean } {
    if (!this.hasTemplates()) {
      return { matched: true, score: 0, bypassed: true };
    }
    const frames = extractMfccFrames(samples, 1.35);
    if (frames.length < 8) {
      return { matched: false, score: Infinity, bypassed: false };
    }
    let best = Infinity;
    for (const tpl of this.templates) {
      const dist = subsequenceDtwDistance(tpl, frames);
      if (dist < best) best = dist;
    }
    return { matched: best <= DTW_THRESHOLD, score: best, bypassed: false };
  }
}

export function encodeFloat32Wav16kBase64(samples: Float32Array): string {
  const byteLen = samples.length * 2;
  const buf = new ArrayBuffer(44 + byteLen);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + byteLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, byteLen, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buf);
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
