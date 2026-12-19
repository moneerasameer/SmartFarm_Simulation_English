/**
 * Continuous crop-growth simulator (SIMULATED).
 *
 * Drives a smooth, per-frame growth clock for every field, independent of the
 * recorded-dataset replay cadence used by FarmIntelligence.step(). It reuses
 * the same crop knowledge base and maturity/health logic (crops.js,
 * harvest.js, health.js) by passing a fractional "simulated age in days" as
 * an override, so the rigorous calendar-based Farm AI tab is completely
 * unaffected: this module never writes to FarmIntelligence's own fields,
 * season date or stage overrides, it only reads the shared crop
 * configuration (crop, thresholds, growth duration) and the latest live
 * soil/air readings.
 *
 * One simulated "day" of growth takes a real number of seconds that depends
 * on the chosen speed (stop/1x/5x/20x) and on the field's own health: a
 * stressed or critical field grows (and wilts) slower than a healthy one.
 *
 * On reaching "ready for harvest" (auto mode) or on a manual harvest
 * trigger, the field's simulated age resets to 0 and a new cycle begins
 * immediately - for grape this reads as the vine returning to its buds; for
 * annual crops it reads as a fresh planting - purely a difference in the
 * crop's own stage names, not in the code path.
 */

import { cropProfile } from './crops.js';
import { predictHarvest } from './harvest.js';
import { assessCropHealth } from './health.js';

export const GROWTH_SPEEDS = { stop: 0, x1: 1, x5: 5, x20: 20 };
export const GROWTH_SPEED_KEYS = Object.keys(GROWTH_SPEEDS);

/** One simulated day per 6 real seconds at "x1" - fast enough to watch live. */
const DAYS_PER_SECOND_AT_X1 = 1 / 6;

function healthGrowthFactor(status) {
  if (status === 'critical') return 0.12;
  if (status === 'attention') return 0.55;
  return 1;
}

/**
 * Stands in for a real photo/operator maturity reading: ramps from 0 to 100
 * over the last quarter of the growth window, so predictHarvest's own
 * indicator-vs-threshold rule naturally declares "ready" near the end of the
 * simulated cycle instead of needing a second, parallel ready-check.
 */
function syntheticIndicator(ageDays, growthDays) {
  const progress = growthDays > 0 ? ageDays / growthDays : 0;
  const value = Math.max(0, Math.min(100, Math.round(((progress - 0.75) / 0.25) * 100)));
  return { value, source: 'simulated', origin: 'SIMULATED' };
}

const YIELD_BASE = {
  tomato: 18, maize: 22, grape: 14, pumpkin: 9, lettuce: 20, beans: 16, pepper: 15, cucumber: 17, sunflower: 11,
};

function estimateYield(config, health) {
  const base = YIELD_BASE[config.crop] || 12;
  const suitability = Number.isFinite(health.suitability) ? health.suitability : 80;
  return Math.round(base * (0.7 + 0.5 * (suitability / 100)));
}

export class GrowthSimulator {
  constructor(farmIntel, fieldIds) {
    this.farmIntel = farmIntel;
    this.speedKey = 'x1';
    this.autoHarvest = true;
    this.onHarvest = () => {};
    this.lastFields = [];
    this.state = {};
    fieldIds.forEach((id) => {
      this.state[id] = {
        simAge: 0,
        mode: 'auto', // 'auto' | 'manual'
        manualStageIndex: 0,
        manualControls: { irrigation: true, ventilation: true, lighting: true },
        undoSnapshot: null,
        lastStatus: 'healthy',
        cycles: 0,
        lastHarvest: null,
      };
    });
  }

  setSpeed(key) {
    if (key in GROWTH_SPEEDS) this.speedKey = key;
  }

  setMode(fieldId, mode) {
    const s = this.state[fieldId];
    if (!s) return;
    const next = mode === 'manual' ? 'manual' : 'auto';
    if (s.mode === 'manual' && next === 'auto') {
      // Resume the clock from wherever the manual stage slider left it, so
      // growth does not visually jump backwards once auto control resumes.
      const config = this.farmIntel.field(fieldId);
      const profile = cropProfile(config.crop);
      const stage = profile.stages[Math.min(s.manualStageIndex, profile.stages.length - 1)];
      s.simAge = stage.end * (Number(config.growthDays) || profile.growthDays[0]);
    }
    s.mode = next;
  }

  /** A snapshot of the manual knobs, taken right before each change, so a
   *  single click/drag can be undone without touching the growth clock. */
  snapshotManual(s) {
    s.undoSnapshot = { manualStageIndex: s.manualStageIndex, manualControls: { ...s.manualControls } };
  }

  setManualStage(fieldId, stageIndex) {
    const s = this.state[fieldId];
    if (!s) return;
    this.snapshotManual(s);
    s.manualStageIndex = Math.max(0, stageIndex | 0);
  }

  setManualControl(fieldId, key, value) {
    const s = this.state[fieldId];
    if (!s) return;
    this.snapshotManual(s);
    s.manualControls[key] = Boolean(value);
  }

  hasUndo(fieldId) {
    const s = this.state[fieldId];
    return Boolean(s && s.undoSnapshot);
  }

  /** Restore the manual knobs to how they were just before the last change. */
  undoLastChange(fieldId) {
    const s = this.state[fieldId];
    if (!s || !s.undoSnapshot) return;
    s.manualStageIndex = s.undoSnapshot.manualStageIndex;
    s.manualControls = s.undoSnapshot.manualControls;
    s.undoSnapshot = null;
  }

  /** Apply the auto/manual mode to every field at once ("whole farm" choice). */
  setModeAll(mode) {
    Object.keys(this.state).forEach((id) => this.setMode(id, mode));
  }

  /** Auto mode still grows the crop and runs irrigation on its own; this only
   *  decides whether a ready crop harvests itself or waits for the button. */
  setAutoHarvest(enabled) {
    this.autoHarvest = Boolean(enabled);
  }

  /** Harvest now, regardless of auto/manual mode - but never before the crop
   *  is actually ready. The button is hidden earlier than this too, but the
   *  rule is enforced here as well so it cannot be triggered any other way. */
  harvestNow(fieldId) {
    const field = this.lastFields.find((item) => item.id === fieldId);
    if (!field || !field.config.plantingDate) return null;
    if (field.harvest.status !== 'ready') return null;
    return this.finishHarvest(field.config, field.profile, field);
  }

  tick(dt) {
    const speed = GROWTH_SPEEDS[this.speedKey] ?? 1;
    const recorded = this.farmIntel.recorded;
    const decision = this.farmIntel.lastDecision;

    const fields = this.farmIntel.fields.map((config) => {
      const s = this.state[config.id];
      const profile = cropProfile(config.crop);
      const soilState = this.farmIntel.fieldState[config.id] || { soil: NaN, sample: null, origin: null };
      const planted = Boolean(config.plantingDate);

      let indicator = null;
      let stageOverrideLocal = '';
      let env = { soil: soilState.soil, temperature: recorded.temperature, humidity: recorded.humidity };
      if (planted) {
        if (s.mode === 'manual') {
          // Manual mode freezes the clock on whatever stage the slider picked,
          // and shows the consequence of the three switches directly (not the
          // live sensor trace), so toggling them off visibly causes stress.
          const stage = profile.stages[Math.min(s.manualStageIndex, profile.stages.length - 1)];
          stageOverrideLocal = stage.name;
          const switches = s.manualControls;
          env = {
            soil: switches.irrigation ? (config.dry + config.wet) / 2 : config.dry * 0.55,
            temperature: switches.ventilation
              ? (profile.temp.optimal[0] + profile.temp.optimal[1]) / 2
              : profile.temp.heatStress + 3,
            humidity: (profile.humidity.optimal[0] + profile.humidity.optimal[1]) / 2,
          };
        } else {
          const healthFactor = healthGrowthFactor(s.lastStatus);
          if (speed > 0) s.simAge += dt * DAYS_PER_SECOND_AT_X1 * speed * healthFactor;
          indicator = syntheticIndicator(s.simAge, Number(config.growthDays) || profile.growthDays[0]);
        }
      }

      const localConfig = { ...config, stageOverride: stageOverrideLocal, indicator };
      const ageOverride = planted ? s.simAge : undefined;
      const harvest = predictHarvest(localConfig, profile, this.farmIntel.seasonDate, ageOverride);
      const health = assessCropHealth(localConfig, profile, env, harvest);
      if (planted && s.mode === 'manual' && !s.manualControls.lighting && health.status === 'healthy') {
        health.status = 'attention';
        health.label = 'Needs Attention';
        health.stresses = [...health.stresses, {
          level: 'warning', key: 'light', text: 'No supplemental lighting: growth slows and leaves weaken (simulated).',
        }];
      }
      if (planted && s.mode !== 'manual') s.lastStatus = health.status;

      const irrigating = Boolean(decision && decision.valves && decision.valves[config.id]) && Boolean(decision) && decision.pump === 1;

      let result = {
        id: config.id,
        name: config.name,
        config,
        profile,
        soil: soilState.soil,
        soilSample: soilState.sample,
        soilOrigin: soilState.origin,
        harvest,
        health,
        stage: harvest.stage,
        heatLimit: profile.temp.heatStress - (harvest.stage.heatSensitive ? 2 : 0),
        irrigating,
        simState: s,
      };

      if (planted && s.mode !== 'manual' && this.autoHarvest && harvest.status === 'ready') {
        result = this.finishHarvest(config, profile, result);
      }
      return result;
    });

    this.lastFields = fields;
    return fields;
  }

  finishHarvest(config, profile, previousResult) {
    const s = this.state[config.id];
    const quantity = estimateYield(config, previousResult.health);
    s.cycles += 1;
    s.lastHarvest = { quantity, cycle: s.cycles };
    s.simAge = 0;
    s.mode = 'auto';
    this.onHarvest(config.id, s.lastHarvest);

    const growthDays = Number(config.growthDays) || profile.growthDays[0];
    const indicator = syntheticIndicator(0, growthDays);
    const localConfig = { ...config, stageOverride: '', indicator };
    const harvest = predictHarvest(localConfig, profile, this.farmIntel.seasonDate, 0);
    const health = assessCropHealth(localConfig, profile, {
      soil: previousResult.soil, temperature: this.farmIntel.recorded.temperature, humidity: this.farmIntel.recorded.humidity,
    }, harvest);

    return {
      ...previousResult, harvest, health, stage: harvest.stage, justHarvested: true,
    };
  }
}
