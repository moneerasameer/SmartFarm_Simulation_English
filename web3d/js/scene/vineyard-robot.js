/**
 * A small autonomous inspection robot that patrols the grape vineyard rows,
 * stops at every vine to "scan" it, and reports a health classification.
 * Purely a 3D/behaviour module: all of its readings come from the
 * telemetry source it is given (see intel/robot-sim.js), so pointing it at
 * a real ESP32 feed later only means swapping that source, not this file.
 */

import * as THREE from 'three';
import { VINE_STATUS } from '../intel/robot-sim.js';

const AISLE_OFFSET = 0.5; // how far beside the vine row the robot's path runs
const INSPECT_DURATION = 2.4; // seconds parked at each vine
const DRIVE_SPEED = 1.35; // units per second
const BATTERY_RETURN_THRESHOLD = 20;
const BATTERY_DEPART_THRESHOLD = 97;

const LED_COLORS = {
  [VINE_STATUS.HEALTHY]: 0x34d399,
  [VINE_STATUS.THIRSTY]: 0xf5d020,
  [VINE_STATUS.DISEASE]: 0xef4444,
  [VINE_STATUS.UNKNOWN]: 0x64748b,
};

/** A faint dust-and-scratch overlay so the body reads as a machine that has
 * actually been working the rows, not a brand-new toy. */
function buildWearTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  let a = 918273;
  const rnd = () => { a = (a * 48271) % 2147483647; return a / 2147483647; };
  for (let i = 0; i < 260; i += 1) {
    const tone = 150 + Math.floor(rnd() * 90);
    ctx.fillStyle = `rgba(${tone},${tone},${tone},${0.08 + rnd() * 0.18})`;
    ctx.fillRect(rnd() * size, rnd() * size, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  ctx.strokeStyle = 'rgba(90,90,90,0.28)';
  for (let i = 0; i < 7; i += 1) {
    ctx.lineWidth = 0.6 + rnd() * 1.2;
    ctx.beginPath();
    ctx.moveTo(rnd() * size, rnd() * size);
    ctx.lineTo(rnd() * size, rnd() * size);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

function shortestAngleDelta(from, to) {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function alertText(vineNumber, status, soil) {
  if (status === VINE_STATUS.HEALTHY) return `Vine ${vineNumber}: healthy (moisture ${soil}%)`;
  if (status === VINE_STATUS.THIRSTY) return `Vine ${vineNumber}: thirsty - needs irrigation (moisture ${soil}%)`;
  return `Vine ${vineNumber}: suspected disease - field inspection needed (moisture ${soil}%)`;
}

/**
 * @param {object} opts
 * @param {THREE.Scene|THREE.Object3D} opts.scene parent to add the robot and dock to
 * @param {{x:number, z:number}[]} opts.plantBases the field's vine positions, row-major
 * @param {number} opts.rows @param {number} opts.cols grid shape of plantBases
 * @param {number} opts.bedTop the field bed's top surface height (y)
 * @param {THREE.Camera} opts.camera @param {object} opts.controls for the follow-camera mode
 * @param {{tick:Function, getBattery:Function, sampleSoil:Function, classifyVine:Function}} opts.telemetry
 */
export function createVineyardRobot({ scene, plantBases, rows, cols, bedTop, camera, controls, telemetry }) {
  const wearTexture = buildWearTexture();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f4, roughness: 0.55, metalness: 0.25, map: wearTexture });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x1f8a4c, roughness: 0.5, metalness: 0.2 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x23282c, roughness: 0.5, metalness: 0.5 });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.95, metalness: 0.05 });
  const panelMat = new THREE.MeshStandardMaterial({ color: 0x1a2740, roughness: 0.3, metalness: 0.6 });
  const lensMat = new THREE.MeshStandardMaterial({ color: 0x0c0f12, roughness: 0.15, metalness: 0.4 });
  const probeMat = new THREE.MeshStandardMaterial({ color: 0xb6c2cc, roughness: 0.4, metalness: 0.5 });
  const beamMat = new THREE.MeshBasicMaterial({ color: 0x8be9ff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });

  const robotGroup = new THREE.Group();
  scene.add(robotGroup);

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.2, 0.3), bodyMat);
  body.position.y = 0.22;
  body.castShadow = true; body.receiveShadow = true;
  robotGroup.add(body);

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.05, 0.06), accentMat);
  stripe.position.set(0, 0.22, 0.12);
  robotGroup.add(stripe);

  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.015, 0.24), panelMat);
  panel.position.set(0, 0.345, 0);
  panel.rotation.x = -0.08;
  panel.castShadow = true;
  robotGroup.add(panel);

  const wheelGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.07, 14);
  const wheels = [-0.16, 0.16].flatMap((dx) => [-0.13, 0.13].map((dz) => {
    const wheel = new THREE.Mesh(wheelGeo, wheelMat);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(dx, 0.095, dz);
    wheel.castShadow = true;
    robotGroup.add(wheel);
    return wheel;
  }));

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.22, 7), darkMat);
  mast.position.set(0, 0.44, 0.14);
  robotGroup.add(mast);
  const cameraHead = new THREE.Group();
  cameraHead.position.set(0, 0.55, 0.14);
  robotGroup.add(cameraHead);
  const cameraBody = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.06), darkMat);
  cameraHead.add(cameraBody);
  const cameraLens = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.03, 10), lensMat);
  cameraLens.rotation.z = Math.PI / 2;
  cameraLens.position.set(0, 0, 0.045);
  cameraHead.add(cameraLens);

  const armPivot = new THREE.Group();
  armPivot.position.set(0.17, 0.26, 0.02);
  armPivot.rotation.x = -0.25; // raised rest position
  robotGroup.add(armPivot);
  const armSegment = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.18, 0.02), darkMat);
  armSegment.position.set(0, -0.09, 0);
  armPivot.add(armSegment);
  const probeTip = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.04, 8), probeMat);
  probeTip.position.set(0, -0.18, 0);
  probeTip.rotation.x = Math.PI;
  armPivot.add(probeTip);

  const ledLeft = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), new THREE.MeshStandardMaterial({
    color: LED_COLORS.unknown, emissive: LED_COLORS.unknown, emissiveIntensity: 1,
  }));
  ledLeft.position.set(-0.1, 0.26, 0.155);
  robotGroup.add(ledLeft);
  const ledRight = ledLeft.clone();
  ledRight.material = ledLeft.material.clone();
  ledRight.position.set(0.1, 0.26, 0.155);
  robotGroup.add(ledRight);

  const beam = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.3, 16, 1, true), beamMat);
  beam.position.set(0, 0.39, 0.14);
  beam.rotation.x = Math.PI;
  robotGroup.add(beam);

  // charging dock, tucked into a corner of the bed just before the first row
  const xs = plantBases.map((p) => p.x);
  const zs = plantBases.map((p) => p.z);
  const dock = { x: Math.min(...xs) - 1.0, z: Math.min(...zs) - AISLE_OFFSET };
  const dockGroup = new THREE.Group();
  dockGroup.position.set(dock.x, bedTop, dock.z);
  scene.add(dockGroup);
  const dockPad = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.06, 16), darkMat);
  dockPad.position.y = 0.03;
  dockPad.receiveShadow = true;
  dockGroup.add(dockPad);
  const dockPost = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 8), darkMat);
  dockPost.position.set(0, 0.3, -0.2);
  dockGroup.add(dockPost);
  const dockHead = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.06), accentMat);
  dockHead.position.set(0, 0.52, -0.2);
  dockGroup.add(dockHead);
  const dockLedMat = new THREE.MeshStandardMaterial({ color: 0x34d399, emissive: 0x34d399, emissiveIntensity: 0.4 });
  const dockLed = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), dockLedMat);
  dockLed.position.set(0, 0.52, -0.165);
  dockGroup.add(dockLed);

  // visiting order: a classic boustrophedon (snake) pass through every row,
  // reversing column direction each row so "turning at the row's end" is
  // just a lateral shift to the next aisle, not a wide U-turn
  const order = [];
  for (let row = 0; row < rows; row += 1) {
    const ascending = row % 2 === 0;
    for (let c = 0; c < cols; c += 1) {
      const col = ascending ? c : cols - 1 - c;
      order.push(row * cols + col);
    }
  }
  const stops = order.map((vineIndex) => {
    const p = plantBases[vineIndex];
    return { x: p.x, z: p.z - AISLE_OFFSET, vineIndex };
  });

  let active = true;
  let followCamera = false;
  let state = 'driving'; // driving | inspecting | returning | charging
  let stopIndex = 0;
  let travelT = 0;
  let inspectTimer = 0;
  let lastAlert = null;
  let lastSoil = null;
  const vineStatuses = new Array(rows * cols).fill(VINE_STATUS.UNKNOWN);

  const fromPos = new THREE.Vector3(dock.x, bedTop, dock.z);
  const toPos = new THREE.Vector3(stops[0].x, bedTop, stops[0].z);
  robotGroup.position.copy(fromPos);

  const followDesired = new THREE.Vector3();
  const followTarget = new THREE.Vector3();

  function updateCameraFollow() {
    if (!followCamera || !camera || !controls) return;
    const behindX = -Math.sin(robotGroup.rotation.y) * 1.7;
    const behindZ = -Math.cos(robotGroup.rotation.y) * 1.7;
    followDesired.set(robotGroup.position.x + behindX, bedTop + 1.1, robotGroup.position.z + behindZ);
    camera.position.lerp(followDesired, 0.06);
    followTarget.set(robotGroup.position.x, bedTop + 0.3, robotGroup.position.z);
    controls.target.lerp(followTarget, 0.1);
  }

  function beginReturn() {
    state = 'returning';
    travelT = 0;
    fromPos.copy(robotGroup.position);
    toPos.set(dock.x, bedTop, dock.z);
  }

  function update(dt, elapsed) {
    telemetry.tick(dt, { active, charging: state === 'charging' });
    const idlePulse = 0.75 + Math.sin(elapsed * 2.2) * 0.25;
    ledLeft.material.emissiveIntensity = idlePulse;
    ledRight.material.emissiveIntensity = idlePulse;

    if (state === 'charging') {
      dockLedMat.emissiveIntensity = 0.5 + Math.sin(elapsed * 3) * 0.3;
      if (active && telemetry.getBattery() >= BATTERY_DEPART_THRESHOLD) {
        state = 'driving';
        travelT = 0;
        fromPos.copy(robotGroup.position);
        toPos.set(stops[stopIndex].x, bedTop, stops[stopIndex].z);
      }
      updateCameraFollow();
      return;
    }

    if (!active) {
      updateCameraFollow();
      return;
    }

    if (telemetry.getBattery() < BATTERY_RETURN_THRESHOLD && state !== 'returning') beginReturn();

    if (state === 'driving' || state === 'returning') {
      const legLength = fromPos.distanceTo(toPos) || 1;
      travelT = Math.min(1, travelT + (dt * DRIVE_SPEED) / legLength);
      robotGroup.position.lerpVectors(fromPos, toPos, travelT);
      robotGroup.position.y = bedTop + Math.sin(elapsed * 9) * 0.004;
      const dx = toPos.x - fromPos.x;
      const dz = toPos.z - fromPos.z;
      if (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4) {
        const targetYaw = Math.atan2(dx, dz);
        robotGroup.rotation.y += shortestAngleDelta(robotGroup.rotation.y, targetYaw) * Math.min(1, dt * 6);
      }
      const wheelSpin = dt * 14;
      wheels.forEach((wheel) => { wheel.rotation.x += wheelSpin; });
      beamMat.opacity = Math.max(0, beamMat.opacity - dt * 2);
      cameraHead.rotation.x += (0 - cameraHead.rotation.x) * Math.min(1, dt * 4);
      armPivot.rotation.x += (-0.25 - armPivot.rotation.x) * Math.min(1, dt * 4);

      if (travelT >= 1) {
        if (state === 'returning') {
          state = 'charging';
        } else {
          state = 'inspecting';
          inspectTimer = 0;
        }
      }
    } else if (state === 'inspecting') {
      inspectTimer += dt;
      const t = Math.min(1, inspectTimer / INSPECT_DURATION);
      cameraHead.rotation.x = -0.1 - Math.sin(t * Math.PI) * 0.5;
      armPivot.rotation.x = -0.25 + Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) * 0.95;
      beamMat.opacity = Math.sin(Math.min(1, t * 1.3) * Math.PI) * 0.4;

      if (inspectTimer >= INSPECT_DURATION) {
        const stop = stops[stopIndex];
        const status = telemetry.classifyVine(stop.vineIndex);
        const soil = telemetry.sampleSoil(stop.vineIndex);
        vineStatuses[stop.vineIndex] = status;
        lastSoil = soil;
        lastAlert = alertText(stop.vineIndex + 1, status, soil);
        [ledLeft, ledRight].forEach((led) => {
          led.material.color.setHex(LED_COLORS[status]);
          led.material.emissive.setHex(LED_COLORS[status]);
        });

        stopIndex = (stopIndex + 1) % stops.length;
        state = 'driving';
        travelT = 0;
        fromPos.copy(robotGroup.position);
        toPos.set(stops[stopIndex].x, bedTop, stops[stopIndex].z);
      }
    }

    updateCameraFollow();
  }

  return {
    update,
    start() { active = true; },
    stop() { active = false; },
    returnToCharge() { beginReturn(); },
    setFollowCamera(enabled) { followCamera = Boolean(enabled); },
    getTelemetry() {
      return {
        battery: telemetry.getBattery(),
        state,
        active,
        currentVineNumber: state === 'inspecting' ? stops[stopIndex].vineIndex + 1 : null,
        lastSoilReading: lastSoil,
        lastAlert,
        vineStatuses: vineStatuses.slice(),
        rows,
        cols,
      };
    },
  };
}
