import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { IoRequirement, KarnexVariant } from "../../api/ecuSelectClient";
import type { SimResult, SimState, PhysState } from "../Sim/simModel";
import { SHOCK_PRESETS } from "../Sim/simModel";
import { computePcb } from "./pcbLayout";
import { buildModel, disposeModel, type Model } from "./model3d";
import { KIND, type AssignedPin } from "./wizardModel";

// The ECU as a 3D model you can turn through 360 degrees. The geometry lives
// in model3d.ts; this file is the stage around it: camera, studio lighting,
// picking, the lid, and everything that moves: current along the tracks,
// faults at the pins, and the unit shaking under shock or vibration.

export type Scene3D = "closed" | "open" | "connectors";

interface Props {
  variant: KarnexVariant;
  req: IoRequirement | null;
  pins: AssignedPin[];
  projectName: string;
  ecuName: string;
  scene: Scene3D;
  selectedKey?: string | null;
  onSelectKey?: (key: string) => void;
  onHover: (p: AssignedPin | null) => void;
  /** Present while simulating. */
  sim?: SimResult | null;
  mech?: SimState["mech"];
  shockTick?: number;
  /** Temperatures and damage of the supply parts while simulating. */
  phys?: PhysState | null;
}

const FIXED = ["power", "gnd", "ign", "supply"];
const LID_LIFT = 2.8;
const RED = new THREE.Color("#ff3b30");
const TMP = new THREE.Color();

// Where the camera sits for each scene: a direction from the point it looks
// at, and the radius of what must stay in frame (the distance follows from it).
const VIEWPOINT: Record<Scene3D, { dir: [number, number, number]; look: [number, number, number]; radius: number }> = {
  closed: { dir: [0.5, 0.42, 0.76], look: [0, 0.3, 0.3], radius: 5.9 },
  open: { dir: [0.36, 0.64, 0.68], look: [0, 0, 0.3], radius: 5.5 },
  connectors: { dir: [0.05, 0.15, 0.99], look: [0, 0.35, 2.2], radius: 4.5 },
};

function viewpoint(scene: Scene3D, camera: THREE.PerspectiveCamera) {
  const v = VIEWPOINT[scene];
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  const dist = v.radius / Math.sin(Math.min(vfov, hfov) / 2);
  const look = new THREE.Vector3(...v.look);
  return { look, pos: new THREE.Vector3(...v.dir).normalize().multiplyScalar(dist).add(look) };
}

function backdrop() {
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(256, 200, 20, 256, 256, 380);
  grad.addColorStop(0, "#1b2129");
  grad.addColorStop(0.55, "#0e1217");
  grad.addColorStop(1, "#06080b");
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,210,120,.9)");
  grad.addColorStop(1, "rgba(255,80,20,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

const MAX_BEADS = 400;

function dotTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.4, "rgba(255,255,255,.75)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

interface Engine {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  composer: EffectComposer | null;
  model: Model | null;
  beads: THREE.Points;
  sparks: THREE.Sprite[];
  sparkLight: THREE.PointLight;
  fx: Fx;
  lidOpen: boolean;
  fly: { pos: THREE.Vector3; look: THREE.Vector3 } | null;
  hoverKey: string | null;
  shock: { t: number; x: number; v: number } | null;
  view: Scene3D;                  // the framing in use
  moved: boolean;                 // the user has taken the camera
}

export default function Board3D(props: Props) {
  const { variant, req, pins, projectName, ecuName, scene, selectedKey } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const live = useRef(props);
  const [failed, setFailed] = useState(false);
  const [lost, setLost] = useState(false);       // the graphics driver dropped the 3D view
  const [gen, setGen] = useState(0);             // bumped to build the 3D view again
  const [lidOpen, setLidOpen] = useState(scene === "open");
  const [colours, setColours] = useState(scene === "connectors");
  const coloursRef = useRef(colours);
  const [spin, setSpin] = useState(
    () => scene === "closed" && !props.sim && !(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches),
  );
  live.current = props;
  coloursRef.current = colours;

  // ---- renderer, camera, studio: created once ----
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // Some browsers refuse the first choice (no anti-aliasing on that GPU, or
    // the GPU is busy): try plainer settings before giving up.
    let made: THREE.WebGLRenderer | null = null;
    for (const opts of [
      { antialias: true, powerPreference: "high-performance" as const },
      { antialias: false },
    ]) {
      try {
        made = new THREE.WebGLRenderer(opts);
        break;
      } catch (err) {
        console.warn("WebGL renderer not created with", opts, err);
      }
    }
    if (!made) {
      setFailed(true);
      return;
    }
    const renderer = made;
    const onLost = (ev: Event) => { ev.preventDefault(); setLost(true); };
    renderer.domElement.addEventListener("webglcontextlost", onLost);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    host.appendChild(renderer.domElement);

    const sc = new THREE.Scene();
    sc.background = backdrop();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 120);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 2.5;
    controls.maxDistance = 45;
    controls.autoRotateSpeed = 0.8;

    // photo-studio light: soft box reflections, a key light with soft shadows, a cool rim
    const pmrem = new THREE.PMREMGenerator(renderer);
    sc.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    sc.environmentIntensity = 0.75;
    pmrem.dispose();
    const key = new THREE.DirectionalLight(0xfff4e6, 2.6);
    key.position.set(6, 11, 7);
    key.castShadow = true;
    key.shadow.mapSize.set(4096, 4096);
    Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 1, far: 34 });
    key.shadow.bias = -0.0003;
    key.shadow.normalBias = 0.01;
    key.shadow.radius = 5;
    sc.add(key);
    const rim = new THREE.DirectionalLight(0x9fc4ff, 1.1);
    rim.position.set(-7, 5, -6);
    sc.add(rim);
    sc.add(new THREE.HemisphereLight(0xdfe8ff, 0x161a20, 0.35));

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(40, 64),
      new THREE.MeshStandardMaterial({ color: "#0c0f13", roughness: 0.9, metalness: 0 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.56;
    floor.receiveShadow = true;
    sc.add(floor);

    // moving parts of the simulation
    const glow = glowTexture();
    const dot = dotTexture();
    const beadGeo = new THREE.BufferGeometry();
    beadGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_BEADS * 3), 3));
    beadGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(MAX_BEADS * 3), 3));
    beadGeo.setDrawRange(0, 0);
    const beads = new THREE.Points(beadGeo, new THREE.PointsMaterial({
      size: 0.11, map: dot, vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false, sizeAttenuation: true,
    }));
    beads.frustumCulled = false;
    sc.add(beads);
    const sparks = Array.from({ length: 6 }, () => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
      s.visible = false;
      sc.add(s);
      return s;
    });
    const sparkLight = new THREE.PointLight(0xffa040, 0, 3);
    sc.add(sparkLight);

    const fx = makeFx(sc, dot, glow);
    const e: Engine = {
      renderer, scene: sc, camera, controls, composer: null, model: null, beads, sparks, sparkLight, fx,
      lidOpen: scene === "open", fly: null, hoverKey: null, shock: null, view: scene, moved: false,
    };
    engine.current = e;

    // A little bloom so LEDs, live tracks and arcing glow; dropped again if the
    // GPU cannot keep up. (Screen-space ambient occlusion was tried and left
    // out: it drew a dark artefact beside the MCU.)
    const forced = (() => { try { return localStorage.getItem("ecu3dQuality"); } catch { return null; } })();
    if (forced !== "low") {
      try {
        const target = new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType });
        const composer = new EffectComposer(renderer, target);
        composer.addPass(new RenderPass(sc, camera));
        composer.addPass(new UnrealBloomPass(new THREE.Vector2(4, 4), 0.24, 0.45, 1.0));
        composer.addPass(new OutputPass());
        e.composer = composer;
      } catch {
        e.composer = null;
      }
    }

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h);
      e.composer?.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      // keep the unit in frame when the view changes size, unless the user has moved the camera
      if (!e.moved && e.model) e.fly = viewpoint(e.view, camera);
    };
    resize();
    const start = viewpoint(scene, camera);
    camera.position.copy(start.pos);
    controls.target.copy(start.look);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    // --- pointer: hover and click on pins, without fighting the orbit drag ---
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down: { x: number; y: number } | null = null;
    const pinAt = (ev: PointerEvent): string | null => {
      if (!e.model) return null;
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      for (const hit of ray.intersectObject(e.model.root, true)) {
        const o = hit.object as THREE.Mesh;
        const key = o.userData.pinKey as string | undefined;
        if (!o.isMesh || (!o.visible && !key)) continue;   // pin targets are invisible on purpose
        let inLid = false;
        for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === e.model.lid) inLid = true;
        if (inLid && e.lidOpen) continue;                 // the lifted cover is out of the way
        return key ?? null;
      }
      return null;
    };
    const find = (k: string | null) => (k ? live.current.pins.find((p) => `${p.connector}.${p.pin}` === k) ?? null : null);
    const onMove = (ev: PointerEvent) => {
      if (down) return;
      const k = pinAt(ev);
      if (k === e.hoverKey) return;
      e.hoverKey = k;
      renderer.domElement.style.cursor = k ? "pointer" : "grab";
      live.current.onHover(find(k));
    };
    const onDown = (ev: PointerEvent) => { down = { x: ev.clientX, y: ev.clientY }; e.fly = null; e.moved = true; setSpin(false); };
    const onUp = (ev: PointerEvent) => {
      const moved = down ? Math.hypot(ev.clientX - down.x, ev.clientY - down.y) : 99;
      down = null;
      if (moved > 4) return;
      const p = find(pinAt(ev));
      if (p && p.used && !FIXED.includes(p.kind)) live.current.onSelectKey?.(p.key);
    };
    const onLeave = () => { e.hoverKey = null; live.current.onHover(null); };
    const el = renderer.domElement;
    el.style.cursor = "grab";
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("wheel", () => { e.fly = null; e.moved = true; }, { passive: true });

    const clock = new THREE.Clock();
    let frames = 0, slow = 0;
    renderer.setAnimationLoop(() => {
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      if (e.fly) {
        camera.position.lerp(e.fly.pos, 0.09);
        controls.target.lerp(e.fly.look, 0.09);
        if (camera.position.distanceTo(e.fly.pos) < 0.02) e.fly = null;
      }
      if (e.model) {
        const targetY = e.lidOpen ? LID_LIFT : 0;
        e.model.lid.position.y += (targetY - e.model.lid.position.y) * 0.12;
        const k = e.model.lid.position.y / LID_LIFT;                 // 0 closed .. 1 open
        const opacity = Math.max(0, 1 - k * 1.25);                   // fades out as it lifts
        e.model.lid.visible = opacity > 0.02;
        for (const m of e.model.lidMaterials) { m.opacity = opacity; m.depthWrite = opacity > 0.6; }
        animate(e, live.current, coloursRef.current, t, dt);
        animatePhys(e, live.current.phys ?? null, t, dt);
      }
      controls.update();
      floor.visible = camera.position.y > floor.position.y + 0.05;   // seen from underneath it would hide the model
      if (e.composer) e.composer.render(dt); else renderer.render(sc, camera);

      // measure the first second or so; fall back to plain rendering on a slow GPU
      if (e.composer && forced !== "high" && frames < 45) {
        frames++;
        if (dt >= 0.045) slow++;
        if (frames === 45 && slow > 22) { e.composer.dispose(); e.composer = null; }
      }
    });

    return () => {
      renderer.setAnimationLoop(null);
      ro?.disconnect();
      controls.dispose();
      if (e.model) disposeModel(e.model);
      e.composer?.dispose();
      el.removeEventListener("webglcontextlost", onLost);
      renderer.dispose();
      // give the graphics context back now: browsers allow only a few at a time,
      // and switching between 3D and Simulate makes a new one each time
      renderer.forceContextLoss();
      el.remove();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gen]);

  // ---- rebuild the model when the hardware changes (not on every keystroke) ----
  const signature = useMemo(
    () => [variant.id, projectName, ecuName, JSON.stringify(req), pins.map((p) => (p.used ? p.kind : "-")).join(",")].join("|"),
    [variant, projectName, ecuName, req, pins],
  );
  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    const lidY = e.model?.lid.position.y ?? (e.lidOpen ? LID_LIFT : 0);
    if (e.model) { e.scene.remove(e.model.root); disposeModel(e.model); }
    e.model = buildModel(computePcb(variant, req, live.current.pins), variant, projectName, ecuName);
    e.model.lid.position.y = lidY;
    e.scene.add(e.model.root);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, failed, gen]);

  // ---- the wizard step picks the scene: lid, viewpoint, pin colours ----
  useEffect(() => {
    const e = engine.current;
    setLidOpen(scene === "open");
    setColours(scene === "connectors");
    if (scene !== "closed") setSpin(false);
    if (e) { e.view = scene; e.moved = false; e.fly = viewpoint(scene, e.camera); }
  }, [scene]);
  useEffect(() => { if (engine.current) engine.current.lidOpen = lidOpen; }, [lidOpen]);
  useEffect(() => { if (engine.current) engine.current.controls.autoRotate = spin; }, [spin]);
  useEffect(() => {
    const e = engine.current;
    if (e && props.shockTick) e.shock = { t: 0, x: 0, v: 0 };
  }, [props.shockTick]);

  const resetView = () => {
    const e = engine.current;
    if (e) { e.view = lidOpen ? "open" : "closed"; e.moved = false; e.fly = viewpoint(e.view, e.camera); }
  };

  const redraw = () => { setFailed(false); setLost(false); setGen((g) => g + 1); };

  if (failed)
    return (
      <div className="stage3d__fallback" role="status">
        <strong>The 3D view cannot be drawn in this browser.</strong>
        <span>
          It needs WebGL, which is switched off or not available here. In Chrome or Edge, turn on
          "Use graphics acceleration when available" (Settings, System), restart the browser and try again.
        </span>
        <span>The Board and Pin map tabs show the same hardware.</span>
        <span className="stage3d__actions">
          <button className="stage3d__btn" onClick={redraw}>Try again</button>
        </span>
      </div>
    );

  return (
    <div className="stage3d">
      {lost && (
        <div className="stage3d__fallback stage3d__fallback--over" role="status">
          <strong>The graphics card stopped the 3D view.</strong>
          <span>This happens when the GPU is busy or its driver restarts.</span>
          <span className="stage3d__actions">
            <button className="stage3d__btn" onClick={redraw}>Draw it again</button>
          </span>
        </div>
      )}
      <div ref={hostRef} className="stage3d__canvas" role="img" aria-label={`${variant.name} in 3D`} data-selected={selectedKey ?? ""} />
      <div className="stage3d__tools">
        <div className="stage3d__seg" role="group" aria-label="Housing">
          <button className={lidOpen ? "" : "is-on"} aria-pressed={!lidOpen} onClick={() => setLidOpen(false)}>Closed</button>
          <button className={lidOpen ? "is-on" : ""} aria-pressed={lidOpen} onClick={() => setLidOpen(true)}>Open</button>
        </div>
        <button className={`stage3d__btn ${colours ? "is-on" : ""}`} aria-pressed={colours} onClick={() => setColours(!colours)}>Signal colours</button>
        <button className={`stage3d__btn ${spin ? "is-on" : ""}`} aria-pressed={spin} onClick={() => setSpin(!spin)}>Spin</button>
        <button className="stage3d__btn" onClick={resetView}>Reset view</button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* per-frame: what is live, what is faulty, what is shaking            */
/* ------------------------------------------------------------------ */

const P = new THREE.Vector3();

function along(pts: THREE.Vector3[], length: number, u: number, out: THREE.Vector3) {
  let d = u * length;
  for (let i = 1; i < pts.length; i++) {
    const seg = pts[i - 1].distanceTo(pts[i]);
    if (d <= seg || i === pts.length - 1) return out.lerpVectors(pts[i - 1], pts[i], seg ? Math.min(1, d / seg) : 0);
    d -= seg;
  }
  return out.copy(pts[pts.length - 1]);
}

function animate(e: Engine, props: Props, colours: boolean, t: number, dt: number) {
  const model = e.model!;
  const sim = props.sim ?? null;
  const pulse = 0.78 + 0.22 * Math.sin(t * 5);
  const flash = 0.5 + 0.5 * Math.sin(t * 16);

  // what each signal kind is doing, per connector
  const active = new Map<string, -1 | 0 | 1>();
  const faulty = new Set<string>();
  const hot: THREE.Vector3[] = [];
  const order = new Map<string, string[]>();          // kind -> channel keys in pin order
  const overKeys = new Set<string>();

  for (const h of model.pins.values()) {
    const p = h.pin;
    const res = sim?.channels[p.key];
    let on = false, bad = false, flow: -1 | 0 | 1 = 0;
    if (sim) {
      if (p.kind === "power" || p.kind === "ign") { on = sim.supply !== "off"; flow = -1; }
      else if (p.kind === "gnd" || p.kind === "supply") on = sim.powered;
      else if (res && p.used) { on = res.state === "active"; bad = res.state === "fault"; flow = res.flow; }
    }
    if (p.used && !FIXED.includes(p.kind)) {
      if (!order.has(p.kind)) order.set(p.kind, []);
      if (!order.get(p.kind)!.includes(p.key)) order.get(p.kind)!.push(p.key);
    }
    const stage = p.kind === "pwmOut" ? "hbridge" : p.kind;
    if (on) { active.set(stage, flow); active.set(`${stage}|${p.connector}`, flow); }
    if (bad) { faulty.add(stage); faulty.add(`${stage}|${p.connector}`); }
    if (res?.overcurrent && p.used) { hot.push(h.tip); overKeys.add(p.key); }

    const selected = !!props.selectedKey && p.key === props.selectedKey && p.used;
    const tile = h.tile.material as THREE.MeshStandardMaterial;
    h.tile.visible = p.used && (colours || on || bad || selected);
    tile.emissive.set(bad ? RED : KIND[p.kind].color);
    tile.emissiveIntensity = bad ? 0.8 + 1.4 * flash : selected ? 1.7 : on ? 1.25 * pulse : 0.7;
    const post = h.post.material as THREE.MeshStandardMaterial;
    post.emissive.set(bad ? RED : on ? KIND[p.kind].color : "#000000");
    post.emissiveIntensity = bad ? 1.2 * flash : on ? 0.6 * pulse : 0;
  }

  // tracks, and beads of current running along the live ones
  const pos = e.beads.geometry.getAttribute("position") as THREE.BufferAttribute;
  const col = e.beads.geometry.getAttribute("color") as THREE.BufferAttribute;
  let n = 0;
  for (const tr of model.traces) {
    const k = tr.leg === "pad" ? `${tr.kind}|${tr.conn}` : tr.kind;
    const isPower = tr.kind === "power";
    const isEth = tr.kind === "ethernet";
    const dir = isPower ? (sim && sim.supply !== "off" ? -1 : 0)
      : isEth ? (sim?.powered && props.req?.ethernet ? 1 : 0)
      : active.get(k) ?? 0;
    const on = active.has(k) || (isPower && !!sim && sim.supply !== "off") || (isEth && dir !== 0);
    const bad = faulty.has(k);
    const mat = tr.mesh.material as THREE.MeshStandardMaterial;
    const want = on || bad ? 1 : colours && tr.lit ? 0.85 : 0;
    mat.opacity += (want - mat.opacity) * 0.2;
    tr.mesh.visible = mat.opacity > 0.02;
    mat.emissive.set(bad ? RED : isPower ? KIND.power.color : KIND[tr.kind].color);
    mat.emissiveIntensity = bad ? 0.6 + flash : on ? 1.1 * pulse : 0.75;

    if (on && !bad && dir !== 0 && n < MAX_BEADS) {
      const bus = tr.kind === "can" || tr.kind === "lin" || tr.kind === "flexray" || tr.kind === "kline" || isEth;
      const count = Math.max(2, Math.round(tr.length / 0.8));
      TMP.set(isPower ? KIND.power.color : KIND[tr.kind].color);
      for (let i = 0; i < count && n < MAX_BEADS; i++) {
        let u = (t * (bus ? 0.9 : 0.45) + i / count) % 1;
        const back = bus ? i % 2 === 1 : dir < 0;       // inputs run towards the MCU, buses both ways
        if (back) u = 1 - u;
        along(tr.pts, tr.length, u, P);
        P.y += 0.03;
        model.body.localToWorld(P);
        pos.setXYZ(n, P.x, P.y, P.z);
        col.setXYZ(n, TMP.r, TMP.g, TMP.b);
        n++;
      }
    }
  }
  e.beads.geometry.setDrawRange(0, n);
  pos.needsUpdate = true;
  col.needsUpdate = true;

  // driver chips: a working stage glows faintly, one in protection runs hot
  for (const [kind, list] of model.chips) {
    const keys = order.get(kind) ?? [];
    list.forEach((chip, i) => {
      const mats = chip.material as THREE.MeshStandardMaterial[];
      const top = mats[2];
      const mine = keys.filter((_, j) => Math.min(list.length - 1, Math.floor((j * list.length) / Math.max(1, keys.length))) === i);
      const over = mine.some((k) => overKeys.has(k)) || (kind === "hbridge" && (order.get("pwmOut") ?? []).some((k) => overKeys.has(k)));
      const on = active.has(kind) && chip.userData.on;
      top.emissive.set(over ? RED : on ? KIND[kind].color : "#000000");
      top.emissiveIntensity = over ? 0.7 + 0.9 * flash : on ? 0.22 : 0;
      mats[0].emissive.set(over ? RED : "#000000");
      mats[0].emissiveIntensity = over ? 0.5 + 0.5 * flash : 0;
    });
  }

  // status LEDs: power, activity, fault
  model.leds.forEach((led, i) => {
    const m = led.material as THREE.MeshStandardMaterial;
    const powered = sim ? sim.powered : true;
    if (i === 0) { m.emissive.set("#3cf08f"); m.emissiveIntensity = powered ? 2.2 : 0; }
    else if (i === 1) { m.emissive.set("#ffc247"); m.emissiveIntensity = sim?.powered && active.size ? (Math.sin(t * 22) > 0 ? 2 : 0.2) : 0; }
    else if (i === 3) { m.emissive.set(RED); m.emissiveIntensity = sim?.powered && sim.faults.length ? (Math.sin(t * 6) > 0 ? 2.4 : 0) : 0; }
    else m.emissiveIntensity = 0;
  });

  // arcing at a shorted pin
  e.sparks.forEach((s, i) => {
    const at = hot[i];
    s.visible = !!at && Math.random() > 0.25;
    if (at) {
      P.copy(at);
      model.body.localToWorld(P);
      s.position.copy(P).add(TMP_V.set((Math.random() - 0.5) * 0.05, (Math.random() - 0.5) * 0.05, 0.04));
      const size = 0.16 + Math.random() * 0.3;
      s.scale.set(size, size, 1);
    }
  });
  if (hot.length) {
    P.copy(hot[0]);
    model.body.localToWorld(P);
    e.sparkLight.position.copy(P);
    e.sparkLight.intensity = 1.5 + Math.random() * 4;
  } else e.sparkLight.intensity = 0;

  // mechanical: the unit on its mounts, in slow motion, movement exaggerated
  const mech = props.mech;
  let y = 0, accel = 0;
  if (mech?.mode === "vibration") {
    const shown = 2.5 + Math.min(1, mech.freq / 500) * 7;          // displayed rate, Hz
    const amp = 0.015 + Math.min(1, mech.accel / 300) * 0.07;
    y = amp * Math.sin(t * Math.PI * 2 * shown);
    accel = -Math.sin(t * Math.PI * 2 * shown) * (0.3 + Math.min(1, mech.accel / 300));
    e.shock = null;
  } else if (e.shock) {
    const preset = SHOCK_PRESETS.find((p) => p.id === mech?.preset) ?? SHOCK_PRESETS[0];
    const dur = 0.03 * preset.ms;                                   // pulse stretched to tenths of a second
    const w = Math.PI * 2 * 4.5, zeta = 0.11;
    const drive = e.shock.t < dur ? (preset.accel / 500) * Math.sin((Math.PI * e.shock.t) / dur) : 0;
    const a = drive * 22 - w * w * e.shock.x - 2 * zeta * w * e.shock.v;
    e.shock.v += a * dt;
    e.shock.x += e.shock.v * dt;
    e.shock.t += dt;
    y = e.shock.x;
    accel = -a / 22;
    if (e.shock.t > 3.5) e.shock = null;
  }
  model.body.position.y += (y - model.body.position.y) * 0.6;
  model.body.rotation.z = y * 0.05;
  for (const part of model.tall) part.rotation.x = THREE.MathUtils.clamp(accel * 0.22, -0.3, 0.3);
}

const TMP_V = new THREE.Vector3();

/* ------------------------------------------------------------------ */
/* parts that overheat and fail: glow, sparks, smoke, burn marks       */
/* ------------------------------------------------------------------ */

const N_SPARK = 420, N_SMOKE = 220;
interface Fx {
  spark: THREE.Points; sPos: Float32Array; sVel: Float32Array; sLife: Float32Array; sCol: Float32Array; sNext: number;
  smoke: THREE.Points; mPos: Float32Array; mVel: Float32Array; mLife: Float32Array; mCol: Float32Array; mNext: number;
  flash: THREE.PointLight; flashLeft: number;
  seen: number;                       // id of the last event already shown
  puff: number;
}

function smokeTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  grd.addColorStop(0, "rgba(255,255,255,.9)");
  grd.addColorStop(0.5, "rgba(255,255,255,.35)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function makeFx(sc: THREE.Scene, dot: THREE.Texture, _glow: THREE.Texture): Fx {
  const mk = (n: number, mat: THREE.PointsMaterial) => {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3).fill(-999);
    const col = new Float32Array(n * 4);
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    sc.add(pts);
    return { pts, pos, col };
  };
  const s = mk(N_SPARK, new THREE.PointsMaterial({
    size: 0.1, map: dot, vertexColors: true, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false, sizeAttenuation: true,
  }));
  const m = mk(N_SMOKE, new THREE.PointsMaterial({
    size: 1.25, map: smokeTexture(), vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true,
  }));
  const flash = new THREE.PointLight(0xfff0c8, 0, 9, 1.6);
  sc.add(flash);
  return {
    spark: s.pts, sPos: s.pos, sCol: s.col, sVel: new Float32Array(N_SPARK * 3), sLife: new Float32Array(N_SPARK), sNext: 0,
    smoke: m.pts, mPos: m.pos, mCol: m.col, mVel: new Float32Array(N_SMOKE * 3), mLife: new Float32Array(N_SMOKE), mNext: 0,
    flash, flashLeft: 0, seen: 0, puff: 0,
  };
}

function burst(fx: Fx, at: THREE.Vector3, n: number, speed: number) {
  for (let k = 0; k < n; k++) {
    const i = fx.sNext = (fx.sNext + 1) % N_SPARK;
    const a = Math.random() * Math.PI * 2, up = 0.35 + Math.random() * 0.65, v = speed * (0.35 + Math.random());
    fx.sPos.set([at.x, at.y, at.z], i * 3);
    fx.sVel.set([Math.cos(a) * v * (1 - up * 0.5), up * v * 1.3, Math.sin(a) * v * (1 - up * 0.5)], i * 3);
    fx.sLife[i] = 0.5 + Math.random() * 0.9;
  }
  fx.flash.position.copy(at).y += 0.2;
  fx.flashLeft = 0.22;
}

function puff(fx: Fx, at: THREE.Vector3, n: number, dark: number) {
  for (let k = 0; k < n; k++) {
    const i = fx.mNext = (fx.mNext + 1) % N_SMOKE;
    fx.mPos.set([at.x + (Math.random() - 0.5) * 0.12, at.y, at.z + (Math.random() - 0.5) * 0.12], i * 3);
    fx.mVel.set([(Math.random() - 0.5) * 0.25, 0.55 + Math.random() * 0.5, (Math.random() - 0.5) * 0.25], i * 3);
    fx.mLife[i] = 2.2 + Math.random() * 1.6;
    fx.mCol[i * 4] = fx.mCol[i * 4 + 1] = fx.mCol[i * 4 + 2] = dark + Math.random() * 0.15;
  }
}

const HOT = new THREE.Color();
/** Glow of a hot part: nothing below 120 deg C, dull red, then orange. */
function heatColour(temp: number) {
  const k = THREE.MathUtils.clamp((temp - 120) / 220, 0, 1);
  HOT.setRGB(1, 0.12 + 0.5 * k * k, 0.02 * k);
  return k;
}

function animatePhys(e: Engine, phys: PhysState | null, t: number, dt: number) {
  const fx = e.fx, model = e.model!;
  const partOf: Record<string, "tvs" | "cap" | "reg" | "mcu" | "fuse"> = { tvs: "tvs", cap: "cap", reg: "reg", mcu: "mcu", fuse: "fuse" };

  // --- the parts themselves ---
  for (const [id, h] of model.power) {
    const key = partOf[id];
    if (!key) continue;
    const temp = phys && key !== "fuse" ? phys.temp[key] : 25;
    const dead = !!phys && (key === "fuse" ? phys.fuseBlown : phys.failed[key]);
    const k = heatColour(temp);
    h.mats.forEach((m, i) => {
      m.emissive.copy(HOT);
      m.emissiveIntensity = dead ? 0.15 * Math.max(0, k) : k * 2.4;
      // a destroyed part is charred; the fuse body goes grey-black where the element burnt
      m.color.copy(h.base[i]);
      if (dead) m.color.multiplyScalar(key === "fuse" ? 0.35 : 0.3);
    });
    const sm = h.scorch.material as THREE.MeshBasicMaterial;
    const want = dead && key !== "mcu" ? 1 : 0;
    sm.opacity += (want - sm.opacity) * 0.08;
    h.scorch.visible = sm.opacity > 0.02;
    if (h.cans) {
      // vented capacitors: the top bulges and the cans tilt on their pads
      const vented = !!phys && phys.failed.cap;
      h.cans.forEach((c, i) => {
        const sy = vented ? 1.07 : 1;
        c.scale.y += (sy - c.scale.y) * 0.2;
        c.rotation.z += ((vented ? (i ? -0.09 : 0.07) : 0) - c.rotation.z) * 0.1;
      });
    }
  }

  // --- new events: a burst of sparks, a bang of smoke ---
  if (!phys) fx.seen = 0;
  else {
    if (phys.seq < fx.seen) fx.seen = 0;                       // new parts were fitted
    for (const ev of phys.events) {
      if (ev.id <= fx.seen) continue;
      fx.seen = ev.id;
      const h = model.power.get(ev.at);
      if (!h) continue;
      P.copy(h.top);
      model.body.localToWorld(P);
      if (ev.kind === "spark") { burst(fx, P, ev.at === "fuse" ? 110 : 220, ev.at === "fuse" ? 1.9 : 3.0); puff(fx, P, 10, 0.55); }
      else if (ev.kind === "pop") { burst(fx, P, 40, 1.8); puff(fx, P, 34, 0.75); }
      else puff(fx, P, 22, 0.3);
    }
    // parts that keep smoking: venting capacitors, anything glowing hot
    fx.puff -= dt;
    if (fx.puff <= 0) {
      fx.puff = 0.07;
      const smoker = (id: string, dark: number) => {
        const h = model.power.get(id);
        if (!h) return;
        P.copy(h.top);
        model.body.localToWorld(P);
        puff(fx, P, 1, dark);
      };
      if (phys.venting > 0) smoker("cap", 0.75);
      for (const k of ["tvs", "reg", "mcu"] as const) if (phys.temp[k] > 200) smoker(k, 0.35);
      // a TVS at its limit crackles before it lets go
      if (!phys.failed.tvs && phys.temp.tvs > 240 && Math.random() < 0.5) {
        const h = model.power.get("tvs")!;
        P.copy(h.top);
        model.body.localToWorld(P);
        burst(fx, P, 6, 1.1);
      }
    }
  }

  // --- particles ---
  let any = false;
  for (let i = 0; i < N_SPARK; i++) {
    if (fx.sLife[i] <= 0) continue;
    any = true;
    fx.sLife[i] -= dt;
    const o = i * 3;
    fx.sVel[o + 1] -= 6.5 * dt;                               // gravity
    fx.sPos[o] += fx.sVel[o] * dt; fx.sPos[o + 1] += fx.sVel[o + 1] * dt; fx.sPos[o + 2] += fx.sVel[o + 2] * dt;
    if (fx.sPos[o + 1] < 0.02 && fx.sVel[o + 1] < 0) {        // bounce off the board
      fx.sPos[o + 1] = 0.02; fx.sVel[o + 1] *= -0.35; fx.sVel[o] *= 0.6; fx.sVel[o + 2] *= 0.6;
    }
    const life = Math.max(0, fx.sLife[i]);
    const c = i * 4;
    fx.sCol[c] = 1; fx.sCol[c + 1] = 0.55 + 0.45 * Math.min(1, life); fx.sCol[c + 2] = 0.25 * Math.min(1, life * 1.5);
    fx.sCol[c + 3] = Math.min(1, life * 2.5);
    if (fx.sLife[i] <= 0) fx.sPos[o + 1] = -999;
  }
  for (let i = 0; i < N_SMOKE; i++) {
    if (fx.mLife[i] <= 0) continue;
    any = true;
    fx.mLife[i] -= dt;
    const o = i * 3;
    fx.mVel[o] += (Math.sin(t * 2 + i) * 0.12 - fx.mVel[o] * 0.4) * dt;
    fx.mVel[o + 1] *= 1 - 0.25 * dt;
    fx.mPos[o] += fx.mVel[o] * dt; fx.mPos[o + 1] += fx.mVel[o + 1] * dt; fx.mPos[o + 2] += fx.mVel[o + 2] * dt;
    fx.mCol[i * 4 + 3] = Math.max(0, Math.min(0.42, fx.mLife[i] * 0.22));
    if (fx.mLife[i] <= 0) fx.mPos[o + 1] = -999;
  }
  if (any) {
    for (const p of [fx.spark, fx.smoke]) {
      (p.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (p.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    }
  }
  fx.flashLeft = Math.max(0, fx.flashLeft - dt);
  fx.flash.intensity = fx.flashLeft > 0 ? 60 * (fx.flashLeft / 0.22) : 0;
}
