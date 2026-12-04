import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

export const GLOW_MATERIAL_RE = /^(bulb|glow|warm|flame|light)/i;

export interface FormaDimensions {
  x: number;
  y: number;
  z: number;
}

export interface FormaLoadResult {
  dims: FormaDimensions;
  clips: string[];
}

export interface FormaViewerSettings {
  wireframe: boolean;
  grid: boolean;
  autoRotate: boolean;
  night: boolean;
}

const DAY_BACKGROUND = 0x1b1d22;
const NIGHT_BACKGROUND = 0x0b1030;

type LitMaterial = THREE.Material & {
  wireframe?: boolean;
  color?: THREE.Color;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
};

function materialsOf(object: THREE.Object3D): LitMaterial[] {
  if (!(object instanceof THREE.Mesh)) return [];
  const material: THREE.Material | THREE.Material[] = (object as THREE.Mesh).material;
  return Array.isArray(material) ? material : [material];
}

export function formatDimensions(d: FormaDimensions): string {
  const digits = Math.max(d.x, d.y, d.z) < 1 ? 3 : 2;
  return `${d.x.toFixed(digits)} × ${d.y.toFixed(digits)} × ${d.z.toFixed(digits)} m`;
}

export class FormaViewer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.001, 1000);
  private readonly controls: OrbitControls;
  private readonly composer: EffectComposer;
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1.5);
  private readonly hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.4);
  private readonly environment: THREE.Texture;
  private readonly resizeObserver: ResizeObserver;
  private grid: THREE.GridHelper | null = null;
  private model: THREE.Group | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private clips: THREE.AnimationClip[] = [];
  private action: THREE.AnimationAction | null = null;
  private paused = false;
  private lastFrame = performance.now();
  private settings: FormaViewerSettings;

  constructor(
    private readonly container: HTMLElement,
    settings: FormaViewerSettings,
  ) {
    this.settings = { ...settings };
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.domElement.style.display = "block";
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = this.environment;

    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.sun.castShadow = true;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.5, 0.85));
    this.composer.addPass(new OutputPass());

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(container);
    this.resize();
    this.applyNight();

    this.renderer.setAnimationLoop(() => {
      this.frame();
    });
  }

  async load(buffer: ArrayBuffer): Promise<FormaLoadResult> {
    const gltf = await new GLTFLoader().parseAsync(buffer, "");
    gltf.scene.rotation.x = Math.PI / 2;
    const group = new THREE.Group();
    group.add(gltf.scene);
    group.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });
    this.clearModel();
    this.model = group;
    this.scene.add(group);
    this.clips = gltf.animations;
    this.mixer = gltf.animations.length ? new THREE.AnimationMixer(gltf.scene) : null;
    this.applyWireframe();
    this.applyNight();
    const size = new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3());
    this.fit();
    return { dims: { x: size.x, y: size.y, z: size.z }, clips: this.clips.map((clip) => clip.name) };
  }

  playClip(name: string | null): void {
    if (!this.mixer) return;
    this.mixer.stopAllAction();
    this.action = null;
    const clip = name === null ? undefined : this.clips.find((candidate) => candidate.name === name);
    if (!clip) {
      this.mixer.update(0);
      return;
    }
    this.action = this.mixer.clipAction(clip);
    this.action.reset().play();
    this.action.paused = this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (this.action) this.action.paused = paused;
  }

  fit(): void {
    if (!this.model) return;
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 1e-4);
    const distance = (radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.1;
    this.camera.position
      .copy(center)
      .add(new THREE.Vector3(1, -1.3, 0.9).normalize().multiplyScalar(distance));
    this.camera.near = distance / 100;
    this.camera.far = distance * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();

    this.sun.position.copy(center).add(new THREE.Vector3(radius * 2, -radius * 3, radius * 5));
    this.sun.target.position.copy(center);
    const shadowCamera = this.sun.shadow.camera;
    shadowCamera.left = shadowCamera.bottom = -radius * 2;
    shadowCamera.right = shadowCamera.top = radius * 2;
    shadowCamera.near = 0.01;
    shadowCamera.far = radius * 20;
    shadowCamera.updateProjectionMatrix();

    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.dispose();
    }
    const step = Math.pow(10, Math.floor(Math.log10(radius)));
    const divisions = Math.max(4, 2 * Math.ceil((2.5 * radius) / step));
    this.grid = new THREE.GridHelper(step * divisions, divisions, 0x555a66, 0x30343c);
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.set(center.x, center.y, box.min.z - 1e-5);
    this.grid.visible = this.settings.grid;
    this.scene.add(this.grid);
  }

  update(settings: FormaViewerSettings): void {
    const previous = this.settings;
    this.settings = { ...settings };
    if (previous.wireframe !== settings.wireframe) this.applyWireframe();
    if (previous.night !== settings.night) this.applyNight();
    if (this.grid) this.grid.visible = settings.grid;
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearModel();
    this.grid?.dispose();
    this.environment.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private frame(): void {
    const now = performance.now();
    const delta = Math.min((now - this.lastFrame) / 1000, 0.1);
    this.lastFrame = now;
    this.mixer?.update(delta);
    if (this.settings.autoRotate && this.model) this.model.rotation.z += 0.005;
    this.controls.update();
    if (this.settings.night) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.renderer.setSize(width, height, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.composer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private applyWireframe(): void {
    this.model?.traverse((object) => {
      for (const material of materialsOf(object)) {
        if ("wireframe" in material) material.wireframe = this.settings.wireframe;
      }
    });
  }

  private applyNight(): void {
    const on = this.settings.night;
    this.scene.background = new THREE.Color(on ? NIGHT_BACKGROUND : DAY_BACKGROUND);
    this.scene.environmentIntensity = on ? 0.12 : 1;
    this.sun.intensity = on ? 0.25 : 1.5;
    this.sun.color.set(on ? 0x8fa8ff : 0xffffff);
    this.hemi.intensity = on ? 0.15 : 0.4;
    this.model?.traverse((object) => {
      for (const material of materialsOf(object)) {
        if (!GLOW_MATERIAL_RE.test(material.name) || !material.emissive || !material.color) continue;
        const stored = material.userData as { formaEmissive?: THREE.Color; formaEmissiveIntensity?: number };
        if (!stored.formaEmissive) {
          stored.formaEmissive = material.emissive.clone();
          stored.formaEmissiveIntensity = material.emissiveIntensity ?? 1;
        }
        if (on) {
          material.emissive.copy(material.color);
          material.emissiveIntensity = 2.2;
        } else {
          material.emissive.copy(stored.formaEmissive);
          material.emissiveIntensity = stored.formaEmissiveIntensity ?? 1;
        }
      }
    });
  }

  private clearModel(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.mixer.getRoot());
    }
    this.mixer = null;
    this.clips = [];
    this.action = null;
    if (!this.model) return;
    this.scene.remove(this.model);
    this.model.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        (object.geometry as THREE.BufferGeometry).dispose();
        for (const material of materialsOf(object)) material.dispose();
      }
    });
    this.model = null;
  }
}
