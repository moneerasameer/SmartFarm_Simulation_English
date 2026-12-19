/**
 * Three.js world: ground, fields, plants, irrigation hardware, sensors,
 * ESP32/LoRa nodes, gateway, edge server and the monitoring station.
 *
 * The module returns a small imperative API (setTelemetry, setPump, setView,
 * render, resize) that main.js drives from the processed telemetry frames.
 * All geometry is procedural — no external 3D assets are required.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SITE } from '../config.js';
import { LabelLayer } from './labels.js';
import { createVineyardRobot } from './vineyard-robot.js';
import { createRobotTelemetrySource } from '../intel/robot-sim.js';
import { fieldStatus, STATUS_LABEL, STATUS_TONE } from '../intel/status.js';

/* ------------------------------------------------------------------ */
/* Deterministic pseudo-random generator (reproducible plant layout)   */
/* ------------------------------------------------------------------ */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Procedural canvas textures (offline, no external images)            */
/* ------------------------------------------------------------------ */
function canvasTexture(size, paint, repeatX = 1, repeatY = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  paint(ctx, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function grassTexture() {
  return canvasTexture(256, (ctx, size) => {
    ctx.fillStyle = '#36582e';
    ctx.fillRect(0, 0, size, size);
    const rnd = mulberry32(11);
    for (let i = 0; i < 2200; i += 1) {
      const x = rnd() * size;
      const y = rnd() * size;
      const shade = 28 + Math.floor(rnd() * 42);
      ctx.fillStyle = `rgba(${shade + 22}, ${shade + 58}, ${shade + 12}, ${0.25 + rnd() * 0.4})`;
      ctx.fillRect(x, y, 1 + rnd() * 2, 1 + rnd() * 3);
    }
    for (let i = 0; i < 40; i += 1) {
      ctx.strokeStyle = `rgba(180, 205, 130, ${0.05 + rnd() * 0.06})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rnd() * size, rnd() * size);
      ctx.lineTo(rnd() * size, rnd() * size);
      ctx.stroke();
    }
  }, 26, 16);
}

function soilTexture() {
  return canvasTexture(256, (ctx, size) => {
    ctx.fillStyle = '#4b3524';
    ctx.fillRect(0, 0, size, size);
    const rnd = mulberry32(29);
    for (let i = 0; i < 1600; i += 1) {
      const shade = 40 + Math.floor(rnd() * 60);
      ctx.fillStyle = `rgba(${shade + 18}, ${shade}, ${Math.max(10, shade - 16)}, ${0.2 + rnd() * 0.35})`;
      ctx.fillRect(rnd() * size, rnd() * size, 1 + rnd() * 3, 1 + rnd() * 3);
    }
    for (let y = 12; y < size; y += 34) {
      ctx.fillStyle = 'rgba(28, 18, 12, 0.45)';
      ctx.fillRect(0, y, size, 6);
      ctx.fillStyle = 'rgba(120, 90, 60, 0.18)';
      ctx.fillRect(0, y + 6, size, 2);
    }
  }, 5, 3);
}

function earthTexture() {
  return canvasTexture(128, (ctx, size) => {
    ctx.fillStyle = '#33251a';
    ctx.fillRect(0, 0, size, size);
    const rnd = mulberry32(7);
    for (let i = 0; i < 500; i += 1) {
      const shade = 26 + Math.floor(rnd() * 40);
      ctx.fillStyle = `rgba(${shade + 20}, ${shade + 6}, ${shade - 6}, 0.5)`;
      ctx.fillRect(rnd() * size, rnd() * size, 2 + rnd() * 4, 2 + rnd() * 4);
    }
  }, 8, 5);
}

function concreteTexture() {
  return canvasTexture(128, (ctx, size) => {
    ctx.fillStyle = '#6d7a86';
    ctx.fillRect(0, 0, size, size);
    const rnd = mulberry32(53);
    for (let i = 0; i < 900; i += 1) {
      const shade = 90 + Math.floor(rnd() * 50);
      ctx.fillStyle = `rgba(${shade}, ${shade + 6}, ${shade + 12}, 0.22)`;
      ctx.fillRect(rnd() * size, rnd() * size, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    ctx.strokeStyle = 'rgba(35, 45, 55, 0.35)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.moveTo(rnd() * size, 0);
      ctx.lineTo(rnd() * size, size);
      ctx.stroke();
    }
  }, 6, 2);
}

function flowTexture() {
  return canvasTexture(128, (ctx, size) => {
    ctx.fillStyle = '#54708a';
    ctx.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 24) {
      ctx.fillStyle = 'rgba(150, 240, 255, 0.95)';
      ctx.fillRect(x, 18, 8, 18);
      ctx.fillStyle = 'rgba(80, 200, 230, 0.45)';
      ctx.fillRect(x + 8, 22, 5, 10);
    }
    ctx.fillStyle = 'rgba(12, 26, 38, 0.55)';
    ctx.fillRect(0, 0, size, 10);
    ctx.fillRect(0, size - 10, size, 10);
  }, 1, 1);
}

/* ------------------------------------------------------------------ */
/* Small geometry helpers                                              */
/* ------------------------------------------------------------------ */
function addMesh(parent, geometry, material, options = {}) {
  const object = new THREE.Mesh(geometry, material);
  if (options.position) object.position.set(options.position[0], options.position[1], options.position[2]);
  if (options.rotation) object.rotation.set(options.rotation[0], options.rotation[1], options.rotation[2]);
  object.castShadow = options.castShadow !== false;
  object.receiveShadow = options.receiveShadow !== false;
  parent.add(object);
  return object;
}

function addBox(parent, size, position, material, options = {}) {
  return addMesh(parent, new THREE.BoxGeometry(size[0], size[1], size[2]), material, { ...options, position });
}

function addCylinder(parent, radiusTop, radiusBottom, height, position, material, options = {}) {
  return addMesh(
    parent,
    new THREE.CylinderGeometry(radiusTop, radiusBottom, height, options.segments || 16),
    material,
    { ...options, position, segments: undefined },
  );
}

function addTube(parent, points, radius, material, tubularSegments = 64) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.15);
  const geometry = new THREE.TubeGeometry(curve, tubularSegments, radius, 10, false);
  return addMesh(parent, geometry, material, { castShadow: true, receiveShadow: true });
}

/* ================================================================== */
/* World factory                                                       */
/* ================================================================== */
export function createWorld({ canvas, labelsContainer }) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x0d2130, 150, 300);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 700);
  const overview = SITE.camera.overview;
  camera.position.set(overview.position[0], overview.position[1], overview.position[2]);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(overview.target[0], overview.target[1], overview.target[2]);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 7;
  controls.maxDistance = 175;
  controls.maxPolarAngle = Math.PI * 0.487;
  controls.minPolarAngle = Math.PI * 0.06;
  controls.panSpeed = 0.8;
  controls.rotateSpeed = 0.7;
  controls.update();

  /* ---------------- sky dome (vertex-coloured gradient) ---------------- */
  const skyGeometry = new THREE.SphereGeometry(320, 32, 20);
  const skyColors = [];
  const skyTop = new THREE.Color('#040a12');
  const skyBottom = new THREE.Color('#1f4a5e');
  const positionAttribute = skyGeometry.attributes.position;
  const tmpColor = new THREE.Color();
  for (let i = 0; i < positionAttribute.count; i += 1) {
    const h = positionAttribute.getY(i) / 320;
    const t = THREE.MathUtils.smoothstep(h, -0.04, 0.62);
    tmpColor.copy(skyBottom).lerp(skyTop, t);
    skyColors.push(tmpColor.r, tmpColor.g, tmpColor.b);
  }
  skyGeometry.setAttribute('color', new THREE.Float32BufferAttribute(skyColors, 3));
  const sky = new THREE.Mesh(
    skyGeometry,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }),
  );
  scene.add(sky);

  /* ---------------- lighting ---------------- */
  const hemi = new THREE.HemisphereLight(0xcfeaff, 0x3a4a26, 1.55);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff2da, 2.85);
  sun.position.set(52, 82, 38);
  sun.castShadow = true;
  sun.shadow.mapSize.width = 2048;
  sun.shadow.mapSize.height = 2048;
  sun.shadow.camera.left = -78;
  sun.shadow.camera.right = 78;
  sun.shadow.camera.top = 78;
  sun.shadow.camera.bottom = -78;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 230;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  sun.target.position.set(0, 0, 0);
  scene.add(sun);
  scene.add(sun.target);

  const rimLight = new THREE.DirectionalLight(0x74c7ff, 0.55);
  rimLight.position.set(-55, 34, -48);
  scene.add(rimLight);
  scene.add(new THREE.AmbientLight(0x3f5d78, 0.55));

  /* ---------------- materials ---------------- */
  const materials = {
    grass: new THREE.MeshStandardMaterial({ map: grassTexture(), roughness: 0.96, metalness: 0 }),
    earth: new THREE.MeshStandardMaterial({ map: earthTexture(), roughness: 1, metalness: 0 }),
    soil: new THREE.MeshStandardMaterial({ map: soilTexture(), roughness: 1, metalness: 0 }),
    concrete: new THREE.MeshStandardMaterial({ map: concreteTexture(), roughness: 0.9, metalness: 0.05 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x6d8496, roughness: 0.42, metalness: 0.65 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: 0x2a3542, roughness: 0.55, metalness: 0.55 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x6b4c2f, roughness: 0.9, metalness: 0 }),
    white: new THREE.MeshStandardMaterial({ color: 0xe8eef4, roughness: 0.55, metalness: 0.1 }),
    glass: new THREE.MeshStandardMaterial({
      color: 0x69c7e6, roughness: 0.08, metalness: 0.35, transparent: true, opacity: 0.42,
    }),
    leaves: new THREE.MeshStandardMaterial({ color: 0x2f7d32, roughness: 0.85, metalness: 0 }),
    stem: new THREE.MeshStandardMaterial({ color: 0x4f7d34, roughness: 0.9, metalness: 0 }),
  };

  /* ---------------- static farm base ---------------- */
  const world = new THREE.Group();
  scene.add(world);

  const platform = new THREE.Mesh(
    new THREE.BoxGeometry(SITE.platform.width, SITE.platform.height, SITE.platform.depth),
    [materials.earth, materials.earth, materials.grass, materials.earth, materials.earth, materials.earth],
  );
  platform.position.y = -SITE.platform.height / 2;
  platform.receiveShadow = true;
  platform.castShadow = true;
  world.add(platform);

  addMesh(world, new THREE.PlaneGeometry(60, 4.4), materials.concrete, {
    position: [-16, 0.02, 6.5], rotation: [-Math.PI / 2, 0, 0], castShadow: false,
  });
  addMesh(world, new THREE.PlaneGeometry(4.4, 34), materials.concrete, {
    position: [-16, 0.021, 2], rotation: [-Math.PI / 2, 0, 0], castShadow: false,
  });
  addMesh(world, new THREE.PlaneGeometry(22, 15), materials.concrete, {
    position: [36, 0.02, 13], rotation: [-Math.PI / 2, 0, 0], castShadow: false,
  });
  addMesh(world, new THREE.PlaneGeometry(11, 11), materials.concrete, {
    position: [29, 0.02, -23], rotation: [-Math.PI / 2, 0, 0], castShadow: false,
  });
  addMesh(world, new THREE.PlaneGeometry(7, 5), materials.concrete, {
    position: [22, 0.02, -12], rotation: [-Math.PI / 2, 0, 0], castShadow: false,
  });

  /* ---------------- crop fields ---------------- */
  const zoneVisuals = {};
  // Shared dummy used to (re)compute every plant-part instance matrix, including
  // once at build time (growth = 1) and every time setFarmIntel() runs.
  const growthDummy = new THREE.Object3D();

  /**
   * A small grayscale "produce skin" texture (soft mottling, no colour of its
   * own) multiplied with each round part's tint colour, so fruit/pods/stems
   * read as having real surface texture instead of flat plastic.
   */
  function makeSkinTexture(seed) {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    const rnd2 = mulberry32(seed);
    ctx.fillStyle = '#d6d6d6';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 140; i += 1) {
      const x = rnd2() * size;
      const y = rnd2() * size;
      const r = 1.5 + rnd2() * 5;
      const tone = 165 + Math.floor(rnd2() * 75);
      ctx.fillStyle = `rgba(${tone},${tone},${tone},${0.2 + rnd2() * 0.3})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    return texture;
  }

  /** A subtle vertical-fibre texture for stems/stalks. */
  function makeStemTexture() {
    const w = 24;
    const h = 64;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const rnd2 = mulberry32(909);
    ctx.fillStyle = '#cbcbcb';
    ctx.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 1) {
      const tone = 185 + Math.floor(rnd2() * 55);
      ctx.fillStyle = `rgba(${tone},${tone},${tone},0.55)`;
      ctx.fillRect(x, 0, 1, h);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(1, 3);
    return texture;
  }

  /**
   * A painted, alpha-cutout leaf card: a pointed-oval blade with a centre and
   * side veins, transparent outside the leaf outline, so a flat instanced
   * quad reads as an actual leaf silhouette rather than a blob or a card.
   */
  function makeLeafTexture() {
    const w = 128;
    const h = 96;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();
    ctx.moveTo(w / 2, 2);
    ctx.bezierCurveTo(w - 4, h * 0.3, w - 4, h * 0.8, w / 2, h - 2);
    ctx.bezierCurveTo(4, h * 0.8, 4, h * 0.3, w / 2, 2);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.55, 'rgba(222,222,222,0.95)');
    grad.addColorStop(1, 'rgba(190,190,190,0.95)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, 4);
    ctx.lineTo(w / 2, h - 4);
    ctx.stroke();
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i += 1) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(w / 2, y);
      ctx.lineTo(w / 2 - 30, y - 12);
      ctx.moveTo(w / 2, y);
      ctx.lineTo(w / 2 + 30, y - 12);
      ctx.stroke();
    }
    ctx.restore();
    return new THREE.CanvasTexture(canvas);
  }

  /** A 3-to-5-lobed palmate grape-leaf silhouette with a serrated (toothed)
   * edge and a full vein network (greyscale mask: colour comes from the
   * part's own material.color, same convention as makeLeafTexture). */
  function makeGrapeLeafTexture() {
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const cx = size / 2; const cy = size / 2 + 8;
    const R0 = 34; const R1 = 25;
    const teeth = 22;
    ctx.beginPath();
    for (let i = 0; i <= 160; i += 1) {
      const a = (i / 160) * Math.PI * 2 - Math.PI / 2;
      // base 5-lobed palmate silhouette, plus a fine saw-tooth ripple on top
      // of it so the margin reads as serrated rather than a smooth scallop
      const lobe = R0 + R1 * Math.cos(5 * a) * (0.55 + 0.45 * Math.cos(a * 0.5));
      const saw = 1 + 0.045 * Math.sin(a * teeth);
      const r = lobe * saw;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r * 0.92;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    const grad = ctx.createLinearGradient(cx, cy - R0 - R1, cx, cy + R0 + R1);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(1, 'rgba(190,190,190,0.95)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    // five primary veins, one per lobe, each with a few branching side veins
    for (let lobe = 0; lobe < 5; lobe += 1) {
      const a = (lobe / 5) * Math.PI * 2 - Math.PI / 2;
      const tipX = cx + Math.cos(a) * (R0 + R1) * 0.92;
      const tipY = cy + Math.sin(a) * (R0 + R1) * 0.84;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
      ctx.lineWidth = 0.7;
      for (let s = 1; s <= 3; s += 1) {
        const t = s / 4;
        const bx = cx + (tipX - cx) * t;
        const by = cy + (tipY - cy) * t;
        const side = Math.PI / 5.5;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(a + side) * 11, by + Math.sin(a + side) * 11);
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(a - side) * 11, by + Math.sin(a - side) * 11);
        ctx.stroke();
      }
    }
    ctx.restore();
    return new THREE.CanvasTexture(canvas);
  }

  /** A jagged, serrated, elongated tomato-leaflet silhouette. */
  function makeTomatoLeafTexture() {
    const w = 96; const h = 136;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const teeth = 13;
    ctx.beginPath();
    for (let i = 0; i <= 160; i += 1) {
      const t = i / 160;
      const y = t * h;
      const taper = Math.sin(Math.PI * t);
      const jag = 1 + 0.22 * Math.sin(t * teeth * Math.PI * 2);
      const half = (w * 0.34) * taper * jag;
      const x = cx + half;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    for (let i = 160; i >= 0; i -= 1) {
      const t = i / 160;
      const y = t * h;
      const taper = Math.sin(Math.PI * t);
      const jag = 1 + 0.22 * Math.sin(t * teeth * Math.PI * 2 + Math.PI);
      const half = (w * 0.34) * taper * jag;
      const x = cx - half;
      ctx.lineTo(x, y);
    }
    ctx.closePath();
    const grad = ctx.createLinearGradient(cx, 0, cx, h);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(1, 'rgba(200,200,200,0.95)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.moveTo(cx, 3); ctx.lineTo(cx, h - 3); ctx.stroke();
    ctx.lineWidth = 0.9;
    for (let i = 1; i < 6; i += 1) {
      const y = (i / 6) * h;
      ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx + 13, y - 8); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx - 13, y - 8); ctx.stroke();
    }
    ctx.restore();
    return new THREE.CanvasTexture(canvas);
  }

  /** A cracked, fissured bark texture for the grape vine's woody trunk
   * (colour comes from the trunk material's own base colour, same
   * grey-mask convention as the other procedural part textures). */
  function makeBarkTexture() {
    const w = 64; const h = 96;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const rnd2 = mulberry32(4201);
    ctx.fillStyle = '#b9b2a6';
    ctx.fillRect(0, 0, w, h);
    // vertical fibre streaks
    for (let x = 0; x < w; x += 1) {
      const tone = 140 + Math.floor(rnd2() * 70);
      ctx.fillStyle = `rgba(${tone},${tone - 6},${tone - 14},0.5)`;
      ctx.fillRect(x, 0, 1, h);
    }
    // horizontal/diagonal cracks and fissures typical of old vine wood
    ctx.strokeStyle = 'rgba(60,50,40,0.55)';
    for (let i = 0; i < 16; i += 1) {
      const y0 = rnd2() * h;
      ctx.lineWidth = 0.8 + rnd2() * 1.6;
      ctx.beginPath();
      ctx.moveTo(rnd2() * w, y0);
      let x = rnd2() * w;
      let y = y0;
      for (let seg = 0; seg < 4; seg += 1) {
        x += (rnd2() - 0.5) * 14;
        y += h / 5 + (rnd2() - 0.5) * 8;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    // small bark-plate highlights
    for (let i = 0; i < 90; i += 1) {
      const tone = 150 + Math.floor(rnd2() * 80);
      ctx.fillStyle = `rgba(${tone},${tone - 4},${tone - 10},${0.15 + rnd2() * 0.2})`;
      ctx.fillRect(rnd2() * w, rnd2() * h, 2 + rnd2() * 4, 1 + rnd2() * 3);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(1, 2);
    return texture;
  }

  /** Vineyard bed topsoil: dry earth flecked with small pebbles and a few
   * light tufts of grass, for Field C's bed only (every other field keeps
   * the plain shared soil texture, unaffected). */
  function makeVineyardSoilTexture() {
    return canvasTexture(256, (ctx, size) => {
      ctx.fillStyle = '#4b3524';
      ctx.fillRect(0, 0, size, size);
      const rnd2 = mulberry32(777);
      for (let i = 0; i < 1400; i += 1) {
        const shade = 40 + Math.floor(rnd2() * 60);
        ctx.fillStyle = `rgba(${shade + 18},${shade},${Math.max(10, shade - 16)},${0.2 + rnd2() * 0.35})`;
        ctx.fillRect(rnd2() * size, rnd2() * size, 1 + rnd2() * 3, 1 + rnd2() * 3);
      }
      // small rounded pebbles
      for (let i = 0; i < 70; i += 1) {
        const x = rnd2() * size; const y = rnd2() * size; const r = 1.5 + rnd2() * 2.6;
        const tone = 120 + Math.floor(rnd2() * 70);
        ctx.fillStyle = `rgba(${tone},${tone - 4},${tone - 10},0.85)`;
        ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.8, rnd2() * Math.PI, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = `rgba(${tone + 35},${tone + 30},${tone + 22},0.4)`;
        ctx.beginPath(); ctx.ellipse(x - r * 0.3, y - r * 0.3, r * 0.4, r * 0.3, 0, 0, Math.PI * 2); ctx.fill();
      }
      // sparse light grass tufts along the row edges
      for (let i = 0; i < 46; i += 1) {
        const x = rnd2() * size; const y = rnd2() * size;
        ctx.strokeStyle = `rgba(${110 + rnd2() * 40},${150 + rnd2() * 40},${70 + rnd2() * 30},0.8)`;
        ctx.lineWidth = 1;
        for (let blade = 0; blade < 3; blade += 1) {
          const lean = (rnd2() - 0.5) * 6;
          ctx.beginPath();
          ctx.moveTo(x + blade * 1.5, y);
          ctx.lineTo(x + blade * 1.5 + lean, y - 5 - rnd2() * 4);
          ctx.stroke();
        }
      }
    }, 5, 3);
  }

  /** A shared, slightly gnarled trunk: a cylinder whose rings are bent and
   * twisted so every grape vine reads as a real woody trunk, not a straight
   * post (one geometry, reused per-instance — the per-plant rotation and
   * scale already applied elsewhere keeps the field from looking repetitive). */
  function buildTwistedTrunkGeometry() {
    const geometry = new THREE.CylinderGeometry(0.075, 0.15, 1.3, 8, 7, false);
    const pos = geometry.attributes.position;
    const half = 0.65;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i); const y = pos.getY(i); const z = pos.getZ(i);
      const t = (y + half) / (half * 2); // 0 at the base, 1 at the top
      const bend = Math.sin(t * 2.4) * 0.09 + t * t * 0.1;
      const twist = t * 0.55;
      const cos = Math.cos(twist); const sin = Math.sin(twist);
      const rx = x * cos - z * sin;
      const rz = x * sin + z * cos;
      pos.setXYZ(i, rx + bend, y, rz);
    }
    geometry.computeVertexNormals();
    return geometry;
  }

  /** A leaf card with a gentle permanent cup/fold instead of a flat plane,
   * so grape foliage catches the sun unevenly like real leaves do. */
  function buildCurvedLeafGeometry() {
    const geometry = new THREE.PlaneGeometry(0.24, 0.15, 5, 4);
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i); const y = pos.getY(i);
      pos.setZ(i, (1 - (x * x) / 0.02) * 0.018 + Math.sin(y * 9) * 0.006);
    }
    geometry.computeVertexNormals();
    return geometry;
  }

  const skinTexture = makeSkinTexture(55);
  const stemTexture = makeStemTexture();
  const leafTexture = makeLeafTexture();
  const grapeLeafTexture = makeGrapeLeafTexture();
  const tomatoLeafTexture = makeTomatoLeafTexture();
  const barkTexture = makeBarkTexture();
  const vineyardSoilTexture = makeVineyardSoilTexture();
  const grapeTrunkGeometry = buildTwistedTrunkGeometry();
  const curvedLeafGeometry = buildCurvedLeafGeometry();
  // Flat quad; a painted, alpha-cutout leaf silhouette (see makeLeafTexture)
  // makes it read as a real leaf, not a floating card.
  const leafGeometry = new THREE.PlaneGeometry(0.22, 0.13);

  /** A ring of `n` leaves spiralling up around the stem, pointing outward. */
  function leafRing(n, baseHeight, heightStep, radius, droop) {
    const offsets = [];
    for (let i = 0; i < n; i += 1) {
      const angle = (i / n) * Math.PI * 2 + (i % 2) * 0.35;
      offsets.push({
        dx: Math.cos(angle) * radius, dz: Math.sin(angle) * radius, dy: baseHeight + i * heightStep,
        rot: [droop, angle, 0],
      });
    }
    return offsets;
  }

  /**
   * Per-crop plant anatomy: a stem/stalk, leaves, plus one or more distinct
   * fruit/head parts, so each of the six crops is recognisable at a glance
   * and reads as a real leafy plant (not a bare stick with balls on it).
   * Each offset is one sub-instance of that part per plant (e.g. three
   * tomatoes per plant); `rot` is a fixed local [x, y, z] tilt, `minGrowth`
   * hides a fruiting part until the plant has grown past that fraction of
   * its cycle (0 = always visible, grows with the stem), `tint` marks parts
   * that receive the ripeness colour change, `colorJitter` gives each
   * instance a slightly different shade so a whole field doesn't look like
   * identical copies of one plant, `leaf` applies the painted leaf-card
   * texture (alpha-cutout, double-sided) and `skin` applies the mottled
   * produce-skin texture to round fruit/stem shapes.
   */
  /** A tapering, cone-shaped bunch of individually placed berries (several
   * rows, narrowing toward the bottom), instead of a handful of scattered
   * spheres — the same arrangement as the grape realism showcase. */
  function grapeCluster(baseDy, baseDz) {
    const offs = [];
    const rows = 4;
    const rnd2 = mulberry32(31337);
    for (let r = 0; r < rows; r += 1) {
      const rowRadius = 0.065 * (1 - r / rows) + 0.012;
      const count = Math.max(2, Math.round(5 * (1 - r / rows)) + 1);
      for (let k = 0; k < count; k += 1) {
        const a = (k / count) * Math.PI * 2;
        offs.push({
          dx: Math.cos(a) * rowRadius,
          dy: baseDy - r * 0.055,
          dz: baseDz + Math.sin(a) * rowRadius,
          // every berry its own size, so a cluster isn't a mould of identical balls
          scale: 0.78 + rnd2() * 0.5,
        });
      }
    }
    return offs;
  }

  function cropPartDefs(crop) {
    const stem = {
      key: 'stem', geometry: new THREE.CylinderGeometry(0.055, 0.075, 0.58, 7), color: 0x3a6b2e,
      offsets: [{ dy: 0.29 }], scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0, skin: true,
    };
    switch (crop) {
      case 'grape':
        // A gnarled, twisted woody trunk, three layered rings of serrated
        // palmate leaves (dense enough to cover the trellis with few gaps,
        // a handful tinted yellow like real ageing leaves), and a tapering
        // cone-shaped cluster of individually sized berries with a glossy,
        // faintly frosted ("bloom") skin — matching the grape realism showcase.
        return [
          {
            key: 'trunk', geometry: grapeTrunkGeometry, color: 0x5d4836,
            offsets: [{ dy: 0.65 }], scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0, skin: true, barkTex: true,
          },
          {
            key: 'leaves', geometry: curvedLeafGeometry, color: 0x4a7c3a, colorJitter: 0.14,
            leafTex: grapeLeafTexture, yellowFrac: 0.1,
            offsets: [
              ...leafRing(10, 0.46, 0.085, 0.34, -0.05),
              ...leafRing(9, 0.72, 0.085, 0.29, -0.2),
              ...leafRing(7, 0.96, 0.08, 0.21, -0.35),
            ],
            scaleXYZ: [2.3, 2.3, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            key: 'clusters', geometry: new THREE.IcosahedronGeometry(0.052, 1), color: 0x90b44b,
            colorJitter: 0.1, glossy: true, frost: true,
            offsets: grapeCluster(0.78, 0.18),
            scaleXYZ: [1, 1, 1], tint: true, minGrowth: 0.45, skin: true,
          },
        ];
      case 'maize':
        return [
          {
            key: 'stalk', geometry: new THREE.CylinderGeometry(0.055, 0.1, 1.35, 7), color: 0x3a6b2e,
            offsets: [{ dy: 0.675 }], scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0, skin: true,
          },
          {
            key: 'leaves', geometry: leafGeometry, color: 0x4a7c2e, colorJitter: 0.12,
            offsets: [...leafRing(5, 0.3, 0.26, 0.11, 0.35), ...leafRing(4, 0.95, 0.12, 0.09, 0.25)],
            scaleXYZ: [2.1, 1.4, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            // a small feathery plume instead of one bare spike
            key: 'tassel', geometry: new THREE.ConeGeometry(0.04, 0.26, 5), color: 0xb08d3e,
            offsets: [
              { dy: 1.5 }, { dx: 0.03, dy: 1.46, rot: [0, 0, 0.25] }, { dx: -0.03, dy: 1.46, rot: [0, 0, -0.25] },
              { dz: 0.03, dy: 1.44, rot: [0.25, 0, 0] },
            ],
            scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0.45, skin: true,
          },
          {
            // a cob shape (capsule, not a sharp cone) peeking out of green husk leaves
            key: 'ear', geometry: new THREE.CapsuleGeometry(0.1, 0.32, 3, 8), color: 0x7e9c3e,
            offsets: [{ dx: 0.15, dy: 0.95, dz: 0.03, rot: [1.5, 0, 0] }],
            scaleXYZ: [1, 1, 1], tint: true, minGrowth: 0.4, skin: true,
          },
          {
            key: 'husk', geometry: leafGeometry, color: 0x5f8a3a,
            offsets: [
              { dx: 0.13, dy: 0.78, dz: 0.03, rot: [1.4, 0.3, 0] },
              { dx: 0.17, dy: 0.78, dz: 0.06, rot: [1.4, -0.4, 0] },
            ],
            scaleXYZ: [1.1, 1.6, 1], tint: false, minGrowth: 0.3, leaf: true,
          },
        ];
      case 'lettuce':
        return [
          {
            key: 'core', geometry: new THREE.SphereGeometry(0.16, 10, 8), color: 0x6fb548,
            offsets: [{ dy: 0.14 }], scaleXYZ: [1, 0.85, 1], tint: true, minGrowth: 0, skin: true,
          },
          {
            key: 'leaves', geometry: leafGeometry, color: 0x79c257, colorJitter: 0.1,
            offsets: [
              ...leafRing(6, 0.1, 0.006, 0.14, -0.15),
              ...leafRing(8, 0.08, 0.004, 0.24, -0.45),
            ],
            scaleXYZ: [1.3, 1.6, 1], tint: true, minGrowth: 0, leaf: true,
          },
        ];
      case 'beans':
        return [
          stem,
          {
            key: 'leaves', geometry: leafGeometry, color: 0x3f8a3f, colorJitter: 0.12,
            offsets: leafRing(4, 0.22, 0.13, 0.1, -0.3),
            scaleXYZ: [1.1, 1.2, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            key: 'pods', geometry: new THREE.CapsuleGeometry(0.045, 0.22, 3, 8), color: 0x2f7d44,
            offsets: [
              { dx: 0.1, dy: 0.5, dz: 0.05, rot: [1.2, 0.4, 0] },
              { dx: -0.08, dy: 0.4, dz: -0.06, rot: [1.3, -0.3, 0] },
            ],
            scaleXYZ: [1, 1, 1], tint: true, minGrowth: 0.35, skin: true,
          },
        ];
      case 'pepper':
        return [
          stem,
          {
            key: 'leaves', geometry: leafGeometry, color: 0x2f6b2a, colorJitter: 0.12,
            offsets: leafRing(5, 0.2, 0.1, 0.1, -0.3),
            scaleXYZ: [1.1, 1.2, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            key: 'fruit', geometry: new THREE.SphereGeometry(0.1, 9, 7), color: 0x3f8f3a,
            offsets: [
              { dx: 0.11, dy: 0.48, dz: 0.05, rot: [0, 0.3, 0] },
              { dx: -0.1, dy: 0.4, dz: -0.04, rot: [0, -0.25, 0] },
            ],
            scaleXYZ: [0.9, 1.3, 0.9], tint: true, minGrowth: 0.4, skin: true,
          },
        ];
      case 'cucumber':
        return [
          stem,
          {
            key: 'leaves', geometry: leafGeometry, color: 0x3a7a3a, colorJitter: 0.1,
            offsets: leafRing(5, 0.2, 0.11, 0.13, -0.25),
            scaleXYZ: [1.3, 1.3, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            key: 'fruit', geometry: new THREE.CapsuleGeometry(0.06, 0.4, 3, 8), color: 0x2f7d44,
            offsets: [
              { dx: 0.13, dy: 0.42, dz: 0.04, rot: [1.5, 0.2, 0] },
              { dx: -0.1, dy: 0.32, dz: -0.05, rot: [1.4, -0.3, 0] },
            ],
            scaleXYZ: [1, 1, 1], tint: true, minGrowth: 0.4, skin: true,
          },
        ];
      case 'sunflower':
        // A single tall stalk topped with one unmistakable flower head: a
        // bright yellow petal disc behind a darker seed-centre disc that
        // tints brown as the head dries down and ripens.
        return [
          {
            key: 'stalk', geometry: new THREE.CylinderGeometry(0.06, 0.1, 1.3, 7), color: 0x4a7c2e,
            offsets: [{ dy: 0.65 }], scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0, skin: true,
          },
          {
            key: 'leaves', geometry: leafGeometry, color: 0x4f8a33, colorJitter: 0.1,
            offsets: [
              { dx: 0.14, dy: 0.5, dz: 0.03, rot: [0.3, 0.6, 0] },
              { dx: -0.13, dy: 0.65, dz: -0.02, rot: [0.3, -0.9, 0] },
              { dx: 0.1, dy: 0.85, dz: 0.08, rot: [0.3, 1.8, 0] },
            ],
            scaleXYZ: [2.4, 2.1, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            // the petal disc: a very flat wide cylinder tilted to face outward
            key: 'petals', geometry: new THREE.CylinderGeometry(0.22, 0.22, 0.02, 12), color: 0xf3c012,
            offsets: [{ dy: 1.28, dz: 0.02, rot: [1.15, 0, 0] }],
            scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0.35, skin: true,
          },
          {
            // the seed centre, slightly in front: unripe yellow-green -> dry brown
            key: 'head', geometry: new THREE.CylinderGeometry(0.12, 0.12, 0.02, 12), color: 0xcdb23a,
            offsets: [{ dy: 1.28, dz: 0.09, rot: [1.15, 0, 0] }],
            scaleXYZ: [1, 1, 1], tint: true, minGrowth: 0.35, skin: true,
          },
        ];
      case 'pumpkin':
        // A low sprawling vine: broad ground-level leaves around one or two
        // ribbed fruit that turn from green to deep orange as they ripen.
        return [
          {
            key: 'crown', geometry: new THREE.CylinderGeometry(0.05, 0.08, 0.22, 6), color: 0x3f6b2e,
            offsets: [{ dy: 0.11 }], scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0, skin: true,
          },
          {
            key: 'leaves', geometry: leafGeometry, color: 0x3f7a35, colorJitter: 0.12,
            offsets: leafRing(7, 0.14, 0.01, 0.26, 0.05),
            scaleXYZ: [2.6, 2.2, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            key: 'fruit', geometry: new THREE.SphereGeometry(0.13, 9, 7), color: 0x4a7c3a,
            offsets: [
              { dx: 0.14, dy: 0.1, dz: 0.1 },
              { dx: -0.13, dy: 0.09, dz: -0.08 },
            ],
            scaleXYZ: [1, 0.78, 1], tint: true, minGrowth: 0.4, skin: true,
          },
        ];
      default: // tomato
        return [
          stem,
          {
            // the support stake the stem is tied to
            key: 'stake', geometry: new THREE.CylinderGeometry(0.018, 0.022, 0.64, 6), color: 0x8a6b43,
            offsets: [{ dx: 0.09, dy: 0.32, dz: 0.02 }], scaleXYZ: [1, 1, 1], tint: false, minGrowth: 0,
          },
          {
            key: 'leaves', geometry: leafGeometry, color: 0x2f6b2a, colorJitter: 0.12, leafTex: tomatoLeafTexture,
            offsets: leafRing(7, 0.22, 0.09, 0.1, -0.3),
            scaleXYZ: [1.3, 1.6, 1], tint: false, minGrowth: 0, leaf: true,
          },
          {
            key: 'fruit', geometry: new THREE.SphereGeometry(0.1, 9, 7), color: 0x3e6b2f, colorJitter: 0.06, glossy: true,
            offsets: [
              { dx: 0.09, dy: 0.62, dz: 0.05 },
              { dx: -0.08, dy: 0.56, dz: -0.06 },
              { dx: 0.02, dy: 0.7, dz: 0.08 },
              { dx: 0.12, dy: 0.46, dz: -0.04 },
            ],
            scaleXYZ: [1, 1, 1], tint: true, minGrowth: 0.35, skin: true,
          },
        ];
    }
  }

  let grapeRobotSite = null;
  SITE.zones.forEach((zone) => {
    const group = new THREE.Group();
    world.add(group);
    const bedTop = 0.5;
    const halfX = zone.size.x / 2;
    const halfZ = zone.size.z / 2;

    // per-field clone so the intelligence layer can tint each bed by its soil moisture
    const bedMaterial = materials.soil.clone();
    if (zone.crop === 'grape') bedMaterial.map = vineyardSoilTexture; // pebbly, lightly grassy vineyard row soil
    addBox(group, [zone.size.x, 0.5, zone.size.z], [zone.center.x, 0.25, zone.center.z], bedMaterial, {
      castShadow: false, receiveShadow: true,
    });

    // wooden edge around each bed
    const edgeMaterial = materials.wood;
    addBox(group, [zone.size.x + 0.3, 0.18, 0.28], [zone.center.x, 0.58, zone.center.z - halfZ], edgeMaterial, { castShadow: false });
    addBox(group, [zone.size.x + 0.3, 0.18, 0.28], [zone.center.x, 0.58, zone.center.z + halfZ], edgeMaterial, { castShadow: false });
    addBox(group, [0.28, 0.18, zone.size.z + 0.3], [zone.center.x - halfX, 0.58, zone.center.z], edgeMaterial, { castShadow: false });
    addBox(group, [0.28, 0.18, zone.size.z + 0.3], [zone.center.x + halfX, 0.58, zone.center.z], edgeMaterial, { castShadow: false });

    // plants (instanced: one draw call per plant part, e.g. stem + fruit cluster)
    const rnd = mulberry32(101 + zone.id.charCodeAt(0) * 17);
    const rows = 4;
    const cols = 8;
    const crop = zone.crop;

    const plantBases = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const x = zone.center.x - halfX + 1.7 + (col * (zone.size.x - 3.4)) / (cols - 1) + (rnd() - 0.5) * 0.3;
        const z = zone.center.z - halfZ + 1.9 + (row * (zone.size.z - 3.8)) / (rows - 1) + (rnd() - 0.5) * 0.3;
        const baseScale = 0.82 + rnd() * 0.36;
        const rotY = rnd() * Math.PI * 2;
        plantBases.push({ x, z, baseScale, rotY });
      }
    }

    // grape trellis: a wooden post at each end of every row with two sagging
    // steel wires strung between them, that the vines climb and hang from
    if (crop === 'grape') {
      const postMaterial = materials.wood;
      const wireMaterial = materials.darkMetal;
      const postX = [zone.center.x - halfX + 0.25, zone.center.x + halfX - 0.25];
      for (let row = 0; row < rows; row += 1) {
        const rowZ = zone.center.z - halfZ + 1.9 + (row * (zone.size.z - 3.8)) / (rows - 1);
        postX.forEach((px) => {
          addCylinder(group, 0.05, 0.065, 1.55, [px, 0.775, rowZ], postMaterial, { segments: 6 });
        });
        [0.95, 1.3].forEach((wireY) => {
          addTube(group, [
            [postX[0], wireY, rowZ], [(postX[0] + postX[1]) / 2, wireY - 0.025, rowZ], [postX[1], wireY, rowZ],
          ], 0.012, wireMaterial, 8);
        });
      }
    }

    if (crop === 'grape') {
      grapeRobotSite = { group, plantBases, rows, cols, bedTop };
    }

    const instanceColorTmp = new THREE.Color();
    const parts = cropPartDefs(crop).map((def) => {
      const count = plantBases.length * def.offsets.length;
      // per-field clone so crop maturity can be shown as a colour change.
      // glossy fruit (grape/tomato skin) just uses a lower roughness for a
      // sharper sun highlight: a physical/clearcoat material would need a
      // scene environment map to avoid looking dark, which this scene has not.
      const material = new THREE.MeshStandardMaterial({
        color: def.color, roughness: def.glossy ? 0.32 : 0.85, metalness: def.glossy ? 0.05 : 0,
      });
      if (def.frost) {
        // a faint powdery "bloom" coating: slightly translucent and a touch
        // paler than the raw skin colour underneath
        material.transparent = true;
        material.opacity = 0.93;
        material.color.lerp(new THREE.Color(0xffffff), 0.08);
      }
      if (def.leaf) {
        // alpha-test cutout (not `transparent`) so overlapping leaf cards still
        // depth-sort and shadow correctly against each other and other meshes
        material.map = def.leafTex || leafTexture;
        material.alphaTest = 0.5;
        material.side = THREE.DoubleSide;
      } else if (def.barkTex) {
        material.map = barkTexture;
      } else if (def.skin) {
        material.map = def.key === 'stem' || def.key === 'stalk' ? stemTexture : skinTexture;
      }
      const mesh = new THREE.InstancedMesh(def.geometry, material, count);
      mesh.castShadow = true;
      mesh.receiveShadow = !def.leaf;
      const instances = [];
      let i = 0;
      plantBases.forEach((plant) => {
        def.offsets.forEach((off) => {
          const rot = off.rot || [0, 0, 0];
          instances.push({
            x: plant.x, z: plant.z, baseScale: plant.baseScale,
            dx: off.dx || 0, dy: off.dy || 0, dz: off.dz || 0,
            rotX: rot[0], rotY: plant.rotY + rot[1], rotZ: rot[2],
            scaleXYZ: def.scaleXYZ, extraScale: off.scale || 1,
          });
          // subtle per-plant shade variation so a field isn't identical copies;
          // a small fraction of grape leaves instead turn an ageing yellow-brown
          if (def.yellowFrac && rnd() < def.yellowFrac) {
            instanceColorTmp.set(0xb59a3a).multiplyScalar(0.85 + rnd() * 0.3);
            mesh.setColorAt(i, instanceColorTmp);
          } else if (def.colorJitter) {
            const shade = 1 + (rnd() - 0.5) * 2 * def.colorJitter;
            instanceColorTmp.set(def.color).multiplyScalar(shade);
            mesh.setColorAt(i, instanceColorTmp);
          }
          i += 1;
        });
      });
      if (def.colorJitter || def.yellowFrac) mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
      return {
        key: def.key, mesh, material, baseColor: material.color.clone(),
        tint: Boolean(def.tint), minGrowth: def.minGrowth || 0, instances, glossy: Boolean(def.glossy),
        fullCount: count,
      };
    });

    // pulsing highlight ring that follows the active telemetry source
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.3, 0.075, 8, 44),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.0, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(zone.soilSensor.x, 0.6, zone.soilSensor.z);
    world.add(ring);

    group.traverse((child) => {
      if (child.isMesh) child.userData.fieldId = zone.id;
    });
    zoneVisuals[zone.id] = {
      group, ring, bedTop, bedMaterial, parts, growth: null, crop,
      center: { x: zone.center.x, z: zone.center.z },
    };
    applyFieldGrowth(zone.id, zone.id === 'A' ? 0 : 1); // Field A starts as bare, unplanted land
  });

  /* ---------------- vineyard inspection robot (Field C only) ---------------- */
  const vineyardRobot = grapeRobotSite
    ? createVineyardRobot({
      scene: grapeRobotSite.group,
      plantBases: grapeRobotSite.plantBases,
      rows: grapeRobotSite.rows,
      cols: grapeRobotSite.cols,
      bedTop: grapeRobotSite.bedTop,
      camera,
      controls,
      telemetry: createRobotTelemetrySource(grapeRobotSite.rows * grapeRobotSite.cols),
    })
    : null;

  /* ---------------- water tank ---------------- */
  const tankSpec = SITE.tanks[0];
  const tankGroup = new THREE.Group();
  world.add(tankGroup);
  const tankBaseY = 2.2;
  const tankTopY = tankBaseY + tankSpec.height;

  [[-2.5, -2.5], [2.5, -2.5], [-2.5, 2.5], [2.5, 2.5]].forEach(([dx, dz]) => {
    addCylinder(tankGroup, 0.15, 0.18, tankBaseY, [tankSpec.x + dx, tankBaseY / 2, tankSpec.z + dz], materials.darkMetal);
  });

  addMesh(
    tankGroup,
    new THREE.CylinderGeometry(tankSpec.radius, tankSpec.radius, tankSpec.height, 28, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x5f7f93, roughness: 0.5, metalness: 0.55, side: THREE.DoubleSide }),
    { position: [tankSpec.x, tankBaseY + tankSpec.height / 2, tankSpec.z] },
  );
  [0.18, 0.5, 0.82].forEach((fraction) => {
    addMesh(
      tankGroup,
      new THREE.TorusGeometry(tankSpec.radius + 0.02, 0.07, 6, 32),
      materials.metal,
      { position: [tankSpec.x, tankBaseY + tankSpec.height * fraction, tankSpec.z], rotation: [Math.PI / 2, 0, 0] },
    );
  });
  addMesh(tankGroup, new THREE.CylinderGeometry(tankSpec.radius, tankSpec.radius, 0.18, 28), materials.darkMetal, {
    position: [tankSpec.x, tankTopY, tankSpec.z],
  });
  addMesh(tankGroup, new THREE.CylinderGeometry(0.6, 0.6, 0.22, 16), materials.metal, {
    position: [tankSpec.x, tankTopY + 0.18, tankSpec.z],
  });

  const waterMaterial = new THREE.MeshStandardMaterial({
    color: 0x1d8dc0, roughness: 0.22, metalness: 0.1, transparent: true, opacity: 0.8,
    emissive: 0x0a4d66, emissiveIntensity: 0.35,
  });
  const waterFill = addMesh(
    tankGroup,
    new THREE.CylinderGeometry(tankSpec.radius - 0.18, tankSpec.radius - 0.18, tankSpec.height * 0.62, 28),
    waterMaterial,
    { position: [tankSpec.x, tankBaseY + tankSpec.height * 0.31, tankSpec.z], castShadow: false },
  );
  const waterSurfaceMaterial = new THREE.MeshStandardMaterial({
    color: 0x6fdcff, roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.85,
    emissive: 0x1aa3cc, emissiveIntensity: 0.45,
  });
  const waterSurface = addMesh(
    tankGroup,
    new THREE.CircleGeometry(tankSpec.radius - 0.2, 32),
    waterSurfaceMaterial,
    { position: [tankSpec.x, tankBaseY + tankSpec.height * 0.62, tankSpec.z], rotation: [-Math.PI / 2, 0, 0], castShadow: false },
  );

  for (let i = 0; i < 7; i += 1) {
    addBox(tankGroup, [0.07, 0.06, 0.46], [tankSpec.x + tankSpec.radius + 0.12, 2.5 + i * 0.62, tankSpec.z], materials.metal);
  }
  addBox(tankGroup, [0.07, 4.5, 0.07], [tankSpec.x + tankSpec.radius + 0.12, 4.4, tankSpec.z - 0.22], materials.metal);
  addBox(tankGroup, [0.07, 4.5, 0.07], [tankSpec.x + tankSpec.radius + 0.12, 4.4, tankSpec.z + 0.22], materials.metal);

  /* ---------------- pump ---------------- */
  const pumpGroup = new THREE.Group();
  world.add(pumpGroup);
  const pumpX = SITE.pump.x;
  const pumpZ = SITE.pump.z;
  addBox(pumpGroup, [2.8, 0.28, 2.1], [pumpX, 0.14, pumpZ], materials.darkMetal);
  const motorMaterial = new THREE.MeshStandardMaterial({ color: 0x3f6f92, roughness: 0.42, metalness: 0.6 });
  addMesh(pumpGroup, new THREE.CylinderGeometry(0.62, 0.62, 1.8, 20), motorMaterial, {
    position: [pumpX, 0.95, pumpZ], rotation: [0, 0, Math.PI / 2],
  });
  addMesh(pumpGroup, new THREE.CylinderGeometry(0.5, 0.62, 0.55, 20), materials.metal, {
    position: [pumpX + 1.05, 0.95, pumpZ], rotation: [0, 0, Math.PI / 2],
  });
  addBox(pumpGroup, [0.5, 0.5, 0.5], [pumpX - 1.1, 0.85, pumpZ], materials.darkMetal);
  addCylinder(pumpGroup, 0.16, 0.16, 1.4, [pumpX + 1.1, 1.7, pumpZ], materials.metal);
  addCylinder(pumpGroup, 0.16, 0.16, 1.3, [pumpX, 1.62, pumpZ], materials.metal);

  const impeller = new THREE.Group();
  impeller.position.set(pumpX + 1.32, 0.95, pumpZ);
  for (let i = 0; i < 4; i += 1) {
    const blade = addBox(impeller, [0.06, 0.42, 0.1], [0, 0, 0], materials.white, { castShadow: false });
    blade.rotation.x = (Math.PI / 2) * i;
    blade.position.set(0, Math.cos((Math.PI / 2) * i) * 0.22, Math.sin((Math.PI / 2) * i) * 0.22);
  }
  pumpGroup.add(impeller);

  const pumpLedMaterial = new THREE.MeshStandardMaterial({
    color: 0x333333, emissive: 0x34d399, emissiveIntensity: 0.0, roughness: 0.4,
  });
  addMesh(pumpGroup, new THREE.SphereGeometry(0.11, 12, 10), pumpLedMaterial, {
    position: [pumpX + 1.32, 1.55, pumpZ], castShadow: false,
  });

  /* ---------------- pipes, valves and drip lines ---------------- */
  const flowMap = flowTexture();
  flowMap.repeat.set(34, 1);
  const pipeMaterial = new THREE.MeshStandardMaterial({
    map: flowMap, color: 0xbcd2e0, roughness: 0.36, metalness: 0.55,
    emissive: 0x0a4155, emissiveIntensity: 0.25,
  });

  addTube(world, [
    [tankSpec.x, 0.55, tankSpec.z - 2.2],
    [tankSpec.x, 0.55, pumpZ + 1.2],
    [tankSpec.x, 0.95, pumpZ + 0.6],
  ], 0.2, pipeMaterial, 40);

  addTube(world, [
    [pumpX + 0.2, 2.3, pumpZ],
    [pumpX + 0.2, 0.55, pumpZ],
    [pumpX + 0.2, 0.55, 6.5],
    [8, 0.55, 6.5],
  ], 0.24, pipeMaterial, 120);

  SITE.pipes.risers.forEach((riser) => {
    addTube(world, [
      [riser.x, 0.55, 6.5],
      [riser.x, 0.55, riser.toZ],
    ], 0.16, pipeMaterial, 24);
    addBox(world, [0.55, 0.55, 0.5], [riser.x, 0.52, riser.toZ], materials.darkMetal);
    addBox(world, [0.42, 0.42, 0.34], [riser.x, 0.92, riser.toZ], new THREE.MeshStandardMaterial({ color: 0x2f7d55, roughness: 0.6, metalness: 0.4 }));
  });

  // drip lines: one material per field so field irrigation can be shown
  const dripMaterials = {};
  SITE.zones.forEach((zone) => {
    dripMaterials[zone.id] = pipeMaterial.clone();
    [-2.9, 0, 2.9].forEach((offset) => {
      addTube(world, [
        [zone.center.x - zone.size.x / 2 + 1.2, 0.53, zone.center.z + offset],
        [zone.center.x + zone.size.x / 2 - 1.2, 0.53, zone.center.z + offset],
      ], 0.055, dripMaterials[zone.id], 36);
    });
  });

  /* ---------------- soil moisture sensors ---------------- */
  const soilSensors = {};
  SITE.zones.forEach((zone) => {
    const group = new THREE.Group();
    world.add(group);
    const x = zone.soilSensor.x;
    const z = zone.soilSensor.z;
    addCylinder(group, 0.045, 0.045, 0.95, [x, 0.98, z], materials.metal, { segments: 8 });
    addCylinder(group, 0.028, 0.028, 0.55, [x, 0.28, z], materials.metal, { segments: 8 });
    addBox(group, [0.34, 0.24, 0.2], [x, 1.5, z], materials.white);
    const ledMaterial = new THREE.MeshStandardMaterial({
      color: 0x0b2c35, emissive: 0x22d3ee, emissiveIntensity: 0.9, roughness: 0.3,
    });
    addMesh(group, new THREE.SphereGeometry(0.07, 10, 8), ledMaterial, {
      position: [x, 1.5, z + 0.12], castShadow: false,
    });
    addBox(group, [0.44, 0.04, 0.3], [x, 1.66, z], new THREE.MeshStandardMaterial({
      color: 0x1d3557, roughness: 0.35, metalness: 0.5,
    }), { rotation: [-0.18, 0, 0], castShadow: false });
    soilSensors[zone.id] = {
      group, ledMaterial, position: new THREE.Vector3(x, 2.05, z),
    };
  });

  /* ---------------- ESP32 + LoRa end nodes ---------------- */
  const nodeVisuals = {};
  Object.entries(SITE.nodes).forEach(([key, node]) => {
    const group = new THREE.Group();
    world.add(group);
    addCylinder(group, 0.07, 0.09, 0.55, [node.x, 0.28, node.z], materials.metal, { segments: 8 });
    addBox(group, [0.92, 0.5, 0.62], [node.x, 0.72, node.z], new THREE.MeshStandardMaterial({
      color: 0xd6dee6, roughness: 0.65, metalness: 0.15,
    }));
    addBox(group, [0.72, 0.035, 0.44], [node.x, 0.99, node.z], new THREE.MeshStandardMaterial({
      color: 0x1f6b3a, roughness: 0.7,
    }));
    addCylinder(group, 0.026, 0.026, 2.6, [node.x + 0.28, 2.25, node.z], materials.darkMetal, { segments: 6 });
    const tipMaterial = new THREE.MeshStandardMaterial({
      color: 0x0f2b2a, emissive: 0x34d399, emissiveIntensity: 1.3, roughness: 0.3,
    });
    addMesh(group, new THREE.SphereGeometry(0.075, 10, 8), tipMaterial, {
      position: [node.x + 0.28, 3.55, node.z], castShadow: false,
    });
    const ledMaterial = new THREE.MeshStandardMaterial({
      color: 0x0b2c35, emissive: 0x34d399, emissiveIntensity: 0.9, roughness: 0.3,
    });
    addMesh(group, new THREE.SphereGeometry(0.055, 8, 6), ledMaterial, {
      position: [node.x - 0.3, 0.74, node.z + 0.33], castShadow: false,
    });
    // Invisible pick proxy: makes the small node easier to click/raycast.
    addBox(group, [1.15, 1.8, 0.95], [node.x, 1.0, node.z], new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0, depthWrite: false, toneMapped: false,
    }), { castShadow: false, receiveShadow: false });
    nodeVisuals[key] = {
      group, ledMaterial, tipMaterial,
      position: new THREE.Vector3(node.x + 0.28, 3.7, node.z),
    };
  });

  /* ---------------- air temperature / humidity node ---------------- */
  const airGroup = new THREE.Group();
  world.add(airGroup);
  const airX = SITE.airNode.x;
  const airZ = SITE.airNode.z;
  addCylinder(airGroup, 0.07, 0.09, 2.7, [airX, 1.35, airZ], materials.metal, { segments: 8 });
  [2.18, 2.3, 2.42].forEach((y) => {
    addCylinder(airGroup, 0.32, 0.32, 0.055, [airX, y, airZ], materials.white, { segments: 18 });
  });
  addBox(airGroup, [0.3, 0.34, 0.22], [airX, 1.92, airZ], materials.white);
  const airLedMaterial = new THREE.MeshStandardMaterial({
    color: 0x201a35, emissive: 0xa78bfa, emissiveIntensity: 1.1, roughness: 0.3,
  });
  addMesh(airGroup, new THREE.SphereGeometry(0.06, 10, 8), airLedMaterial, {
    position: [airX, 1.92, airZ + 0.13], castShadow: false,
  });
  // small radiation shield cap
  addCylinder(airGroup, 0.38, 0.38, 0.07, [airX, 2.52, airZ], materials.white, { segments: 18 });

  /* ---------------- LoRa gateway ---------------- */
  const gatewayGroup = new THREE.Group();
  world.add(gatewayGroup);
  const gwX = SITE.gateway.x;
  const gwZ = SITE.gateway.z;
  const mastHeight = SITE.gateway.mastHeight;
  addBox(gatewayGroup, [1.9, 0.5, 1.5], [gwX, 0.25, gwZ], materials.concrete);
  addBox(gatewayGroup, [1.2, 1.15, 0.9], [gwX, 1.08, gwZ], materials.darkMetal);
  for (let i = 0; i < 4; i += 1) {
    addBox(gatewayGroup, [0.62, 0.045, 0.02], [gwX, 0.72 + i * 0.22, gwZ + 0.46], materials.metal, { castShadow: false });
  }
  addCylinder(gatewayGroup, 0.11, 0.14, mastHeight, [gwX, mastHeight / 2 + 0.6, gwZ], materials.metal, { segments: 10 });
  addBox(gatewayGroup, [2.7, 0.09, 0.09], [gwX, 11.55, gwZ], materials.darkMetal);
  [-1.0, 0, 1.0].forEach((dx) => {
    addCylinder(gatewayGroup, 0.03, 0.03, 1.7, [gwX + dx, 12.4, gwZ], materials.metal, { segments: 6 });
  });
  addBox(gatewayGroup, [3.2, 0.08, 1.9], [gwX, 9.5, gwZ], new THREE.MeshStandardMaterial({
    color: 0x12283f, roughness: 0.25, metalness: 0.65,
  }), { rotation: [-0.52, 0, 0] });
  const beaconMaterial = new THREE.MeshStandardMaterial({
    color: 0x3a2a08, emissive: 0xf59e0b, emissiveIntensity: 1.5, roughness: 0.3,
  });
  addMesh(gatewayGroup, new THREE.SphereGeometry(0.14, 12, 10), beaconMaterial, {
    position: [gwX, 13.45, gwZ], castShadow: false,
  });

  /* ---------------- edge server / storage ---------------- */
  const serverGroup = new THREE.Group();
  world.add(serverGroup);
  const srvX = SITE.server.x;
  const srvZ = SITE.server.z;
  addBox(serverGroup, [1.6, 2.3, 1.05], [srvX, 1.15, srvZ], new THREE.MeshStandardMaterial({
    color: 0x1b2733, roughness: 0.6, metalness: 0.45,
  }));
  addBox(serverGroup, [1.66, 0.07, 1.11], [srvX, 2.32, srvZ], materials.metal);
  const serverLedGreen = new THREE.MeshStandardMaterial({ color: 0x0b2c35, emissive: 0x34d399, emissiveIntensity: 1.2 });
  const serverLedCyan = new THREE.MeshStandardMaterial({ color: 0x0b2c35, emissive: 0x22d3ee, emissiveIntensity: 1.1 });
  for (let i = 0; i < 9; i += 1) {
    addBox(serverGroup, [0.06, 0.05, 0.03], [
      srvX - 0.5 + (i % 3) * 0.16, 0.45 + Math.floor(i / 3) * 0.62, srvZ + 0.54,
    ], i % 2 === 0 ? serverLedGreen : serverLedCyan, { castShadow: false });
  }
  addBox(serverGroup, [1.7, 0.06, 1.15], [srvX, 0.03, srvZ], materials.darkMetal);

  /* ---------------- time-series database cabinet ---------------- */
  const dbGroup = new THREE.Group();
  world.add(dbGroup);
  const dbX = SITE.database.x;
  const dbZ = SITE.database.z;
  addBox(dbGroup, [1.3, 1.9, 0.9], [dbX, 0.95, dbZ], new THREE.MeshStandardMaterial({
    color: 0x182230, roughness: 0.55, metalness: 0.5,
  }));
  addBox(dbGroup, [1.36, 0.07, 0.96], [dbX, 1.93, dbZ], materials.metal);
  for (let i = 0; i < 6; i += 1) {
    addBox(dbGroup, [0.9, 0.15, 0.03], [dbX, 0.33 + i * 0.26, dbZ + 0.46], new THREE.MeshStandardMaterial({
      color: 0x2b3a4a, roughness: 0.7, metalness: 0.35,
    }), { castShadow: false });
  }
  const dbLedMaterial = new THREE.MeshStandardMaterial({ color: 0x0b2c35, emissive: 0x22d3ee, emissiveIntensity: 1.2 });
  for (let i = 0; i < 6; i += 1) {
    addBox(dbGroup, [0.05, 0.05, 0.03], [dbX + 0.47, 0.36 + i * 0.26, dbZ + 0.47], dbLedMaterial, { castShadow: false });
  }
  addBox(dbGroup, [1.4, 0.05, 1.0], [dbX, 0.03, dbZ], materials.darkMetal);

  /* ---------------- monitoring station + screen ---------------- */
  const stationGroup = new THREE.Group();
  world.add(stationGroup);
  const st = SITE.station;
  addBox(stationGroup, [st.width, st.height, st.depth], [st.x, st.height / 2, st.z], new THREE.MeshStandardMaterial({
    color: 0x24374a, roughness: 0.75, metalness: 0.2,
  }));
  addBox(stationGroup, [st.width + 0.35, 1.6, st.depth + 0.35], [st.x, 3.95, st.z], materials.glass, {
    castShadow: false, receiveShadow: false,
  });
  addBox(stationGroup, [st.width + 0.9, 0.3, st.depth + 0.9], [st.x, st.height + 0.15, st.z], materials.darkMetal);
  addBox(stationGroup, [1.7, 2.4, 0.14], [st.x - 3.9, 1.2, st.z + st.depth / 2 + 0.02], new THREE.MeshStandardMaterial({
    color: 0x14212e, roughness: 0.5, metalness: 0.3,
  }), { castShadow: false });
  [[-3.6, -2.6], [0.6, -2.6]].forEach(([dx, dz]) => {
    addBox(stationGroup, [3.8, 0.09, 2.7], [st.x + dx, st.height + 0.55, st.z + dz], new THREE.MeshStandardMaterial({
      color: 0x16324a, roughness: 0.3, metalness: 0.55,
    }), { rotation: [-0.32, 0, 0] });
  });
  addCylinder(stationGroup, 0.05, 0.05, 2.5, [st.x + 4.4, st.height + 1.2, st.z - 3.2], materials.metal, { segments: 8 });
  const roofLed = new THREE.MeshStandardMaterial({ color: 0x3a2a08, emissive: 0xf59e0b, emissiveIntensity: 1.4 });
  addMesh(stationGroup, new THREE.SphereGeometry(0.09, 10, 8), roofLed, {
    position: [st.x + 4.4, st.height + 2.5, st.z - 3.2], castShadow: false,
  });

  const screenCanvas = document.createElement('canvas');
  screenCanvas.width = 1024;
  screenCanvas.height = 384;
  const screenContext = screenCanvas.getContext('2d');
  const screenTexture = new THREE.CanvasTexture(screenCanvas);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  screenTexture.anisotropy = 4;
  const screenMaterial = new THREE.MeshBasicMaterial({ map: screenTexture, toneMapped: false });
  addBox(stationGroup, [9.6, 3.7, 0.12], [st.x, 3.05, st.z + st.depth / 2 + 0.04], materials.darkMetal, { castShadow: false });
  addMesh(stationGroup, new THREE.PlaneGeometry(9.2, 3.4), screenMaterial, {
    position: [st.x, 3.05, st.z + st.depth / 2 + 0.11], castShadow: false, receiveShadow: false,
  });

  /* ---------------- trees for depth ---------------- */
  const treeSpots = [
    [-52, 2], [-52, -20], [-50, 29], [12, 29], [24, 29], [-6, 29],
    [48, 29], [47, -6], [12, -28], [-2, -28], [-40, -27], [44, -24],
  ];
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x5a4128, roughness: 1 });
  const leafMaterial = new THREE.MeshStandardMaterial({ color: 0x2b6b3a, roughness: 0.9 });
  treeSpots.forEach(([x, z]) => {
    const group = new THREE.Group();
    world.add(group);
    addCylinder(group, 0.16, 0.24, 2.1, [x, 1.05, z], trunkMaterial, { segments: 7 });
    addMesh(group, new THREE.ConeGeometry(1.5, 3.2, 8), leafMaterial, { position: [x, 3.2, z] });
    addMesh(group, new THREE.ConeGeometry(1.05, 2.4, 8), leafMaterial, { position: [x, 4.5, z] });
  });

  /* ---------------- dashboard labels ---------------- */
  const labels = new LabelLayer(labelsContainer, camera, canvas);
  SITE.zones.forEach((zone) => {
    labels.add({
      id: `soil-${zone.id}`,
      position: soilSensors[zone.id].position,
      className: 'soil',
      title: `Soil node ${zone.id}`,
      value: '— %',
      maxDistance: 235,
    });
  });
  labels.add({
    id: 'air',
    position: new THREE.Vector3(airX, 2.9, airZ),
    className: 'air',
    title: 'Air node · T / RH',
    value: '—',
    maxDistance: 220,
  });
  Object.entries(SITE.nodes).forEach(([key]) => {
    labels.add({
      id: key,
      position: nodeVisuals[key].position,
      className: 'node',
      title: `ESP32 · LoRa ${key.replace('node', 'node ')}`,
      value: 'listening',
      maxDistance: 70,
    });
  });
  labels.add({
    id: 'gateway',
    position: new THREE.Vector3(gwX, 14.4, gwZ),
    className: 'gw',
    title: 'LoRa gateway · EU868',
    value: '—',
    maxDistance: 250,
  });
  labels.add({
    id: 'pump',
    position: new THREE.Vector3(pumpX, 2.85, pumpZ),
    className: 'pump',
    title: 'Pump · idle',
    value: 'OFF',
    maxDistance: 240,
  });
  labels.add({
    id: 'tank',
    position: new THREE.Vector3(tankSpec.x, tankTopY + 1.1, tankSpec.z),
    className: 'tank',
    title: 'Water tank · visual level',
    value: '70 %',
    maxDistance: 240,
  });
  labels.add({
    id: 'station',
    position: new THREE.Vector3(st.x, st.height + 3.1, st.z),
    className: 'station',
    title: 'Monitoring station · HMI + controller',
    value: '—',
    maxDistance: 250,
  });
  labels.add({
    id: 'database',
    position: new THREE.Vector3(dbX, 2.7, dbZ),
    className: 'station',
    title: 'Time-series database',
    value: '—',
    maxDistance: 250,
  });

  /* ---------------- packet paths (one per field) ---------------- */
  const paths = {};
  const pathMaterial = new THREE.LineBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.055, depthWrite: false,
  });

  function buildPath(zone) {
    const node = SITE.nodes[zone.node];
    const points = [
      new THREE.Vector3(zone.soilSensor.x, 1.55, zone.soilSensor.z),
      new THREE.Vector3(node.x, 1.05, node.z),
      new THREE.Vector3(node.x + 0.28, 3.58, node.z),
      new THREE.Vector3((node.x + gwX) / 2, 10.8, (node.z + gwZ) / 2),
      new THREE.Vector3(gwX, 13.2, gwZ),
      new THREE.Vector3(srvX, 2.45, srvZ),
      new THREE.Vector3(dbX, 1.95, dbZ),
      new THREE.Vector3(st.x, 3.05, st.z + st.depth / 2 + 0.25),
    ];
    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.35);
    const sampleCount = 500;
    const uOf = (point) => {
      let bestU = 0;
      let bestDistance = Infinity;
      for (let i = 0; i <= sampleCount; i += 1) {
        const u = i / sampleCount;
        const distance = curve.getPointAt(u).distanceToSquared(point);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestU = u;
        }
      }
      return bestU;
    };
    const u = points.map(uOf);
    const polyline = curve.getPoints(120);
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(polyline),
      pathMaterial,
    );
    world.add(line);
    return {
      curve,
      line,
      u: {
        sensor: u[0],
        node: u[1],
        tx: u[2],
        air: u[3],
        gateway: u[4],
        server: u[5],
        db: u[6],
        screen: u[7],
      },
      points,
    };
  }

  SITE.zones.forEach((zone) => {
    paths[zone.id] = buildPath(zone);
  });

  /* ---------------- station screen (canvas texture) ---------------- */
  function drawScreen(info) {
    const ctx = screenContext;
    const W = 1024;
    const H = 384;
    const gradient = ctx.createLinearGradient(0, 0, 0, H);
    gradient.addColorStop(0, '#051320');
    gradient.addColorStop(1, '#0a2032');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(34, 211, 238, 0.07)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 32) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    ctx.fillStyle = '#8cf7c4';
    ctx.font = 'bold 24px "SF Mono", Menlo, monospace';
    ctx.fillText('SMART FARM · CONTROL ROOM', 28, 44);
    ctx.fillStyle = '#5f8ea8';
    ctx.font = '14px "SF Mono", Menlo, monospace';
    ctx.fillText(`frame #${info.sample ?? '—'} · ${info.time || '--:--:--'}`, 28, 68);

    ctx.fillStyle = info.measured ? 'rgba(52, 211, 153, 0.16)' : 'rgba(245, 158, 11, 0.16)';
    ctx.fillRect(W - 330, 24, 302, 34);
    ctx.strokeStyle = info.measured ? '#34d399' : '#f59e0b';
    ctx.strokeRect(W - 330, 24, 302, 34);
    ctx.fillStyle = info.measured ? '#9ff5c4' : '#ffd48a';
    ctx.font = 'bold 13px "SF Mono", Menlo, monospace';
    ctx.fillText(info.measured ? `MEASURED · ${info.source || 'LIVE'}` : 'SIMULATED · CSV REPLAY', W - 316, 46);

    const safe = (value) => (Number.isFinite(value) ? value : 0);
    const metrics = [
      { label: 'SOIL MOISTURE', value: `${safe(info.soil).toFixed(1)} %`, color: '#22d3ee', x: 28, fill: safe(info.soil) / 100 },
      { label: 'TEMPERATURE', value: `${safe(info.temperature).toFixed(1)} °C`, color: '#fb7185', x: 352, fill: (safe(info.temperature) + 20) / 80 },
      { label: 'AIR HUMIDITY', value: `${safe(info.humidity).toFixed(1)} %`, color: '#34d399', x: 676, fill: safe(info.humidity) / 100 },
    ];
    metrics.forEach((metric) => {
      ctx.fillStyle = '#5f8ea8';
      ctx.font = '13px "SF Mono", Menlo, monospace';
      ctx.fillText(metric.label, metric.x, 120);
      ctx.fillStyle = metric.color;
      ctx.font = 'bold 40px "SF Mono", Menlo, monospace';
      ctx.fillText(metric.value, metric.x, 170);
      ctx.fillStyle = 'rgba(95, 142, 168, 0.22)';
      ctx.fillRect(metric.x, 186, 300, 8);
      ctx.fillStyle = metric.color;
      ctx.fillRect(metric.x, 186, Math.max(0, Math.min(1, metric.fill)) * 300, 8);
    });

    ctx.fillStyle = '#5f8ea8';
    ctx.font = '13px "SF Mono", Menlo, monospace';
    ctx.fillText('PUMP', 28, 236);
    ctx.fillText('LORA LINK', 190, 236);
    ctx.fillText('PDR', 400, 236);
    ctx.fillText('FRAME', 540, 236);

    ctx.fillStyle = info.pump ? '#34d399' : '#94a3b8';
    ctx.font = 'bold 28px "SF Mono", Menlo, monospace';
    ctx.fillText(info.pump ? 'ON' : 'OFF', 28, 276);

    const signalColor = info.signalTone === 'bad' ? '#ff8f8f' : (info.signalTone === 'warn' ? '#ffd48a' : '#8cf7c4');
    ctx.fillStyle = signalColor;
    ctx.font = 'bold 20px "SF Mono", Menlo, monospace';
    ctx.fillText(info.signalLabel || '—', 190, 274);

    ctx.fillStyle = '#b9f5ff';
    ctx.font = 'bold 26px "SF Mono", Menlo, monospace';
    ctx.fillText(Number.isFinite(info.pdr) ? `${info.pdr.toFixed(1)} %` : '—', 400, 274);
    ctx.fillText(`#${info.sample ?? '—'}`, 540, 274);

    ctx.strokeStyle = 'rgba(34, 211, 238, 0.25)';
    ctx.strokeRect(676, 224, 320, 104);
    ctx.fillStyle = '#7fd4e8';
    ctx.font = '13px "SF Mono", Menlo, monospace';
    ctx.fillText('Sensor → ESP32 → LoRa TX', 692, 252);
    ctx.fillText('→ Gateway → Server → DB', 692, 276);
    ctx.fillText(`→ Dashboard (frame ${info.sample ?? '—'})`, 692, 300);

    ctx.fillStyle = '#3f6b84';
    ctx.font = '11px "SF Mono", Menlo, monospace';
    ctx.fillText('Values are simulated unless the badge says MEASURED — no hardware is used in this mode.', 28, 356);

    screenTexture.needsUpdate = true;
  }

  drawScreen({ sample: '—', time: '--:--:--', soil: 0, temperature: 0, humidity: 0, pump: false });

  /* ---------------- presentation: components, highlight & picking ---------------- */
  const componentGroups = {
    air: airGroup,
    gateway: gatewayGroup,
    server: serverGroup,
    database: dbGroup,
    pump: pumpGroup,
    tank: tankGroup,
    station: stationGroup,
  };
  SITE.zones.forEach((zone) => {
    componentGroups[`sensor${zone.id}`] = soilSensors[zone.id].group;
    componentGroups[`node${zone.id}`] = nodeVisuals[zone.node].group;
  });
  Object.entries(componentGroups).forEach(([id, group]) => {
    group.traverse((child) => {
      if (child.isMesh) child.userData.componentId = id;
    });
  });
  const pickables = Object.values(componentGroups);

  const componentPositions = {
    air: new THREE.Vector3(airX, 0.06, airZ),
    gateway: new THREE.Vector3(gwX, 0.06, gwZ),
    server: new THREE.Vector3(srvX, 0.06, srvZ),
    database: new THREE.Vector3(dbX, 0.06, dbZ),
    pump: new THREE.Vector3(pumpX, 0.06, pumpZ),
    tank: new THREE.Vector3(tankSpec.x, 0.06, tankSpec.z),
    station: new THREE.Vector3(st.x, 0.06, st.z),
  };
  SITE.zones.forEach((zone) => {
    componentPositions[`sensor${zone.id}`] = new THREE.Vector3(zone.soilSensor.x, 0.06, zone.soilSensor.z);
    const node = SITE.nodes[zone.node];
    componentPositions[`node${zone.id}`] = new THREE.Vector3(node.x, 0.06, node.z);
  });

  const highlightGroup = new THREE.Group();
  highlightGroup.visible = false;
  const highlightRingMaterial = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false,
  });
  const highlightRing = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.09, 8, 44), highlightRingMaterial);
  highlightRing.rotation.x = -Math.PI / 2;
  const highlightBeamMaterial = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.12, side: THREE.DoubleSide,
    depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  });
  const highlightBeam = new THREE.Mesh(
    new THREE.CylinderGeometry(1.1, 1.1, 11, 18, 1, true),
    highlightBeamMaterial,
  );
  highlightBeam.position.y = 5.5;
  const highlightMarkerMaterial = new THREE.MeshBasicMaterial({
    color: 0x8beeff, transparent: true, opacity: 0.95, toneMapped: false,
  });
  const highlightMarker = new THREE.Mesh(new THREE.SphereGeometry(0.26, 14, 10), highlightMarkerMaterial);
  highlightMarker.position.y = 1.3;
  highlightGroup.add(highlightRing, highlightBeam, highlightMarker);
  world.add(highlightGroup);

  const toneColor = (tone) => {
    if (tone === 'danger') return 0xff4d4d;
    if (tone === 'warm') return 0xf59e0b;
    if (tone === 'ok') return 0x34d399;
    return 0x22d3ee;
  };

  let connectionMesh = null;
  let connectionMaterial = null;

  function clearConnectionHighlight() {
    if (connectionMesh) {
      world.remove(connectionMesh);
      connectionMesh.geometry.dispose();
      connectionMaterial.dispose();
      connectionMesh = null;
      connectionMaterial = null;
    }
  }

  function buildConnection(points, tone) {
    clearConnectionHighlight();
    if (!points || points.length < 2) return;
    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.2);
    const geometry = new THREE.TubeGeometry(curve, Math.max(32, points.length * 8), 0.085, 8, false);
    connectionMaterial = new THREE.MeshBasicMaterial({
      color: toneColor(tone), transparent: true, opacity: 0.85,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    connectionMesh = new THREE.Mesh(geometry, connectionMaterial);
    connectionMesh.renderOrder = 6;
    world.add(connectionMesh);
  }

  function setComponentHighlight(id, tone = 'cyan') {
    let position = null;
    if (id === 'loss') {
      const path = paths[state.activeZone] || paths[SITE.zones[0].id];
      const u = path.u.tx + (path.u.gateway - path.u.tx) * 0.45;
      position = path.curve.getPointAt(u);
    } else if (id) {
      position = componentPositions[id];
      const match = /^(?:sensor|node)([A-D])$/.exec(id);
      if (match) setActiveZone(match[1]);
    }
    if (!position) {
      highlightGroup.visible = false;
      return;
    }
    const color = toneColor(tone);
    highlightRingMaterial.color.setHex(color);
    highlightBeamMaterial.color.setHex(color);
    highlightMarkerMaterial.color.setHex(color);
    highlightGroup.position.copy(position);
    highlightRing.position.y = id === 'loss' ? 0 : 0.04;
    highlightMarker.position.y = id === 'loss' ? 0.4 : 1.3;
    highlightBeam.position.y = 5.5;
    highlightGroup.visible = true;
  }

  function clearHighlights() {
    highlightGroup.visible = false;
    clearConnectionHighlight();
  }

  function setConnectionByU(zoneId, fromKey, toKey, tone = 'cyan') {
    const path = paths[zoneId] || paths[SITE.zones[0].id];
    if (!path) return;
    const a = Math.min(path.u[fromKey], path.u[toKey]);
    const b = Math.max(path.u[fromKey], path.u[toKey]);
    const points = [];
    const samples = 42;
    for (let i = 0; i <= samples; i += 1) {
      points.push(path.curve.getPointAt(a + ((b - a) * i) / samples));
    }
    buildConnection(points, tone);
  }

  function highlightLink(fromId, toId, tone = 'cyan') {
    const from = componentPositions[fromId];
    const to = componentPositions[toId];
    if (!from || !to) return;
    const start = from.clone().setY(1.0);
    const end = to.clone().setY(1.0);
    const mid = start.clone().add(end).multiplyScalar(0.5);
    mid.y = Math.max(start.y, end.y) + 3.2;
    buildConnection([start, mid, end], tone);
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function pickComponent(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickables, true);
    for (let i = 0; i < hits.length; i += 1) {
      let node = hits[i].object;
      while (node) {
        if (node.userData && node.userData.componentId) return node.userData.componentId;
        node = node.parent;
      }
    }
    return null;
  }

  const projectedPoint = new THREE.Vector3();

  function screenPositionOf(id, height = 1.1) {
    const base = componentPositions[id];
    if (!base) return null;
    projectedPoint.copy(base);
    projectedPoint.y += height;
    projectedPoint.project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (projectedPoint.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projectedPoint.y * 0.5 + 0.5) * rect.height,
    };
  }

  /* ---------------- live state + public API ---------------- */
  const state = {
    pumpOn: false,
    activeZone: SITE.zones[0].id,
    measured: false,
    txPulse: 0,
  };
  let cameraTween = null;
  const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  let lastScreenInfo = {
    sample: '—', time: '--:--:--', soil: NaN, temperature: NaN, humidity: NaN,
    pump: false, signalLabel: '—', signalTone: 'ok', pdr: null, measured: false, source: '',
  };

  function setActiveZone(zoneId) {
    if (!zoneVisuals[zoneId]) return;
    state.activeZone = zoneId;
    SITE.zones.forEach((zone) => {
      const ring = zoneVisuals[zone.id].ring;
      ring.material.opacity = zone.id === zoneId ? 0.45 : 0;
      ring.userData.phase = Math.random() * Math.PI * 2;
    });
  }

  function setPump(on) {
    state.pumpOn = Boolean(on);
    pumpLedMaterial.emissiveIntensity = state.pumpOn ? 1.8 : 0.05;
    labels.setValue('pump', state.pumpOn ? 'ON · irrigating' : 'OFF · idle');
    labels.setState('pump', { className: state.pumpOn ? 'pump on' : 'pump' });
    labels.setTitle('pump', state.pumpOn ? 'Pump · running' : 'Pump · idle');
  }

  function setTelemetry(info) {
    const { frame, pump, signal, pdr, measured, sourceLabel, zoneId } = info;
    const zone = SITE.zones.find((item) => item.id === zoneId) || SITE.zones[0];
    const nodeKey = zone.node;

    state.measured = Boolean(measured);
    state.txPulse = 1;
    setActiveZone(zone.id);

    const soilText = Number.isFinite(frame.soil) ? `${frame.soil.toFixed(1)} %` : 'invalid';
    const fresh = frame.received && frame.valid !== false;
    if (fresh) {
      labels.setValue(`soil-${zone.id}`, soilText);
      labels.flash(`soil-${zone.id}`);
      labels.setValue('air', `${frame.temperature.toFixed(1)} °C · ${frame.humidity.toFixed(0)} %`);
    } else {
      labels.setValue(`soil-${zone.id}`, 'no frame');
      labels.setValue('air', 'no frame');
    }
    labels.setState(`soil-${zone.id}`, { stale: !fresh });

    Object.keys(nodeVisuals).forEach((key) => {
      labels.setValue(key, key === nodeKey ? `TX · frame #${frame.sample}` : 'listening');
    });
    labels.setValue('gateway', signal.label);
    labels.setValue('station', `#${frame.sample} · PDR ${Number.isFinite(pdr) ? pdr.toFixed(0) : '—'} %`);

    setPump(pump);

    // The screen keeps the last measured values when a frame is lost (like a
    // real SCADA display) but the link status and frame counter update.
    const screenInfo = fresh
      ? {
        sample: frame.sample,
        time: new Date().toLocaleTimeString('en-GB', { hour12: false }),
        soil: frame.soil,
        temperature: frame.temperature,
        humidity: frame.humidity,
        pump,
        signalLabel: signal.label,
        signalTone: signal.tone,
        pdr,
        measured: state.measured,
        source: sourceLabel,
      }
      : {
        ...lastScreenInfo,
        sample: frame.sample,
        pump,
        signalLabel: signal.label,
        signalTone: signal.tone,
        pdr,
        measured: state.measured,
        source: sourceLabel,
      };
    lastScreenInfo = screenInfo;
    drawScreen(screenInfo);
  }

  /* ---------------- farm intelligence visuals (health, maturity, weather) ---------------- */
  const STATUS_COLOR = {
    healthy: 0x34d399, attention: 0xf59e0b, critical: 0xef4444, ready: 0xfacc15, unknown: 0x64748b,
  };
  const RIPE_COLOR = {
    tomato: 0xd7301f, maize: 0xe3b93c, lettuce: 0x9bd05a, beans: 0x7cc243, pepper: 0xd7301f,
    cucumber: 0x4fa35a, sunflower: 0x5c4320, pumpkin: 0xd97a1f,
  };
  // Crops with a true multi-stop ripeness gradient (not a single flat colour):
  // unripe -> mid-ripening -> fully ripe, matching the grape/tomato realism
  // showcase exactly. Other crops keep the simpler base-colour -> RIPE_COLOR lerp.
  const RIPE_STOPS = {
    grape: [
      { at: 0, color: new THREE.Color(0x90b44b) },
      { at: 0.5, color: new THREE.Color(0x8e4585) },
      { at: 1, color: new THREE.Color(0x3a102e) },
    ],
    tomato: [
      { at: 0, color: new THREE.Color(0x3e6b2f) },
      { at: 0.5, color: new THREE.Color(0xe08e2a) },
      { at: 1, color: new THREE.Color(0xc81d11) },
    ],
  };
  function stopLerp(stops, t) {
    const clamped = THREE.MathUtils.clamp(t, 0, 1);
    for (let i = 0; i < stops.length - 1; i += 1) {
      const a = stops[i]; const b = stops[i + 1];
      if (clamped >= a.at && clamped <= b.at) {
        const span = Math.max(1e-6, b.at - a.at);
        return a.color.clone().lerp(b.color, (clamped - a.at) / span);
      }
    }
    return stops[stops.length - 1].color.clone();
  }
  const fieldIntel = {};
  const dryBedColor = new THREE.Color(1.0, 0.93, 0.8);
  const wetBedColor = new THREE.Color(0.42, 0.5, 0.62);
  const ripeColorTmp = new THREE.Color();

  SITE.zones.forEach((zone) => {
    const overlay = new THREE.Mesh(
      new THREE.PlaneGeometry(zone.size.x, zone.size.z),
      new THREE.MeshBasicMaterial({ color: STATUS_COLOR.unknown, transparent: true, opacity: 0.0, depthWrite: false, toneMapped: false }),
    );
    overlay.rotation.x = -Math.PI / 2;
    overlay.position.set(zone.center.x, 0.64, zone.center.z);
    overlay.renderOrder = 3;
    world.add(overlay);

    const beaconMat = new THREE.MeshBasicMaterial({ color: STATUS_COLOR.unknown, toneMapped: false });
    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.62, 0), beaconMat);
    beacon.position.set(zone.center.x, 4.1, zone.center.z);
    world.add(beacon);

    const outlineGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-zone.size.x / 2 - 0.35, 0, -zone.size.z / 2 - 0.35),
      new THREE.Vector3(zone.size.x / 2 + 0.35, 0, -zone.size.z / 2 - 0.35),
      new THREE.Vector3(zone.size.x / 2 + 0.35, 0, zone.size.z / 2 + 0.35),
      new THREE.Vector3(-zone.size.x / 2 - 0.35, 0, zone.size.z / 2 + 0.35),
    ]);
    const outline = new THREE.LineLoop(outlineGeometry, new THREE.LineBasicMaterial({ color: 0x8beeff, toneMapped: false }));
    outline.position.set(zone.center.x, 0.75, zone.center.z);
    outline.visible = false;
    world.add(outline);

    const flood = new THREE.Mesh(
      new THREE.PlaneGeometry(zone.size.x - 0.4, zone.size.z - 0.4),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }),
    );
    flood.rotation.x = -Math.PI / 2;
    flood.position.set(zone.center.x, 0.7, zone.center.z);
    flood.renderOrder = 4;
    world.add(flood);

    labels.add({
      id: `field-${zone.id}`,
      position: new THREE.Vector3(zone.center.x, 5.2, zone.center.z),
      className: 'field unknown',
      title: `${zone.name} · ${zone.crop}`,
      value: 'waiting for data',
      maxDistance: 190,
    });
    fieldIntel[zone.id] = {
      overlay, beacon, beaconMat, outline, flood, status: 'unknown', readiness: 0, irrigating: false,
      floodTarget: 0, selected: false,
    };
  });

  // rain (particles) and heat haze, shown only while a weather risk is active
  const RAIN_COUNT = 700;
  const rainGeometry = new THREE.BufferGeometry();
  const rainPositions = new Float32Array(RAIN_COUNT * 3);
  for (let i = 0; i < RAIN_COUNT; i += 1) {
    rainPositions[i * 3] = (Math.random() - 0.5) * 100;
    rainPositions[i * 3 + 1] = Math.random() * 40;
    rainPositions[i * 3 + 2] = (Math.random() - 0.5) * 60;
  }
  rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  const rain = new THREE.Points(rainGeometry, new THREE.PointsMaterial({
    color: 0x9fd8ff, size: 0.28, transparent: true, opacity: 0.75, depthWrite: false, toneMapped: false,
  }));
  rain.visible = false;
  world.add(rain);
  const haze = new THREE.Mesh(
    new THREE.PlaneGeometry(112, 66),
    new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }),
  );
  haze.rotation.x = -Math.PI / 2;
  haze.position.y = 9;
  haze.renderOrder = 2;
  world.add(haze);
  const weatherVisual = { rain: false, heat: false, hazeOpacity: 0 };

  /**
   * Rescale one field's plant parts toward `growth` (0 = bare/unplanted land,
   * 0.22 = just-planted seedling, 1 = full size). Parts with a `minGrowth`
   * (fruit/ear/pods/head) stay hidden until the plant has grown past that
   * fraction, then scale in — so a field never shows fruit on a seedling.
   */
  function applyFieldGrowth(fieldId, growth) {
    const visual = zoneVisuals[fieldId];
    if (!visual || !visual.parts) return;
    // visual.growth starts at null (not 0 or 1) so the very first call always
    // runs even when the computed growth happens to equal the placeholder
    // value a field was built with — otherwise that first real write is
    // silently skipped and every instance is left at its raw identity matrix.
    if (visual.growth !== null && Math.abs(visual.growth - growth) < 0.01) return;
    visual.growth = growth;
    visual.parts.forEach((part) => {
      part.instances.forEach((inst, i) => {
        const posScale = inst.baseScale * growth;
        let sizeScale = posScale;
        if (part.minGrowth > 0) {
          const gate = growth <= part.minGrowth ? 0
            : THREE.MathUtils.clamp((growth - part.minGrowth) / (1 - part.minGrowth), 0.3, 1);
          sizeScale = posScale * gate;
        }
        growthDummy.position.set(
          inst.x + inst.dx * posScale,
          visual.bedTop + inst.dy * posScale,
          inst.z + inst.dz * posScale,
        );
        growthDummy.rotation.set(inst.rotX, inst.rotY, inst.rotZ);
        const extra = sizeScale * inst.extraScale;
        growthDummy.scale.set(
          inst.scaleXYZ[0] * extra, inst.scaleXYZ[1] * extra, inst.scaleXYZ[2] * extra,
        );
        growthDummy.updateMatrix();
        part.mesh.setMatrixAt(i, growthDummy.matrix);
      });
      part.mesh.instanceMatrix.needsUpdate = true;
    });
  }

  // Simple View asks for short field labels (crop name + status only) so
  // four labels sitting close together overlap far less than the full
  // technical readout Full View shows (status + soil % + irrigation icon).
  let compactLabels = false;
  function setCompactLabels(value) {
    compactLabels = Boolean(value);
  }

  /**
   * Apply one intelligence snapshot to the 3D farm.
   * @param {{fields:Array, weather:object, decision:object}} snapshot
   */
  function setFarmIntel(snapshot) {
    snapshot.fields.forEach((field) => {
      const visual = zoneVisuals[field.id];
      const extra = fieldIntel[field.id];
      if (!visual || !extra) return;
      const simpleStatus = fieldStatus(field);
      const status = STATUS_TONE[simpleStatus];
      extra.status = status;
      extra.readiness = field.harvest.status === 'ready' ? 1 : Math.min(1, (field.harvest.readiness || 0) / 100);
      extra.irrigating = Boolean(field.irrigating);

      extra.beaconMat.color.setHex(STATUS_COLOR[status] || STATUS_COLOR.unknown);
      extra.overlay.material.color.setHex(STATUS_COLOR[status] || STATUS_COLOR.unknown);
      extra.overlay.material.opacity = status === 'unknown' ? 0 : (status === 'healthy' ? 0.07 : 0.2);

      // soil moisture: dry sand -> wet dark bed (relative to the crop's own range)
      if (Number.isFinite(field.soil)) {
        const span = Math.max(1, field.config.wet - field.config.dry);
        const k = THREE.MathUtils.clamp((field.soil - (field.config.dry - span)) / (span * 3), 0, 1);
        visual.bedMaterial.color.copy(dryBedColor).lerp(wetBedColor, k);
        extra.floodTarget = field.soil > field.config.wet + 15 ? 0.35 : 0;
      }

      // maturity: green -> ripe colour, on every fruit/head part of this field's plants
      const ripeStops = RIPE_STOPS[field.config.crop];
      if (!ripeStops) ripeColorTmp.setHex(RIPE_COLOR[field.config.crop] || 0xd7301f);
      const ripeness = field.harvest.age === null ? 0 : (field.harvest.status === 'ready' ? 1 : Math.min(0.7, extra.readiness * 0.7));
      visual.parts.forEach((part) => {
        if (!part.tint) return;
        if (ripeStops) {
          part.material.color.copy(stopLerp(ripeStops, ripeness));
          if (part.glossy) part.material.roughness = THREE.MathUtils.lerp(0.45, 0.22, ripeness);
        } else {
          part.material.color.copy(part.baseColor).lerp(ripeColorTmp, ripeness);
        }
      });

      // plant size: bare/unplanted land shows no crop at all; once planted, a
      // small seedling grows to full size by the fruiting stage as the season
      // date advances.
      let growth = 0;
      if (field.config.plantingDate) {
        let stageProgress = field.stage && Number.isFinite(field.stage.progress) ? field.stage.progress : null;
        if (stageProgress === null && field.stage && Number.isFinite(field.stage.end)) stageProgress = field.stage.end;
        if (stageProgress === null) stageProgress = 1;
        growth = THREE.MathUtils.clamp(0.22 + stageProgress * 1.1, 0.22, 1);
      }
      applyFieldGrowth(field.id, growth);

      const weight = field.irrigating ? 1.4 : 0.18;
      dripMaterials[field.id].emissiveIntensity = weight;

      const text = STATUS_LABEL[simpleStatus];
      if (compactLabels) {
        labels.setTitle(`field-${field.id}`, field.profile.name);
        labels.setValue(`field-${field.id}`, text);
      } else {
        const soil = field.config.plantingDate && Number.isFinite(field.soil) ? ` · soil ${field.soil.toFixed(0)} %` : '';
        labels.setTitle(`field-${field.id}`, `${field.name} · ${field.profile.name}`);
        labels.setValue(`field-${field.id}`, `${text}${soil}${field.irrigating ? ' · 💧' : ''}`);
      }
      labels.setState(`field-${field.id}`, { className: `field ${status}${extra.selected ? ' selected' : ''}` });
    });

    const keys = new Set(snapshot.weather.risks.map((risk) => risk.key));
    weatherVisual.rain = keys.has('heavy-rain');
    weatherVisual.heat = keys.has('heat') || keys.has('heat-forecast');
  }

  function selectField(fieldId) {
    Object.entries(fieldIntel).forEach(([id, extra]) => {
      extra.selected = id === fieldId;
      extra.outline.visible = extra.selected;
      const item = labels.get(`field-${id}`);
      if (item) item.el.classList.toggle('selected', extra.selected);
    });
  }

  const fieldGroups = SITE.zones.map((zone) => zoneVisuals[zone.id].group);
  function pickField(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(fieldGroups, true);
    return hits.length && hits[0].object.userData.fieldId ? hits[0].object.userData.fieldId : null;
  }

  /**
   * Grape-only, per-frame foliage work: a gentle wind sway on the leaf
   * canopy, plus a simple distance-based level of detail that thins out the
   * leaf/cluster instance count for a vineyard far from the camera, so the
   * extra realism never costs the dashboard its frame rate.
   */
  const grapeLodDistance = new THREE.Vector3();
  let grapeLodTimer = 0;
  function updateGrapeFoliage(dt, elapsed) {
    grapeLodTimer += dt;
    const checkLod = grapeLodTimer > 0.4;
    if (checkLod) grapeLodTimer = 0;
    Object.keys(zoneVisuals).forEach((id) => {
      const visual = zoneVisuals[id];
      if (visual.crop !== 'grape' || !visual.growth) return;
      const leavesPart = visual.parts.find((part) => part.key === 'leaves');
      const clustersPart = visual.parts.find((part) => part.key === 'clusters');
      if (!leavesPart) return;

      if (checkLod) {
        grapeLodDistance.set(visual.center.x, 1, visual.center.z);
        const dist = camera.position.distanceTo(grapeLodDistance);
        const frac = dist > 110 ? 0.3 : dist > 65 ? 0.6 : 1;
        leavesPart.mesh.count = Math.max(8, Math.round(leavesPart.fullCount * frac));
        if (clustersPart) clustersPart.mesh.count = Math.max(8, Math.round(clustersPart.fullCount * frac));
      }

      const visibleCount = leavesPart.mesh.count;
      leavesPart.instances.forEach((inst, i) => {
        if (i >= visibleCount) return;
        const posScale = inst.baseScale * visual.growth;
        const sway = Math.sin(elapsed * 1.6 + i * 0.37) * 0.07;
        growthDummy.position.set(
          inst.x + inst.dx * posScale,
          visual.bedTop + inst.dy * posScale,
          inst.z + inst.dz * posScale,
        );
        growthDummy.rotation.set(inst.rotX, inst.rotY + sway, inst.rotZ + sway * 0.4);
        const scale = posScale * inst.extraScale;
        growthDummy.scale.set(inst.scaleXYZ[0] * scale, inst.scaleXYZ[1] * scale, inst.scaleXYZ[2] * scale);
        growthDummy.updateMatrix();
        leavesPart.mesh.setMatrixAt(i, growthDummy.matrix);
      });
      leavesPart.mesh.instanceMatrix.needsUpdate = true;
    });
  }

  function updateFarmIntel(dt, elapsed) {
    SITE.zones.forEach((zone, index) => {
      const extra = fieldIntel[zone.id];
      extra.beacon.rotation.y += dt * 1.6;
      const bob = Math.sin(elapsed * 2 + index) * 0.18;
      const ready = extra.status === 'ready';
      const alarm = extra.status === 'critical';
      extra.beacon.position.y = 4.1 + bob + (ready ? 0.5 : 0);
      const pulse = 1 + (ready || alarm ? 0.22 * Math.sin(elapsed * (alarm ? 7 : 4)) : 0);
      extra.beacon.scale.setScalar(pulse);
      extra.beacon.visible = extra.status !== 'unknown';
      if (ready) extra.overlay.material.opacity = 0.16 + 0.1 * Math.sin(elapsed * 3);
      extra.flood.material.opacity += (extra.floodTarget - extra.flood.material.opacity) * Math.min(1, dt * 3);
      if (extra.irrigating) dripMaterials[zone.id].emissiveIntensity = 1.0 + Math.sin(elapsed * 6 + index) * 0.4;
    });
    rain.visible = weatherVisual.rain;
    if (rain.visible) {
      const attr = rainGeometry.attributes.position;
      for (let i = 0; i < RAIN_COUNT; i += 1) {
        let y = attr.getY(i) - dt * 26;
        if (y < 0.6) y = 40;
        attr.setY(i, y);
      }
      attr.needsUpdate = true;
    }
    const hazeTarget = weatherVisual.heat ? 0.07 + 0.025 * Math.sin(elapsed * 2) : 0;
    weatherVisual.hazeOpacity += (hazeTarget - weatherVisual.hazeOpacity) * Math.min(1, dt * 2);
    haze.material.opacity = weatherVisual.hazeOpacity;
  }

  function setView(name) {
    const preset = SITE.camera[name];
    if (!preset) return;
    cameraTween = {
      t: 0,
      duration: 1.15,
      fromPosition: camera.position.clone(),
      toPosition: new THREE.Vector3(preset.position[0], preset.position[1], preset.position[2]),
      fromTarget: controls.target.clone(),
      toTarget: new THREE.Vector3(preset.target[0], preset.target[1], preset.target[2]),
    };
  }

  function resize() {
    const width = canvas.clientWidth || canvas.parentElement?.clientWidth || 1280;
    const height = canvas.clientHeight || canvas.parentElement?.clientHeight || 720;
    renderer.setSize(width, height, false);
    camera.aspect = Math.max(width, 1) / Math.max(height, 1);
    camera.updateProjectionMatrix();
  }

  function update(dt, elapsed) {
    if (cameraTween) {
      cameraTween.t += dt / cameraTween.duration;
      const k = easeInOut(Math.min(cameraTween.t, 1));
      camera.position.lerpVectors(cameraTween.fromPosition, cameraTween.toPosition, k);
      controls.target.lerpVectors(cameraTween.fromTarget, cameraTween.toTarget, k);
      if (cameraTween.t >= 1) cameraTween = null;
    }
    controls.update();

    state.txPulse = Math.max(0, state.txPulse - dt * 1.7);

    // irrigation visuals
    impeller.rotation.x += dt * (state.pumpOn ? 16 : 0);
    flowMap.offset.x -= dt * (state.pumpOn ? 0.55 : 0);
    const targetEmissive = state.pumpOn ? 0.85 : 0.18;
    pipeMaterial.emissiveIntensity += (targetEmissive - pipeMaterial.emissiveIntensity) * Math.min(1, dt * 4);
    waterSurface.rotation.z += dt * (state.pumpOn ? 0.5 : 0);
    if (state.pumpOn) {
      pumpLedMaterial.emissiveIntensity = 1.5 + Math.sin(elapsed * 9) * 0.6;
    }

    // sensor + node LEDs
    SITE.zones.forEach((zone, index) => {
      const sensor = soilSensors[zone.id];
      const base = zone.id === state.activeZone ? 1.6 : 0.55;
      sensor.ledMaterial.emissiveIntensity = base + Math.sin(elapsed * 3 + index) * 0.18;
      const ring = zoneVisuals[zone.id].ring;
      if (zone.id === state.activeZone) {
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.2);
        ring.material.opacity = 0.18 + pulse * 0.3;
        ring.scale.setScalar(1 + pulse * 0.03);
      }
    });

    Object.keys(nodeVisuals).forEach((key, index) => {
      const visual = nodeVisuals[key];
      const active = key === `node${state.activeZone}`;
      visual.ledMaterial.emissiveIntensity = (active ? 1.7 : 0.45) + Math.sin(elapsed * 4 + index) * 0.15;
      visual.tipMaterial.emissiveIntensity = active ? 1.8 + state.txPulse * 2.2 : 0.7;
    });

    // gateway beacon + station roof LED + air node LED
    beaconMaterial.emissiveIntensity = 0.9 + Math.abs(Math.sin(elapsed * 2.6)) * 1.3;
    roofLed.emissiveIntensity = 0.8 + Math.abs(Math.sin(elapsed * 1.7 + 1)) * 0.9;
    airLedMaterial.emissiveIntensity = 0.7 + Math.sin(elapsed * 2.2) * 0.3;

    // presentation highlight pulse
    if (highlightGroup.visible) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4);
      highlightRing.scale.setScalar(1 + pulse * 0.06);
      highlightRingMaterial.opacity = 0.45 + pulse * 0.4;
      highlightMarker.scale.setScalar(1 + pulse * 0.35);
      highlightBeamMaterial.opacity = 0.08 + pulse * 0.08;
    }

    updateFarmIntel(dt, elapsed);
    updateGrapeFoliage(dt, elapsed);
    if (vineyardRobot) vineyardRobot.update(dt, elapsed);
    labels.update();
  }

  function render() {
    renderer.render(scene, camera);
  }

  function stats() {
    const info = renderer.info.render;
    return {
      calls: info.calls,
      triangles: info.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      labels: labels.items.length,
      zones: SITE.zones.length,
      webgl: renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1',
    };
  }

  function dispose() {
    scene.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        const list = Array.isArray(object.material) ? object.material : [object.material];
        list.forEach((material) => {
          Object.values(material).forEach((value) => {
            if (value && value.isTexture) value.dispose();
          });
          material.dispose();
        });
      }
    });
    controls.dispose();
    renderer.dispose();
  }

  setActiveZone(state.activeZone);

  return {
    scene,
    camera,
    renderer,
    controls,
    labels,
    paths,
    state,
    materials,
    zoneVisuals,
    soilSensors,
    nodeVisuals,
    componentGroups,
    componentPositions,
    setTelemetry,
    setPump,
    setActiveZone,
    setComponentHighlight,
    clearHighlights,
    setConnectionByU,
    highlightLink,
    clearConnectionHighlight,
    pickComponent,
    pickField,
    selectField,
    setFarmIntel,
    setCompactLabels,
    fieldIntel,
    screenPositionOf,
    setView,
    vineyardRobot,
    update,
    render,
    resize,
    stats,
    dispose,
  };
}
