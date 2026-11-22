import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LIGHTING } from '../render/GameRenderer';

/**
 * Hero busts (public/models/hero/<id>_bust.glb, tools/assets/hero): a Tripo mesh used as is -- not fitted onto our
 * MPFB base, no skeleton, head and shoulders only. #charlab?view=hero&id=elin, orbit with the mouse;
 * `&time=day|dusk|night` the raid's lighting (default day; `&light=studio` front-lit instead), `&sheet=1` three fixed views (front / 3-4 / profile)
 * at eye level for side-by-sides with the character sheet.
 */
export function HeroView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const id = (q.get('id') ?? 'elin').replace(/[^a-z0-9_]/gi, '');
    const L = LIGHTING[(q.get('time') as keyof typeof LIGHTING) ?? 'day'] ?? LIGHTING.day;
    const sheet = q.get('sheet') === '1';
    // (`&close=1` with the sheet: the eyes from 60 cm, for eye close-ups next to the sheet's)
    const close = q.get('close') === '1';
    const canvas = canvasRef.current!;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2; // (GameRenderer's)
    renderer.setScissorTest(sheet);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x232826);
    if (q.get('light') === 'studio') {
      // (`&light=studio`: LookGrid's key + rim, front-lit like the character sheet -- for judging the texture)
      scene.add(new THREE.HemisphereLight(0xd8e0ea, 0x2a2420, 1.2));
      const key = new THREE.DirectionalLight(0xffe2c4, 2.4);
      key.position.set(1.5, 2.5, 2.5);
      const rim = new THREE.DirectionalLight(0x9ec4ff, 1.4);
      rim.position.set(-2, 2, -1.5);
      scene.add(key, rim);
    } else {
      scene.add(new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.hemi));
      const sun = new THREE.DirectionalLight(L.sunColor, L.sun);
      sun.position.set(...L.sunDir).normalize().multiplyScalar(5);
      scene.add(sun);
    }
    const cam = new THREE.PerspectiveCamera(26, 1, 0.02, 30);
    const controls = new OrbitControls(cam, canvas);
    controls.enableDamping = true;
    let eye = 0.3;
    const w = window as unknown as { __labReady?: boolean; __hero?: unknown };
    const resize = () => {
      renderer.setSize(window.innerWidth, window.innerHeight, false);
      cam.aspect = window.innerWidth / window.innerHeight;
      cam.updateProjectionMatrix();
    };
    resize();
    window.addEventListener('resize', resize);
    let disposed = false;
    let raf = 0;
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load(`/models/hero/${id}_bust.glb`, (g) => {
      if (disposed) return;
      scene.add(g.scene);
      // (`&nonormal=1` / `&nomap=1`: without the normal / colour map -- to tell geometry from texture faults)
      g.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (!m || !('normalMap' in m)) return;
        if (q.get('nonormal') === '1') m.normalMap = null;
        if (q.get('nomap') === '1') m.map = null;
        // The hero skin: a little of the albedo emitted (warm), a stand-in for subsurface -- softer shadow sides and
        // less contrast than plain PBR under the overhead sun (`&lift=0` off).
        const lift = Number(q.get('lift') ?? 0.4);
        if (lift > 0 && m.map) {
          m.emissive = new THREE.Color(0xffe2d2);
          m.emissiveMap = m.map;
          m.emissiveIntensity = lift;
        }
        m.needsUpdate = true;
      });
      const ex = (g.scene.getObjectByProperty('type', 'Mesh')?.userData ?? {}) as { eyeHeight?: number };
      eye = ex.eyeHeight ?? 0.3;
      controls.target.set(0, eye - 0.03, 0);
      cam.position.set(0.35, eye + 0.02, 1.0);
      controls.update();
      w.__hero = { id, eye, tris: renderer.info.render.triangles, scene, THREE };
      setTimeout(() => (w.__labReady = true), 800);
    });
    const size = new THREE.Vector2();
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (!sheet) {
        controls.update();
        renderer.render(scene, cam);
        return;
      }
      // front / 3-4 / profile (her left, the sheet's), level with the eyes
      renderer.getSize(size);
      const cw = size.x / 3;
      for (const [i, yaw] of [0, 35, 90].entries()) {
        renderer.setViewport(i * cw, 0, cw, size.y);
        renderer.setScissor(i * cw, 0, cw, size.y);
        cam.aspect = cw / size.y;
        const r = THREE.MathUtils.degToRad(yaw);
        const dd = close ? 0.6 : 1.05;
        cam.position.set(Math.sin(r) * dd, eye + (close ? 0.012 : 0.005), Math.cos(r) * dd);
        cam.lookAt(0, eye + (close ? 0.012 : -0.04), 0);
        cam.updateProjectionMatrix();
        renderer.render(scene, cam);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      controls.dispose();
      renderer.dispose();
    };
  }, []);
  return <canvas ref={canvasRef} style={{ width: '100vw', height: '100vh', display: 'block' }} />;
}
