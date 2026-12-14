import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DynamicMouth, Envelope, articulation } from './dynamic-mouth.js';
import { buildTimeline } from './lipsync.js';
import type { CompanionState, OlinEmotion, VisemeCue } from './types.js';

export interface SpeakChunk {
  text: string;
  audioBase64?: string;
  mimeType?: string;
  cues?: VisemeCue[];
  durationSec?: number;
  emotion?: OlinEmotion;
  isFinal?: boolean;
}

export interface OlinStageOptions {
  container: HTMLElement;
  modelUrl: string;
  transparent?: boolean;
  backgroundColor?: number;
  zoom?: 'full' | 'bust';
  onLoaded?: (info: { clips: number; visemes: number }) => void;
  onError?: (err: Error) => void;
  onSpeechEnd?: () => void;
}

export class OlinAvatarStage {
  private container: HTMLElement;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;
  private renderer: THREE.WebGLRenderer;
  private resizeObserver: ResizeObserver;
  private clock = new THREE.Clock();

  private model: THREE.Group | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private clips: THREE.AnimationClip[] = [];
  private action: THREE.AnimationAction | null = null;
  private faces = new Map<string, Array<[THREE.Mesh, number]>>();
  private dynamicMouth: DynamicMouth | null = null;

  private state: CompanionState = 'idle';
  private emotion: OlinEmotion = 'neutral';
  private zoomMode: 'full' | 'bust' = 'full';
  private blinkAt = performance.now() + 2200;
  private rafId = 0;

  // Speech / Audio Lip-Sync runtime
  private audioEl: HTMLAudioElement;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Float32Array<ArrayBuffer> | null = null;
  private envelope = new Envelope();
  private activeCues: VisemeCue[] = [];
  private simStartAt = 0;
  private simDuration = 0;
  private speakingActive = false;
  private speakingWithAudio = false;
  private objectUrl: string | null = null;
  private speakQueue: SpeakChunk[] = [];
  private speechToken = 0;
  private onSpeechEnd?: () => void;

  // Hit-testing for transparent desktop click-through
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();

  constructor(private opts: OlinStageOptions) {
    this.container = opts.container;
    this.zoomMode = opts.zoom ?? 'full';
    this.onSpeechEnd = opts.onSpeechEnd;

    this.scene = new THREE.Scene();
    if (!opts.transparent && opts.backgroundColor !== undefined) {
      this.scene.background = new THREE.Color(opts.backgroundColor);
    }

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 50);
    this.camera.position.set(0, 0.8, 4);
    this.camera.lookAt(0, 0.8, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: Boolean(opts.transparent),
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);

    this.audioEl = new Audio();
    this.audioEl.addEventListener('ended', () => this.finishCurrentChunk());

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.resize();

    void this.loadModel(opts.modelUrl);
    this.startLoop();
  }

  private async loadModel(url: string): Promise<void> {
    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(url);

      if (this.model) {
        this.dynamicMouth?.dispose();
        this.dynamicMouth = null;
        this.mixer?.stopAllAction();
        this.scene.remove(this.model);
      }

      this.model = gltf.scene;
      this.scene.add(this.model);
      this.mixer = new THREE.AnimationMixer(this.model);
      this.clips = gltf.animations || [];
      this.faces.clear();

      this.model.traverse((obj) => {
        obj.frustumCulled = false;
        const mesh = obj as THREE.Mesh;
        const dict = mesh.morphTargetDictionary;
        if (dict) {
          for (const [name, idx] of Object.entries(dict)) {
            if (!this.faces.has(name)) this.faces.set(name, []);
            this.faces.get(name)!.push([mesh, idx]);
          }
        }
      });

      const dmEntry = this.faces.get('mouth_dynamic')?.[0]?.[0];
      if (dmEntry) {
        this.dynamicMouth = new DynamicMouth(dmEntry);
      }

      this.playClip('idle');
      this.opts.onLoaded?.({ clips: this.clips.length, visemes: this.faces.size });
    } catch (err) {
      this.opts.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  public resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    const size = this.zoomMode === 'bust' ? 0.88 : Math.max(1.82, (1.52 * h) / w);
    this.camera.left = (-size * w) / h / 2;
    this.camera.right = (size * w) / h / 2;
    this.camera.top = size / 2;
    this.camera.bottom = -size / 2;
    this.camera.position.y = this.zoomMode === 'bust' ? 1.24 : 0.8;
    this.camera.lookAt(0, this.camera.position.y, 0);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  public setZoom(mode: 'full' | 'bust'): void {
    this.zoomMode = mode;
    this.resize();
  }

  public setState(nextState: CompanionState): void {
    this.state = nextState;
    if (nextState === 'idle') {
      this.playClip('idle');
    } else if (nextState === 'listening') {
      this.playClip('listening') || this.playClip('idle');
    } else if (nextState === 'thinking') {
      this.playClip('thinking');
    } else if (nextState === 'speaking') {
      this.playClip('speaking');
    }
  }

  public setEmotion(nextEmotion: OlinEmotion): void {
    this.emotion = nextEmotion;
    if (this.state === 'idle' || nextEmotion === 'greeting' || nextEmotion === 'helpful') {
      const clipFallback = nextEmotion === 'helpful' ? 'greeting' : 'idle';
      this.playClip(nextEmotion) || this.playClip(clipFallback) || this.playClip('idle');
    }
  }

  /**
   * Returns true if the screen coordinate `(clientX, clientY)` falls within OLIN's
   * projected 2D screen bounds (reliable for SkinnedMesh without raycast misses).
   */
  public isPointOverAvatar(clientX: number, clientY: number): boolean {
    if (!this.model) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;

    // Project OLIN's canonical standing bounds (X: [-0.34, 0.34], Y: [0.0, 1.66])
    const corners = [
      new THREE.Vector3(-0.34, 0.0, 0),
      new THREE.Vector3(0.34, 1.66, 0),
    ];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of corners) {
      p.project(this.camera);
      const sx = rect.left + ((p.x + 1) * 0.5) * rect.width;
      const sy = rect.top + ((1 - p.y) * 0.5) * rect.height;
      minX = Math.min(minX, sx);
      maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy);
      maxY = Math.max(maxY, sy);
    }
    return clientX >= minX && clientX <= maxX && clientY >= minY && clientY <= maxY;
  }

  public async speak(params: SpeakChunk): Promise<void> {
    if (this.speakingActive || this.speakQueue.length > 0) {
      this.speakQueue.push(params);
      return;
    }
    await this.playChunk(params);
  }

  private finishCurrentChunk(): void {
    if (!this.speakingActive && this.speakQueue.length === 0) return;
    const next = this.speakQueue.shift();
    if (next) {
      void this.playChunk(next);
      return;
    }
    this.stopSpeaking(true);
  }

  private async playChunk(params: SpeakChunk): Promise<void> {
    const token = ++this.speechToken;
    this.audioEl.pause();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.envelope.reset();

    if (params.emotion) this.emotion = params.emotion;
    const timeline = buildTimeline(params.text, 1.05);
    this.activeCues = params.cues?.length ? params.cues : timeline.cues;
    this.simDuration = params.durationSec && params.durationSec > 0 ? params.durationSec : timeline.duration;
    this.simStartAt = performance.now();
    this.speakingActive = true;
    this.speakingWithAudio = Boolean(params.audioBase64);
    this.setState('speaking');

    if (params.audioBase64) {
      try {
        const bytes = Uint8Array.from(atob(params.audioBase64), (c) => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: params.mimeType || 'audio/mpeg' });
        if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = URL.createObjectURL(blob);
        this.audioEl.src = this.objectUrl;
        await this.ensureAudioAnalyser();
        if (token !== this.speechToken) return;
        await this.audioEl.play();
        if (token !== this.speechToken) {
          this.audioEl.pause();
        }
        return;
      } catch {
        if (token !== this.speechToken) return;
        // Fall through to Web Speech / timeline simulation if audio playback is blocked
      }
    }

    // Never mix robotic Web Speech API mid-response when real Edge TTS audio is active/expected
    if (params.audioBase64 === '') {
      this.simStartAt = performance.now();
      return;
    }

    // Fallback: Web Speech API + timeline lipsync
    this.speakingActive = true;
    this.speakingWithAudio = false;
    this.simStartAt = performance.now();

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(params.text);
      u.lang = 'id-ID';
      u.rate = 1.15;
      u.onend = () => {
        if (token === this.speechToken) this.finishCurrentChunk();
      };
      u.onerror = () => {
        if (token === this.speechToken) this.finishCurrentChunk();
      };
      window.speechSynthesis.speak(u);
    }
  }

  public stopSpeaking(notify = true): void {
    this.speechToken++;
    this.speakQueue.length = 0;
    this.speakingActive = false;
    this.speakingWithAudio = false;
    this.audioEl.pause();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.envelope.reset();
    if (this.state === 'speaking') {
      this.setState('idle');
    }
    if (notify) this.onSpeechEnd?.();
  }

  private async ensureAudioAnalyser(): Promise<void> {
    if (!this.audioCtx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.audioCtx = new AC();
      const src = this.audioCtx.createMediaElementSource(this.audioEl);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      src.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);
      this.samples = new Float32Array(this.analyser.fftSize);
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
  }

  private playClip(name: string): boolean {
    if (!this.mixer) return false;
    const clip = this.clips.find((c) => c.name === `${name}_body`) || this.clips.find((c) => c.name === name);
    if (!clip) return false;
    const next = this.mixer.clipAction(clip);
    if (this.action === next && next.isRunning()) return true;
    next.reset().setLoop(THREE.LoopRepeat, Infinity).play();
    if (this.action) next.crossFadeFrom(this.action, 0.18, false);
    this.action = next;
    this.mixer.update(0);
    return true;
  }

  private applyFaces(viseme: string, blink: boolean, shape: ReturnType<typeof articulation>['shape'] | null): void {
    const active = new Set<string>();
    const useDyn = viseme !== 'neutral' && Boolean(this.dynamicMouth) && Boolean(shape);
    if (useDyn && shape) {
      active.add('mouth_dynamic');
      this.dynamicMouth!.draw(shape);
    } else if (viseme !== 'neutral') {
      active.add(viseme);
    }

    if (this.emotion !== 'neutral' && !useDyn && !this.speakingActive) {
      if (this.faces.has(this.emotion)) {
        active.add(this.emotion);
      } else if (this.emotion === 'helpful') {
        active.add('happy');
      } else if (this.emotion === 'surprised') {
        active.add('oh');
      }
    }
    if (['sad', 'angry', 'annoyed', 'thinking'].includes(this.emotion)) {
      active.add(`${this.emotion}_brow_L`);
      active.add(`${this.emotion}_brow_R`);
    }
    if (blink) active.add('blink');

    for (const [name, entries] of this.faces) {
      const w = active.has(name) ? 1 : 0;
      for (const [mesh, idx] of entries) {
        if (mesh.morphTargetInfluences) {
          mesh.morphTargetInfluences[idx] = w;
        }
      }
    }
  }

  private startLoop(): void {
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.mixer?.update(dt);

      const now = performance.now();
      let blink = false;
      if (now >= this.blinkAt && now < this.blinkAt + 125) blink = true;
      if (now >= this.blinkAt + 125) this.blinkAt = now + 2100 + Math.random() * 1900;

      let viseme = 'neutral';
      let shape: ReturnType<typeof articulation>['shape'] | null = null;

      if (this.speakingActive) {
        let t = 0;
        let level = 0.82;
        if (this.speakingWithAudio) {
          t = this.audioEl.currentTime;
          if (this.analyser && this.samples) {
            this.analyser.getFloatTimeDomainData(this.samples);
            level = Math.max(0.25, this.envelope.update(this.samples, dt));
          }
        } else {
          t = (now - this.simStartAt) / 1000;
          if (t >= this.simDuration && !('speechSynthesis' in window && window.speechSynthesis.speaking)) {
            this.finishCurrentChunk();
          }
        }
        const art = articulation(this.activeCues, t, level, this.emotion);
        viseme = art.name;
        shape = art.shape;
      }

      this.applyFaces(viseme, blink, shape);
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.stopSpeaking(false);
    this.resizeObserver.disconnect();
    this.dynamicMouth?.dispose();
    this.renderer.dispose();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }
}
