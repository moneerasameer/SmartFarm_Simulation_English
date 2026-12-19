/**
 * Simulated telemetry for the vineyard inspection robot.
 *
 * This is the only file that knows the robot's readings are simulated. It
 * reports the same shape a real field robot would send over its own ESP32
 * link — a battery percentage, a soil-moisture reading taken at the vine
 * the robot is currently parked at, and a per-vine health classification —
 * so swapping this module for a live serial/MQTT/HTTP source later means
 * replacing this file only, not the 3D robot or its UI panel.
 */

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

export const VINE_STATUS = {
  UNKNOWN: 'unknown', HEALTHY: 'healthy', THIRSTY: 'thirsty', DISEASE: 'disease',
};

/**
 * @param {number} vineCount total vines the robot will ever visit (rows * cols)
 */
export function createRobotTelemetrySource(vineCount) {
  const rnd = mulberry32(90210);
  // a hidden "ground truth" per vine, only revealed once the robot inspects it —
  // a real deployment would replace both of these generators with an actual
  // soil-moisture probe reading and a camera/leaf-sensor classification
  const groundTruth = Array.from({ length: vineCount }, () => {
    const roll = rnd();
    if (roll < 0.7) return VINE_STATUS.HEALTHY;
    if (roll < 0.9) return VINE_STATUS.THIRSTY;
    return VINE_STATUS.DISEASE;
  });
  const soilBase = Array.from({ length: vineCount }, () => 18 + rnd() * 24);

  let battery = 86;

  return {
    /** Advance the simulated battery; call once a frame. */
    tick(dt, { active, charging }) {
      if (charging) battery = Math.min(100, battery + dt * 7);
      else if (active) battery = Math.max(0, battery - dt * 0.3);
    },
    getBattery() {
      return Math.round(battery * 10) / 10;
    },
    /** A soil-moisture reading, as if a probe had just been pushed into the ground. */
    sampleSoil(vineIndex) {
      const base = soilBase[vineIndex % soilBase.length];
      return Math.round((base + (rnd() - 0.5) * 3) * 10) / 10;
    },
    /** The health classification the robot's camera + soil probe report for this vine. */
    classifyVine(vineIndex) {
      return groundTruth[vineIndex % groundTruth.length];
    },
  };
}
