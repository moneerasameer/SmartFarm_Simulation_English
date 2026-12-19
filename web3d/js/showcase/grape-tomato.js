/**
 * Standalone showcase scene: a realistic grape vine (on a wire trellis) and
 * a staked tomato plant, with a manual per-crop ripeness slider that drives
 * a true colour interpolation (not a single flat colour) across the fruit.
 *
 * Self-contained: no dependency on the main dashboard's data/intel layer.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------------- */
/*  Procedural textures (canvas-drawn, no external image files)           */
/* ---------------------------------------------------------------------- */

function makeBarkTexture(seed) {
  const rnd = mulberry32(seed);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3c2a1e';
  ctx.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 90; i += 1) {
    const x = rnd() * c.width;
    const w = 1 + rnd() * 2.5;
    const grad = ctx.createLinearGradient(x, 0, x + w, 0);
    const dark = rnd() > 0.5;
    grad.addColorStop(0, dark ? 'rgba(10,6,4,0.35)' : 'rgba(120,90,60,0.28)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, 0, w, c.height);
  }
  for (let i = 0; i < 40; i += 1) {
    ctx.strokeStyle = `rgba(20,12,8,${0.15 + rnd() * 0.2})`;
    ctx.lineWidth = 0.6 + rnd();
    ctx.beginPath();
    const x0 = rnd() * c.width;
    let y = rnd() * c.height;
    ctx.moveTo(x0, y);
    for (let s = 0; s < 4; s += 1) {
      y += c.height / 4;
      ctx.lineTo(x0 + (rnd() - 0.5) * 6, Math.min(c.height, y));
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  return tex;
}

function makeSkinTexture(seed, baseLight) {
  const rnd = mulberry32(seed);
  const c = document.createElement('canvas');
  c.width = 96; c.height = 96;
  const ctx = c.getContext('2d');
  ctx.fillStyle = `rgba(255,255,255,${baseLight})`;
  ctx.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 100; i += 1) {
    const x = rnd() * c.width; const y = rnd() * c.height;
    const r = 2 + rnd() * 6;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255,255,255,${0.1 + rnd() * 0.18})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** A 5-lobed palmate grape-leaf silhouette, alpha-cut from a square canvas. */
function makeGrapeLeafTexture() {
  const size = 160;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2; const cy = size / 2 + 8;
  const R0 = 34; const R1 = 26;
  ctx.beginPath();
  for (let i = 0; i <= 128; i += 1) {
    const a = (i / 128) * Math.PI * 2 - Math.PI / 2;
    const r = R0 + R1 * Math.cos(5 * a) * (0.55 + 0.45 * Math.cos(a * 0.5));
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r * 0.92;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  const grad = ctx.createLinearGradient(cx, cy - R0 - R1, cx, cy + R0 + R1);
  grad.addColorStop(0, '#6fa23f');
  grad.addColorStop(1, '#3e6b28');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = 'rgba(40,60,20,0.5)';
  ctx.lineWidth = 1.4;
  for (let lobe = 0; lobe < 5; lobe += 1) {
    const a = (lobe / 5) * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * (R0 + R1) * 0.9, cy + Math.sin(a) * (R0 + R1) * 0.82);
    ctx.stroke();
  }
  ctx.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/** A jagged, serrated, elongated tomato-leaflet silhouette. */
function makeTomatoLeafTexture() {
  const w = 120; const h = 170;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2;
  const teeth = 14;
  ctx.beginPath();
  for (let i = 0; i <= 200; i += 1) {
    const t = i / 200;
    const y = t * h;
    const taper = Math.sin(Math.PI * t);
    const jag = 1 + 0.22 * Math.sin(t * teeth * Math.PI * 2);
    const half = (w * 0.34) * taper * jag;
    const x = cx + half;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  for (let i = 200; i >= 0; i -= 1) {
    const t = i / 200;
    const y = t * h;
    const taper = Math.sin(Math.PI * t);
    const jag = 1 + 0.22 * Math.sin(t * teeth * Math.PI * 2 + Math.PI);
    const half = (w * 0.34) * taper * jag;
    const x = cx - half;
    ctx.lineTo(x, y);
  }
  ctx.closePath();
  const grad = ctx.createLinearGradient(cx, 0, cx, h);
  grad.addColorStop(0, '#5a8a3f');
  grad.addColorStop(1, '#3a6b2a');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = 'rgba(230,240,210,0.5)';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(cx, 4); ctx.lineTo(cx, h - 4); ctx.stroke();
  for (let i = 1; i < 7; i += 1) {
    const y = (i / 7) * h;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx + 16, y - 10); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, y); ctx.lineTo(cx - 16, y - 10); ctx.stroke();
  }
  ctx.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/* ---------------------------------------------------------------------- */
/*  Ripeness colour interpolation                                         */
/* ---------------------------------------------------------------------- */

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

const GRAPE_STOPS = [
  { at: 0, color: new THREE.Color('#90B44B') },
  { at: 0.5, color: new THREE.Color('#8E4585') },
  { at: 1, color: new THREE.Color('#3A102E') },
];
const TOMATO_STOPS = [
  { at: 0, color: new THREE.Color('#3E6B2F') },
  { at: 0.5, color: new THREE.Color('#E08E2A') },
  { at: 1, color: new THREE.Color('#C81D11') },
];

function statusFor(pct) {
  if (pct >= 80) return { en: 'READY FOR HARVEST', ar: 'جاهز للحصاد الآن' };
  if (pct >= 40) return { en: 'Near harvest', ar: 'قريب من الحصاد' };
  return { en: 'Not ready', ar: 'غير جاهز بعد' };
}

/* ---------------------------------------------------------------------- */
/*  Scene build                                                           */
/* ---------------------------------------------------------------------- */

export function createShowcase({ canvas, labelGrape, labelTomato }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9fc6e8);
  scene.fog = new THREE.Fog(0x9fc6e8, 16, 40);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
  camera.position.set(5.6, 3.1, 7.4);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 1.1, 0);
  controls.enableDamping = true;
  controls.minDistance = 2.5;
  controls.maxDistance = 16;
  controls.maxPolarAngle = Math.PI * 0.49;

  const hemi = new THREE.HemisphereLight(0xbfe0ff, 0x4a3a2a, 0.65);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff2d9, 1.25);
  sun.position.set(6, 9, 4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -8; sun.shadow.camera.right = 8;
  sun.shadow.camera.top = 8; sun.shadow.camera.bottom = -8;
  sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 24;
  sun.shadow.bias = -0.0006;
  sun.shadow.radius = 3;
  scene.add(sun);
  scene.add(sun.target);

  // ---- ground + raised beds --------------------------------------------
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.MeshStandardMaterial({ color: 0x5b7a3f, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const bedMat = new THREE.MeshStandardMaterial({ color: 0x6b4a32, roughness: 0.95 });
  function addBed(x) {
    const bed = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.3, 5.5), bedMat);
    bed.position.set(x, 0.15, 0);
    bed.receiveShadow = true;
    bed.castShadow = true;
    scene.add(bed);
  }
  addBed(-2.6);
  addBed(2.6);

  const barkTex = makeBarkTexture(7);
  const grapeSkinTex = makeSkinTexture(11, 0.85);
  const tomatoSkinTex = makeSkinTexture(23, 0.9);
  const grapeLeafTex = makeGrapeLeafTexture();
  const tomatoLeafTex = makeTomatoLeafTexture();

  const barkMat = new THREE.MeshStandardMaterial({ color: 0x5a4330, map: barkTex, roughness: 0.95 });
  const wireMat = new THREE.MeshStandardMaterial({ color: 0x9a9a9a, metalness: 0.75, roughness: 0.35 });
  const caneMat = new THREE.MeshStandardMaterial({ color: 0x6b5a33, map: barkTex, roughness: 0.85 });
  const stemMat = new THREE.MeshStandardMaterial({ color: 0x4a7c35, roughness: 0.8 });
  const stakeMat = new THREE.MeshStandardMaterial({ color: 0x8a6b43, roughness: 0.9 });

  function leafMaterial(map) {
    return new THREE.MeshStandardMaterial({
      map, color: 0xffffff, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75,
    });
  }

  /* ---------------- grape vine ---------------- */
  const grapeGroup = new THREE.Group();
  grapeGroup.position.set(-2.6, 0.3, 0);
  scene.add(grapeGroup);

  // trellis posts + wires
  const postPositions = [-1.9, 0, 1.9];
  postPositions.forEach((z) => {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 1.85, 8), barkMat);
    post.position.set(0, 0.92, z);
    post.castShadow = true;
    grapeGroup.add(post);
  });
  [0.95, 1.55].forEach((y) => {
    const wire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.008, 0.008, postPositions[2] - postPositions[0] + 0.3, 6),
      wireMat,
    );
    wire.rotation.z = Math.PI / 2;
    wire.position.set(0, y, 0);
    grapeGroup.add(wire);
  });

  // zigzag trunk climbing to the first wire
  const trunkRnd = mulberry32(5);
  let trunkY = 0;
  const trunkSegH = 0.32;
  let prevTop = new THREE.Vector3(0, 0, 0);
  while (trunkY < 0.95) {
    const h = Math.min(trunkSegH, 0.95 - trunkY);
    const lean = (trunkRnd() - 0.5) * 0.35;
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, h, 7), barkMat);
    seg.position.set(prevTop.x + Math.sin(lean) * h * 0.4, trunkY + h / 2, prevTop.z);
    seg.rotation.z = lean;
    seg.castShadow = true;
    grapeGroup.add(seg);
    trunkY += h;
    prevTop = new THREE.Vector3(seg.position.x + Math.sin(lean) * h * 0.4, trunkY, prevTop.z);
  }

  // canes along the top wire, carrying leaves and clusters
  const caneRnd = mulberry32(31);
  const canes = [];
  [0.98, 1.56].forEach((y, ci) => {
    for (let i = -1; i <= 1; i += 1) {
      const z0 = i * 1.3 + (caneRnd() - 0.5) * 0.3;
      const len = 1.3 + caneRnd() * 0.5;
      const cane = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.028, len, 6), caneMat);
      cane.rotation.z = Math.PI / 2;
      cane.rotation.y = (caneRnd() - 0.5) * 0.4;
      cane.position.set(0.05 + ci * 0.03, y + 0.04, z0);
      cane.castShadow = true;
      grapeGroup.add(cane);
      canes.push({ y, z0, len });
    }
  });

  // leaves: dense, varied, scattered along the canopy band
  const grapeLeafMeshes = [];
  const leafRnd1 = mulberry32(71);
  for (let i = 0; i < 130; i += 1) {
    const geo = new THREE.PlaneGeometry(0.42, 0.42);
    const mesh = new THREE.Mesh(geo, leafMaterial(grapeLeafTex));
    const cane = canes[Math.floor(leafRnd1() * canes.length)];
    const alongZ = cane.z0 + (leafRnd1() - 0.5) * cane.len * 0.9;
    mesh.position.set(
      0.1 + (leafRnd1() - 0.5) * 0.5,
      cane.y + (leafRnd1() - 0.3) * 0.35,
      alongZ,
    );
    mesh.rotation.set(
      (leafRnd1() - 0.5) * 1.1,
      leafRnd1() * Math.PI * 2,
      (leafRnd1() - 0.5) * 0.8,
    );
    const s = 0.75 + leafRnd1() * 0.65;
    mesh.scale.set(s, s, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    grapeGroup.add(mesh);
    grapeLeafMeshes.push(mesh);
  }

  // clusters: tapering cone bunches of berries hanging under the canopy
  const grapeBerries = [];
  const berryGeo = new THREE.IcosahedronGeometry(0.052, 1);
  const berryMat = new THREE.MeshPhysicalMaterial({
    color: GRAPE_STOPS[0].color.clone(), map: grapeSkinTex, roughness: 0.55, clearcoat: 0.3, clearcoatRoughness: 0.4,
  });
  const clusterRnd = mulberry32(93);
  const clusterSpots = [
    { x: 0.08, y: 0.78, z: -0.9 }, { x: -0.05, y: 0.7, z: -0.1 },
    { x: 0.1, y: 0.78, z: 0.6 }, { x: -0.06, y: 1.3, z: -0.4 },
  ];
  clusterSpots.forEach((spot) => {
    const rows = 5;
    for (let r = 0; r < rows; r += 1) {
      const rowRadius = 0.13 * (1 - r / rows) + 0.015;
      const count = Math.max(2, Math.round(6 * (1 - r / rows)) + 1);
      for (let k = 0; k < count; k += 1) {
        const a = (k / count) * Math.PI * 2 + clusterRnd() * 0.5;
        const berry = new THREE.Mesh(berryGeo, berryMat.clone());
        berry.position.set(
          spot.x + Math.cos(a) * rowRadius + (clusterRnd() - 0.5) * 0.015,
          spot.y - r * 0.085,
          spot.z + Math.sin(a) * rowRadius + (clusterRnd() - 0.5) * 0.015,
        );
        berry.castShadow = true;
        berry.receiveShadow = true;
        grapeGroup.add(berry);
        grapeBerries.push(berry);
      }
    }
  });

  /* ---------------- tomato plant ---------------- */
  const tomatoGroup = new THREE.Group();
  tomatoGroup.position.set(2.6, 0.3, 0);
  scene.add(tomatoGroup);

  const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 1.5, 7), stakeMat);
  stake.position.set(0.12, 0.75, 0);
  stake.castShadow = true;
  tomatoGroup.add(stake);

  const mainStem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.045, 1.05, 7), stemMat);
  mainStem.position.set(0, 0.525, 0);
  mainStem.castShadow = true;
  tomatoGroup.add(mainStem);

  const branchDefs = [
    { y: 0.55, len: 0.55, angle: 0.55, dir: 1 },
    { y: 0.82, len: 0.45, angle: 0.5, dir: -1 },
  ];
  const branches = [];
  branchDefs.forEach((b) => {
    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.028, b.len, 6), stemMat);
    branch.position.set(Math.sin(b.angle) * b.len * 0.5 * b.dir, b.y + Math.cos(b.angle) * b.len * 0.5, 0);
    branch.rotation.z = b.angle * b.dir;
    branch.castShadow = true;
    tomatoGroup.add(branch);
    branches.push({ base: new THREE.Vector3(0, b.y, 0), angle: b.angle, dir: b.dir, len: b.len });
  });

  // twist-ties attaching stem to stake
  [0.3, 0.75].forEach((y) => {
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.006, 6, 10), stemMat);
    tie.rotation.x = Math.PI / 2;
    tie.position.set(0.06, y, 0);
    tomatoGroup.add(tie);
  });

  const tomatoLeafMeshes = [];
  const leafRnd2 = mulberry32(47);
  const stemPoints = [
    ...[0.18, 0.4, 0.62, 0.85, 1.02].map((y) => ({ x: 0, y })),
    ...branches.map((b) => ({
      x: Math.sin(b.angle) * b.len * b.dir, y: b.base.y + Math.cos(b.angle) * b.len,
    })),
  ];
  for (let i = 0; i < 90; i += 1) {
    const p = stemPoints[Math.floor(leafRnd2() * stemPoints.length)];
    const geo = new THREE.PlaneGeometry(0.3, 0.42);
    const mesh = new THREE.Mesh(geo, leafMaterial(tomatoLeafTex));
    mesh.position.set(
      p.x + (leafRnd2() - 0.5) * 0.22,
      p.y + (leafRnd2() - 0.5) * 0.18,
      (leafRnd2() - 0.5) * 0.3,
    );
    mesh.rotation.set((leafRnd2() - 0.5) * 0.7, leafRnd2() * Math.PI * 2, (leafRnd2() - 0.5) * 0.6);
    const s = 0.8 + leafRnd2() * 0.6;
    mesh.scale.set(s, s, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    tomatoGroup.add(mesh);
    tomatoLeafMeshes.push(mesh);
  }

  const tomatoFruits = [];
  const fruitGeo = new THREE.SphereGeometry(0.07, 10, 8);
  const fruitMat = new THREE.MeshPhysicalMaterial({
    color: TOMATO_STOPS[0].color.clone(), map: tomatoSkinTex, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.3,
  });
  const trussSpots = [
    { x: 0.05, y: 0.38, z: 0.05 }, { x: -0.18, y: 0.6, z: -0.05 },
    { x: 0.22, y: 0.82, z: 0.08 }, { x: -0.1, y: 0.95, z: -0.1 },
  ];
  const fruitRnd = mulberry32(61);
  trussSpots.forEach((spot) => {
    const count = 3 + Math.floor(fruitRnd() * 3);
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2;
      const size = 0.75 + fruitRnd() * 0.6;
      const fruit = new THREE.Mesh(fruitGeo, fruitMat.clone());
      fruit.position.set(
        spot.x + Math.cos(a) * 0.08, spot.y - i * 0.03, spot.z + Math.sin(a) * 0.08,
      );
      fruit.scale.setScalar(size);
      fruit.castShadow = true;
      fruit.receiveShadow = true;
      tomatoGroup.add(fruit);
      tomatoFruits.push(fruit);
    }
  });

  /* ---------------- ripeness wiring ---------------- */
  function applyRipeness(fruits, stops, pct) {
    const t = pct / 100;
    const color = stopLerp(stops, t);
    const roughness = THREE.MathUtils.lerp(0.62, 0.22, t);
    fruits.forEach((f) => {
      f.material.color.copy(color);
      f.material.roughness = roughness;
      f.material.clearcoat = THREE.MathUtils.lerp(0.1, 0.5, t);
    });
  }
  applyRipeness(grapeBerries, GRAPE_STOPS, 0);
  applyRipeness(tomatoFruits, TOMATO_STOPS, 0);

  /* ---------------- floating labels ---------------- */
  const grapeAnchor = new THREE.Object3D();
  grapeAnchor.position.set(-2.6, 2.05, 0);
  scene.add(grapeAnchor);
  const tomatoAnchor = new THREE.Object3D();
  tomatoAnchor.position.set(2.6, 1.75, 0);
  scene.add(tomatoAnchor);

  function project(anchor) {
    const v = anchor.getWorldPosition(new THREE.Vector3()).project(camera);
    const x = (v.x * 0.5 + 0.5) * canvas.clientWidth;
    const y = (-v.y * 0.5 + 0.5) * canvas.clientHeight;
    return { x, y, visible: v.z < 1 };
  }

  function updateLabel(el, anchor) {
    if (!el) return;
    const p = project(anchor);
    el.style.display = p.visible ? 'block' : 'none';
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
  }

  /* ---------------- resize + render loop ---------------- */
  function resize() {
    const w = canvas.clientWidth || canvas.parentElement.clientWidth;
    const h = canvas.clientHeight || canvas.parentElement.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = Math.max(1e-3, w / h);
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  let grapePct = 0;
  let tomatoPct = 0;

  function setGrapeRipeness(pct) {
    grapePct = pct;
    applyRipeness(grapeBerries, GRAPE_STOPS, pct);
    if (labelGrape) {
      const st = statusFor(pct);
      labelGrape.textContent = `Grape — ${Math.round(pct)}% · ${st.en}`;
    }
  }
  function setTomatoRipeness(pct) {
    tomatoPct = pct;
    applyRipeness(tomatoFruits, TOMATO_STOPS, pct);
    if (labelTomato) {
      const st = statusFor(pct);
      labelTomato.textContent = `Tomato — ${Math.round(pct)}% · ${st.en}`;
    }
  }

  const clock = new THREE.Clock();
  function animate() {
    requestAnimationFrame(animate);
    const dt = clock.getDelta();
    sun.target.position.copy(scene.position);
    grapeLeafMeshes.forEach((m, i) => { m.rotation.y += Math.sin(clock.elapsedTime * 0.3 + i) * dt * 0.01; });
    tomatoLeafMeshes.forEach((m, i) => { m.rotation.y += Math.sin(clock.elapsedTime * 0.25 + i) * dt * 0.01; });
    controls.update();
    updateLabel(labelGrape, grapeAnchor);
    updateLabel(labelTomato, tomatoAnchor);
    renderer.render(scene, camera);
  }
  animate();

  return { setGrapeRipeness, setTomatoRipeness, resize };
}
