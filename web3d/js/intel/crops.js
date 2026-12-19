/**
 * Crop knowledge base for the intelligence layer.
 *
 * The values are broad agronomic reference ranges (textbook / extension-service
 * orders of magnitude). They are NOT calibrated for a specific variety, soil or
 * region; every screen that uses them says so. All thresholds are editable per
 * field in the dashboard ("All thresholds must be configurable per crop").
 *
 * Soil moisture thresholds are expressed in the same unit as the project
 * dataset (% volumetric water content), so they can drive the same pump.
 */

/** Data-origin tags used everywhere in the intelligence layer. */
export const ORIGIN = {
  simulated: 'SIMULATED',          // recorded project dataset (CSV replay)
  measured: 'MEASURED',            // live Web Serial / MQTT frames
  synthetic: 'SYNTHETIC',          // illustrative defaults (planting dates, demo indicators)
  user: 'USER INPUT',              // values typed by the operator
  forecast: 'FORECAST (API)',      // weather API forecast
  simForecast: 'SIMULATED FORECAST', // scenario selector
  image: 'IMAGE ANALYSIS',         // colour heuristic on an uploaded photo
  reference: 'REFERENCE RANGE',    // crop knowledge base
};

/**
 * stage.end   = fraction of the growth duration at which the stage ends
 * stage.kc    = relative water demand (FAO-56 style crop coefficient shape)
 * indicator   = the crop-specific maturity criterion used for harvest decisions
 */
export const CROPS = {
  tomato: {
    name: 'Tomato',
    soil: { dry: 30, wet: 40 },
    temp: { optimal: [18, 27], heatStress: 32, coldStress: 10 },
    humidity: { optimal: [50, 75] },
    growthDays: [65, 90],
    stages: [
      { name: 'Establishment', end: 0.15, kc: 0.6 },
      { name: 'Vegetative growth', end: 0.4, kc: 0.8 },
      { name: 'Flowering', end: 0.6, kc: 1.15, heatSensitive: true },
      { name: 'Fruit development', end: 0.9, kc: 1.15 },
      { name: 'Ripening / maturity', end: 1.0, kc: 0.8, final: true },
    ],
    indicator: {
      label: 'Share of fruit at red-ripe colour',
      unit: '%',
      threshold: 60,
      help: 'Harvest when most fruit reaches the "light red" to "red" colour stage.',
      image: 'red',
    },
  },
  maize: {
    name: 'Sweet maize',
    soil: { dry: 25, wet: 38 },
    temp: { optimal: [18, 30], heatStress: 35, coldStress: 8 },
    humidity: { optimal: [40, 80] },
    growthDays: [75, 100],
    stages: [
      { name: 'Emergence', end: 0.12, kc: 0.4 },
      { name: 'Vegetative growth', end: 0.55, kc: 0.8 },
      { name: 'Tasselling / silking', end: 0.7, kc: 1.2, heatSensitive: true },
      { name: 'Kernel fill', end: 0.92, kc: 1.15 },
      { name: 'Milk stage / harvest window', end: 1.0, kc: 0.7, final: true },
    ],
    indicator: {
      label: 'Ears with brown, dry silks and milky kernels',
      unit: '%',
      threshold: 70,
      help: 'Sweet maize is ready about 18–24 days after silking, when silks are brown and kernels release milky juice.',
      image: 'husk',
    },
  },
  lettuce: {
    name: 'Lettuce',
    soil: { dry: 35, wet: 45 },
    temp: { optimal: [12, 22], heatStress: 27, coldStress: 4 },
    humidity: { optimal: [50, 80] },
    growthDays: [45, 70],
    stages: [
      { name: 'Establishment', end: 0.2, kc: 0.7 },
      { name: 'Leaf development', end: 0.6, kc: 1.0 },
      { name: 'Head formation', end: 0.9, kc: 1.0, heatSensitive: true },
      { name: 'Harvest-ready head', end: 1.0, kc: 0.95, final: true },
    ],
    indicator: {
      label: 'Heads at full size and firm',
      unit: '%',
      threshold: 80,
      help: 'Harvest when heads are full-sized and firm, before bolting (flower stalk).',
      image: null,
    },
  },
  beans: {
    name: 'Green beans',
    soil: { dry: 28, wet: 40 },
    temp: { optimal: [18, 27], heatStress: 30, coldStress: 10 },
    humidity: { optimal: [50, 75] },
    growthDays: [50, 65],
    stages: [
      { name: 'Emergence', end: 0.15, kc: 0.5 },
      { name: 'Vegetative growth', end: 0.45, kc: 0.8 },
      { name: 'Flowering', end: 0.65, kc: 1.05, heatSensitive: true },
      { name: 'Pod fill', end: 0.9, kc: 1.05 },
      { name: 'Harvest window', end: 1.0, kc: 0.9, final: true },
    ],
    indicator: {
      label: 'Pods at full length, seeds not yet bulging',
      unit: '%',
      threshold: 70,
      help: 'Pick pods when they snap cleanly and seeds are still small.',
      image: null,
    },
  },
  pepper: {
    name: 'Pepper',
    soil: { dry: 30, wet: 42 },
    temp: { optimal: [20, 30], heatStress: 33, coldStress: 12 },
    humidity: { optimal: [50, 75] },
    growthDays: [70, 100],
    stages: [
      { name: 'Establishment', end: 0.15, kc: 0.6 },
      { name: 'Vegetative growth', end: 0.4, kc: 0.8 },
      { name: 'Flowering', end: 0.6, kc: 1.05, heatSensitive: true },
      { name: 'Fruit development', end: 0.9, kc: 1.05 },
      { name: 'Colour change / maturity', end: 1.0, kc: 0.9, final: true },
    ],
    indicator: {
      label: 'Share of fruit at full colour',
      unit: '%',
      threshold: 60,
      help: 'Coloured peppers are harvested when most fruit has turned fully red/yellow.',
      image: 'red',
    },
  },
  cucumber: {
    name: 'Cucumber',
    soil: { dry: 32, wet: 45 },
    temp: { optimal: [20, 30], heatStress: 35, coldStress: 12 },
    humidity: { optimal: [60, 85] },
    growthDays: [50, 70],
    stages: [
      { name: 'Establishment', end: 0.2, kc: 0.6 },
      { name: 'Vine growth', end: 0.5, kc: 0.85 },
      { name: 'Flowering', end: 0.7, kc: 1.0, heatSensitive: true },
      { name: 'Fruiting / harvest window', end: 1.0, kc: 0.9, final: true },
    ],
    indicator: {
      label: 'Fruits at market length, still dark green',
      unit: '%',
      threshold: 70,
      help: 'Harvest before fruits turn yellow.',
      image: null,
    },
  },
  sunflower: {
    name: 'Sunflower',
    soil: { dry: 28, wet: 42 },
    temp: { optimal: [18, 32], heatStress: 38, coldStress: 5 },
    humidity: { optimal: [30, 60] },
    growthDays: [80, 100],
    stages: [
      { name: 'Emergence', end: 0.1, kc: 0.4 },
      { name: 'Vegetative growth', end: 0.45, kc: 0.75 },
      { name: 'Flowering', end: 0.65, kc: 1.1, heatSensitive: true },
      { name: 'Seed fill', end: 0.9, kc: 0.85 },
      { name: 'Head dry-down / harvest-ready', end: 1.0, kc: 0.4, final: true },
    ],
    indicator: {
      label: 'Share of heads with brown back and dry bracts',
      unit: '%',
      threshold: 70,
      help: 'Harvest when the back of the flower head has turned brown/yellow and bracts are dry.',
      image: null,
    },
  },
  grape: {
    name: 'Grape',
    soil: { dry: 22, wet: 35 },
    temp: { optimal: [15, 32], heatStress: 38, coldStress: -2 },
    humidity: { optimal: [30, 65] },
    growthDays: [150, 185],
    stages: [
      { name: 'Bud break', end: 0.12, kc: 0.3 },
      { name: 'Flowering', end: 0.3, kc: 0.5, heatSensitive: true },
      { name: 'Fruit set / berry growth', end: 0.55, kc: 0.7 },
      { name: 'Véraison (colour change)', end: 0.8, kc: 0.55 },
      { name: 'Harvest-ready', end: 1.0, kc: 0.45, final: true },
    ],
    indicator: {
      label: 'Share of clusters at full colour (véraison complete)',
      unit: '%',
      threshold: 70,
      help: 'Harvest when most clusters have fully changed colour and sugar (Brix) suits the variety.',
      image: null,
    },
  },
  pumpkin: {
    name: 'Pumpkin',
    soil: { dry: 30, wet: 45 },
    temp: { optimal: [18, 32], heatStress: 36, coldStress: 7 },
    humidity: { optimal: [45, 75] },
    growthDays: [90, 120],
    stages: [
      { name: 'Emergence', end: 0.12, kc: 0.4 },
      { name: 'Vine growth', end: 0.4, kc: 0.8 },
      { name: 'Flowering', end: 0.6, kc: 1.0, heatSensitive: true },
      { name: 'Fruit sizing', end: 0.9, kc: 1.0 },
      { name: 'Rind hardening / harvest-ready', end: 1.0, kc: 0.65, final: true },
    ],
    indicator: {
      label: 'Share of fruit fully orange with a hardened rind',
      unit: '%',
      threshold: 65,
      help: 'Harvest when the rind has hardened and resists a thumbnail, and colour is fully orange.',
      image: null,
    },
  },
};

export const CROP_KEYS = Object.keys(CROPS);

export function cropProfile(key) {
  return CROPS[key] || CROPS.tomato;
}

const DAY_MS = 86400000;

export function toDate(value) {
  if (value instanceof Date) return new Date(value.getTime());
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isoDate(date) {
  const d = toDate(date);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function daysBetween(from, to) {
  const a = toDate(from);
  const b = toDate(to);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

export function addDays(date, days) {
  const d = toDate(date);
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * Growth stage from the crop age (calendar) or from an observed stage that
 * the user selected. Returns the stage object plus how it was obtained.
 */
export function growthStage(profile, ageDays, growthDays, override = '') {
  if (override) {
    const stage = profile.stages.find((item) => item.name === override);
    if (stage) return { ...stage, basis: 'observed', progress: null };
  }
  if (!Number.isFinite(ageDays) || !Number.isFinite(growthDays) || growthDays <= 0) {
    return { ...profile.stages[0], basis: 'unknown', progress: null };
  }
  const progress = Math.max(0, ageDays / growthDays);
  const stage = profile.stages.find((item) => progress <= item.end) || profile.stages[profile.stages.length - 1];
  return { ...stage, basis: 'calendar', progress };
}

/**
 * Default field set-up for the four zones of the 3D farm. Planting dates are
 * SYNTHETIC (relative to the season date) so the four fields sit at
 * different growth stages for the demonstration.
 */
export function defaultFields(zones, seasonDate) {
  const offsets = { A: 72, B: 38, C: 110, D: 70 };
  // Field A starts as bare, unplanted land: the dashboard shows it as a
  // soil-suitability check ("is this soil ready for this crop?") instead of a
  // growth stage, and the 3D twin shows no crop there until it is planted.
  const fallowFieldId = 'A';
  return zones.map((zone) => {
    const crop = CROPS[zone.crop] ? zone.crop : 'tomato';
    const profile = CROPS[crop];
    const fallow = zone.id === fallowFieldId;
    return {
      id: zone.id,
      name: zone.name,
      crop,
      plantingDate: fallow ? null : isoDate(addDays(seasonDate, -(offsets[zone.id] ?? 45))),
      plantingOrigin: ORIGIN.synthetic,
      growthDays: profile.growthDays[0],
      dry: profile.soil.dry,
      wet: profile.soil.wet,
      stageOverride: '',
      indicator: null, // {value, source: 'manual'|'image', origin, note}
    };
  });
}
