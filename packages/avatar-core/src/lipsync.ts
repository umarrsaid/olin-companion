import type { TimelineResult, VisemeCue, VisemeName, WordAnchor } from './types.js';

export const VISEMES: Exclude<VisemeName, 'neutral'>[] = [
  'aa', 'ih', 'ee', 'ou', 'oh', 'mbp', 'fv', 'dental', 'sz', 'sh', 'kg', 'schwa', 'rr',
];

const CHAR_MAP: Record<string, VisemeName> = {
  a: 'aa', i: 'ih', e: 'ee', é: 'ee', è: 'ee', ê: 'schwa', ə: 'schwa',
  u: 'ou', o: 'oh', m: 'mbp', b: 'mbp', p: 'mbp', f: 'fv', v: 'fv',
  t: 'dental', d: 'dental', n: 'dental', l: 'dental', s: 'sz', z: 'sz',
  c: 'sh', j: 'sh', k: 'kg', g: 'kg', q: 'kg', x: 'sz', h: 'schwa',
  r: 'rr', w: 'ou', y: 'ih',
};

const DIGRAPH: Record<string, VisemeName> = {
  ng: 'kg', ny: 'dental', sy: 'sh', kh: 'kg', sh: 'sh', ch: 'sh', th: 'dental', ph: 'fv', zh: 'sh',
};

const WEIGHT: Record<VisemeName, number> = {
  aa: 1.35, ih: 1.2, ee: 1.25, ou: 1.3, oh: 1.3, schwa: 1,
  mbp: 0.75, fv: 0.85, dental: 0.75, sz: 0.95, sh: 0.95, kg: 0.65, rr: 0.8, neutral: 0.6,
};

const SCHWA_WORDS = new Set([
  'saya', 'sedang', 'dengan', 'ke', 'se', 'te', 'pe', 'be', 'ter', 'per', 'ber', 'telah',
  'segera', 'selamat', 'semua', 'terima', 'tentang', 'kenapa', 'kepada', 'mereka', 'setelah',
  'sebelum', 'sekarang', 'bekerja', 'membantu', 'menyiapkan', 'memerlukan', 'mengecek', 'jelas',
  'sesuai', 'kembali', 'benar', 'berikut', 'tersebut', 'pelayanan', 'pesan', 'senang', 'selesai',
  'teman', 'detik',
]);

const DIGITS = ['nol', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan'];

const IPA_MAP: Record<string, VisemeName> = {
  a: 'aa', ɑ: 'aa', æ: 'aa', i: 'ih', ɪ: 'ih', e: 'ee', ɛ: 'ee', u: 'ou', ʊ: 'ou',
  o: 'oh', ɔ: 'oh', ə: 'schwa', ɐ: 'schwa', ɜ: 'schwa', m: 'mbp', b: 'mbp', p: 'mbp',
  f: 'fv', v: 'fv', t: 'dental', d: 'dental', n: 'dental', l: 'dental', θ: 'dental', ð: 'dental',
  s: 'sz', z: 'sz', ʃ: 'sh', ʒ: 'sh', tʃ: 'sh', dʒ: 'sh', 't͡ʃ': 'sh', 'd͡ʒ': 'sh',
  ɲ: 'dental', ŋ: 'kg', k: 'kg', g: 'kg', ɡ: 'kg', x: 'kg', r: 'rr', ɾ: 'rr', ɹ: 'rr',
  h: 'schwa', w: 'ou', j: 'ih', sil: 'neutral', sp: 'neutral', pau: 'neutral', rest: 'neutral',
};

export function wordVisemes(word: string): VisemeName[] {
  const s = word.toLowerCase().normalize('NFC').replace(/\d/g, (d) => DIGITS[+d] ?? d);
  const seq: VisemeName[] = [];
  for (let i = 0; i < s.length; i++) {
    const pair = s.slice(i, i + 2);
    let v: VisemeName | undefined;
    if (DIGRAPH[pair]) {
      v = DIGRAPH[pair];
      i++;
    } else if (
      s[i] === 'e' &&
      (SCHWA_WORDS.has(word.toLowerCase()) || /^(ber|ter|per|men|mem|peng|pen|se|ke)/.test(s)) &&
      i < 4
    ) {
      v = 'schwa';
    } else {
      v = CHAR_MAP[s[i]];
    }
    if (v) seq.push(v);
  }
  return seq.length ? seq : ['neutral'];
}

export function buildTimeline(text: string, rate = 1): TimelineResult {
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const cues: VisemeCue[] = [];
  const anchors: WordAnchor[] = [];
  let t = 0;
  const unit = 0.085 / Math.max(0.5, Math.min(2, rate));
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const idx = w.index ?? 0;
    anchors.push({ index: idx, time: t, word: w[0] });
    for (const v of wordVisemes(w[0])) {
      cues.push({ time: t, viseme: v });
      t += unit * WEIGHT[v];
    }
    const end = idx + w[0].length;
    const nextIdx = words[i + 1]?.index ?? text.length;
    const sep = text.slice(end, nextIdx);
    cues.push({ time: t, viseme: 'neutral' });
    t += unit * (/[.!?]/.test(sep) ? 3 : /[,;:]/.test(sep) ? 1.8 : 0.55);
  }
  return { cues, anchors, duration: t };
}

export function visemeAt(cues: VisemeCue[], t: number): VisemeName {
  if (!cues.length || t < cues[0].time) return 'neutral';
  let a = 0;
  let b = cues.length - 1;
  while (a < b) {
    const m = Math.ceil((a + b) / 2);
    if (cues[m].time <= t) a = m;
    else b = m - 1;
  }
  return cues[a].viseme;
}

export function normalizeCues(input: unknown): VisemeCue[] {
  const raw = Array.isArray(input) ? input : (input as { cues?: unknown[] })?.cues;
  if (!Array.isArray(raw) || !raw.length) {
    throw new Error('JSON harus berisi array cues');
  }
  const validSet = new Set<string>(['neutral', ...VISEMES]);
  return raw
    .map((c: any) => {
      const t = c.time ?? c.start ?? (c.timeMs != null ? c.timeMs / 1000 : NaN);
      const v: string = c.viseme ?? IPA_MAP[c.phoneme];
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || !validSet.has(v)) {
        throw new Error('Cue tidak valid: ' + JSON.stringify(c));
      }
      return { time: t, viseme: v as VisemeName };
    })
    .sort((a, b) => a.time - b.time);
}

export function inferEmotionFromText(
  text: string,
): 'happy' | 'thinking' | 'sad' | 'surprised' | 'helpful' | 'neutral' {
  const low = text.toLowerCase();
  if (/(\bwah\b|\bwow\b|\bastaga\b|\bkaget\b|\bserius\b|\bternyata\b|😮|😲|🤯|\?!)/.test(low)) {
    return 'surprised';
  }
  if (/(\bsiap bantu\b|\bsilakan\b|\bberikut\b|\bcaranya\b|\blangkah\b|\bdengan senang hati\b)/.test(low)) {
    return 'helpful';
  }
  if (/(\bhalo\b|\bselamat\b|\bsenangs?\b|\bberhasil\b|\bsukses\b|😊|🎉)/.test(low)) return 'happy';
  if (/(\bmaaf\b|\bgagal\b|\bterkendala\b|\berror\b|\bmohon maaf\b)/.test(low)) return 'sad';
  if (/(\bcek\b|\bperiksa\b|\btunggu\b|\banalisis\b)/.test(low)) return 'thinking';
  return 'neutral';
}
