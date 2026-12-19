/**
 * One status per field, shared by every screen that describes a crop in
 * plain language: the Simple View cards, the 3D scene's field labels (and
 * their colour), the detail panel, the alert bar and the one-sentence farm
 * summary. Nothing else computes its own "is this field okay" text - they
 * all call fieldStatus() so they can never disagree with each other.
 *
 * It is a pure read of the same field snapshot growth-sim.js already
 * produces (config.plantingDate, health.status, health.stresses,
 * harvest.status, irrigating) - health.js and harvest.js are not changed.
 */

export const FIELD_STATUS = {
  NOT_PLANTED: 'not_planted',
  GROWING: 'growing',
  NEEDS_WATER: 'needs_water',
  PROBLEM: 'problem',
  READY: 'ready',
};

export const STATUS_LABEL = {
  not_planted: 'Not planted',
  growing: 'Growing well',
  needs_water: 'Needs water',
  problem: 'Has a problem',
  ready: 'Ready to harvest',
};

export const STATUS_ICON = {
  not_planted: '🌱', growing: '🌿', needs_water: '💧', problem: '⚠️', ready: '✅',
};

// Reuses the dashboard's existing healthy/attention/critical/ready/unknown
// colour + badge classes (STATUS_COLOR in world.js, .badge-* in styles.css),
// so no colours or CSS classes need to change, only which status picks one.
export const STATUS_TONE = {
  not_planted: 'unknown', growing: 'healthy', needs_water: 'attention', problem: 'critical', ready: 'ready',
};

const WATER_STRESS_KEYS = new Set(['drought', 'dry', 'waterlogging', 'wet']);

/**
 * @param {{config:object, health:object, harvest:object, irrigating?:boolean}} field
 * @returns {string} one of FIELD_STATUS
 */
export function fieldStatus(field) {
  if (!field.config.plantingDate) return FIELD_STATUS.NOT_PLANTED;
  if (field.harvest.status === 'ready') return FIELD_STATUS.READY;
  if (field.health.status === 'critical') return FIELD_STATUS.PROBLEM;
  // A field already being irrigated reads as "needs water" even if its
  // calendar-based health status has not crossed into "attention" yet -
  // otherwise the pump can be running while the dashboard still says
  // "healthy", which is the exact contradiction this function exists to
  // prevent.
  if (field.irrigating) return FIELD_STATUS.NEEDS_WATER;
  if (field.health.status === 'attention') {
    const stress = field.health.stresses && field.health.stresses[0];
    if (stress && WATER_STRESS_KEYS.has(stress.key)) return FIELD_STATUS.NEEDS_WATER;
    return FIELD_STATUS.PROBLEM;
  }
  return FIELD_STATUS.GROWING;
}
