/**
 * Farm Intelligence orchestrator.
 *
 * Keeps the per-field state (crop configuration + latest soil reading of each
 * of the four soil sensors), the weather inputs and the decision engine, and
 * produces one snapshot per telemetry frame:
 *
 *   frame ─► field soil state ─► harvest prediction ─► crop health
 *                     │                                   │
 *                     └──► weather intelligence ──► decision engine ──► notifications
 *
 * Pure logic: no DOM, no Three.js. The dashboard (main.js) renders the
 * snapshot in the "Farm AI" tab, the notification panel and the 3D twin.
 */

import { ORIGIN, cropProfile, defaultFields, growthStage, daysBetween, isoDate, toDate } from './crops.js';
import { predictHarvest } from './harvest.js';
import { assessCropHealth } from './health.js';
import { evaluateWeather, heavyRainExpected, scenarioForecast } from './weather.js';
import { DecisionEngine } from './engine.js';

export class NotificationCenter {
  constructor({ onChange = () => {}, onNew = () => {}, maxItems = 60 } = {}) {
    this.onChange = onChange;
    this.onNew = onNew;
    this.maxItems = maxItems;
    this.reset();
  }

  reset() {
    this.active = new Map();
    this.log = [];
    this.seq = 0;
    this.onChange(this);
  }

  raise({ key, severity, title, detail = '', sample = null, origin = '' }) {
    const existing = this.active.get(key);
    if (existing) {
      existing.detail = detail;
      existing.sample = sample;
      existing.count += 1;
      return existing;
    }
    this.seq += 1;
    const item = { id: this.seq, key, severity, title, detail, sample, origin, time: new Date(), count: 1, resolved: false };
    this.active.set(key, item);
    this.log.unshift(item);
    if (this.log.length > this.maxItems) this.log.pop();
    this.onNew(item);
    this.onChange(this);
    return item;
  }

  resolve(key) {
    const item = this.active.get(key);
    if (!item) return;
    item.resolved = true;
    this.active.delete(key);
    this.onChange(this);
  }

  get counts() {
    const counts = { critical: 0, warning: 0, harvest: 0, ok: 0, info: 0, total: 0 };
    this.active.forEach((item) => {
      counts[item.severity] = (counts[item.severity] || 0) + 1;
      counts.total += 1;
    });
    return counts;
  }
}

export class FarmIntelligence {
  constructor({ zones, seasonDate = new Date(), mode = 'supervised', notifications = null }) {
    this.zones = zones;
    this.seasonDate = isoDate(seasonDate);
    this.fields = defaultFields(zones, this.seasonDate);
    this.engine = new DecisionEngine(zones.map((zone) => zone.id), mode);
    this.notifications = notifications || new NotificationCenter();
    this.apiForecast = null;
    this.scenario = 'none';
    this.location = { latitude: '', longitude: '' };
    this.reset();
  }

  reset() {
    this.fieldState = Object.fromEntries(this.zones.map((zone) => [zone.id, { soil: NaN, sample: null }]));
    this.recorded = { temperature: NaN, humidity: NaN, rain: null, origin: ORIGIN.simulated };
    this.engine.reset();
    this.lastDecision = null;
    this.lastSnapshot = null;
    this.notifications.reset();
  }

  field(id) {
    return this.fields.find((item) => item.id === id) || null;
  }

  /** Update one field's configuration (crop, thresholds, dates, indicator...). */
  configureField(id, changes) {
    const field = this.field(id);
    if (!field) return null;
    if (changes.crop && changes.crop !== field.crop) {
      const profile = cropProfile(changes.crop);
      field.crop = changes.crop;
      field.dry = profile.soil.dry;
      field.wet = profile.soil.wet;
      field.growthDays = profile.growthDays[0];
      field.stageOverride = '';
      field.indicator = null;
    }
    ['dry', 'wet', 'growthDays'].forEach((key) => {
      if (changes[key] !== undefined && Number.isFinite(Number(changes[key]))) field[key] = Number(changes[key]);
    });
    if (field.wet <= field.dry) field.wet = field.dry + 1;
    if (changes.plantingDate !== undefined && toDate(changes.plantingDate)) {
      field.plantingDate = isoDate(changes.plantingDate);
      field.plantingOrigin = changes.origin || ORIGIN.user;
    }
    if (changes.stageOverride !== undefined) field.stageOverride = changes.stageOverride;
    if (changes.indicator !== undefined) field.indicator = changes.indicator;
    return field;
  }

  setSeasonDate(value) {
    if (toDate(value)) this.seasonDate = isoDate(value);
  }

  setScenario(key) {
    this.scenario = key || 'none';
  }

  setApiForecast(forecast) {
    this.apiForecast = forecast;
  }

  /** Scenario forecast (SIMULATED) has priority so tests are reproducible. */
  get forecast() {
    return scenarioForecast(this.scenario) || this.apiForecast;
  }

  /**
   * Process one telemetry frame.
   * @param {object} args {frame, zoneId, baseline, measured, notify}
   */
  step({ frame, zoneId, baseline, measured = false, notify = true }) {
    const trustworthy = Boolean(frame && frame.received !== false && frame.valid !== false
      && Number.isFinite(frame.soil));
    const origin = measured ? ORIGIN.measured : ORIGIN.simulated;
    if (trustworthy) {
      this.fieldState[zoneId] = { soil: frame.soil, sample: frame.sample, origin };
      this.recorded = {
        temperature: frame.temperature,
        humidity: frame.humidity,
        rain: Number.isFinite(frame.rain) ? frame.rain : null,
        origin,
      };
    }

    const fields = this.evaluateFields();
    const weather = evaluateWeather(this.recorded, fields.map((item) => ({
      id: item.id, cropName: item.profile.name, soil: item.soil, dry: item.config.dry,
      wet: item.config.wet, heatLimit: item.heatLimit,
    })), this.forecast);

    const engineFields = Object.fromEntries(fields.map((item) => [item.id, {
      crop: item.config.crop,
      cropName: item.profile.name.toLowerCase(),
      dry: item.config.dry,
      wet: item.config.wet,
      heatLimit: item.heatLimit,
      soil: item.soil,
      harvestReady: item.harvest.status === 'ready',
    }]));
    const decision = this.engine.evaluate({
      frame, zoneId, baseline, fields: engineFields,
      rain: heavyRainExpected(this.recorded, this.forecast),
    });
    fields.forEach((item) => { item.irrigating = Boolean(decision.valves[item.id]) && decision.pump === 1; });

    this.lastDecision = decision;
    const snapshot = {
      seasonDate: this.seasonDate,
      mode: this.engine.mode,
      fields,
      weather,
      decision,
      sample: frame ? frame.sample : null,
      origin,
    };
    this.lastSnapshot = snapshot;
    if (notify) this.notify(snapshot);
    return snapshot;
  }

  /** Harvest + health for every field from its own latest soil reading. */
  evaluateFields() {
    return this.fields.map((config) => {
      const profile = cropProfile(config.crop);
      const state = this.fieldState[config.id] || { soil: NaN };
      const harvest = predictHarvest(config, profile, this.seasonDate);
      const health = assessCropHealth(config, profile, {
        soil: state.soil,
        temperature: this.recorded.temperature,
        humidity: this.recorded.humidity,
      }, harvest);
      const stage = harvest.stage || growthStage(profile, daysBetween(config.plantingDate, this.seasonDate), config.growthDays);
      return {
        id: config.id,
        name: config.name,
        config,
        profile,
        soil: state.soil,
        soilSample: state.sample,
        soilOrigin: state.origin || null,
        harvest,
        health,
        stage,
        heatLimit: profile.temp.heatStress - (stage.heatSensitive ? 2 : 0),
        irrigating: false,
      };
    });
  }

  notify(snapshot) {
    const n = this.notifications;
    const sample = snapshot.sample;
    const withData = snapshot.fields.filter((item) => Number.isFinite(item.soil));

    snapshot.fields.forEach((item) => {
      const crop = item.profile.name;
      if (item.harvest.status === 'ready') {
        n.raise({
          key: `harvest-${item.id}`, severity: 'harvest',
          title: `${crop} crop is ready for harvesting (${item.name})`,
          detail: `${item.harvest.basis.join(' · ')} · confidence ${item.harvest.confidence}`,
          sample, origin: item.config.indicator ? item.config.indicator.origin : ORIGIN.user,
        });
      } else {
        n.resolve(`harvest-${item.id}`);
      }
      if (Number.isFinite(item.soil) && item.soil < item.config.dry * 0.7) {
        n.raise({
          key: `soil-critical-${item.id}`, severity: 'critical',
          title: `Soil moisture is critically low in ${item.name} (${crop.toLowerCase()})`,
          detail: `${item.soil.toFixed(1)} % vs ${item.config.dry} % threshold.`, sample, origin: item.soilOrigin,
        });
      } else {
        n.resolve(`soil-critical-${item.id}`);
      }
    });

    const risks = new Map(snapshot.weather.risks.map((risk) => [risk.key, risk]));
    const riskNotices = {
      'heavy-rain': (risk) => ({ severity: 'warning', title: risk.title === 'Heavy rainfall recorded' ? 'Heavy rainfall recorded' : 'Heavy rainfall is expected' }),
      heat: () => ({ severity: 'warning', title: 'High-temperature risk detected' }),
      'heat-forecast': () => ({ severity: 'warning', title: 'High temperatures are expected' }),
      waterlogging: (risk) => ({ severity: risk.level, title: 'Potential waterlogging' }),
      dryness: (risk) => ({ severity: risk.level === 'critical' ? 'critical' : 'warning', title: 'Excessive dryness detected' }),
      moisture: () => ({ severity: 'warning', title: 'Excessive soil moisture' }),
      humid: () => ({ severity: 'warning', title: 'High humidity - disease risk' }),
      wind: () => ({ severity: 'warning', title: 'Strong wind expected' }),
    };
    Object.entries(riskNotices).forEach(([key, build]) => {
      const risk = risks.get(key);
      if (risk) n.raise({ key: `weather-${key}`, ...build(risk), detail: risk.detail, sample, origin: risk.source });
      else n.resolve(`weather-${key}`);
    });

    const decision = snapshot.decision;
    if (decision.code === 'rain-suspend' || decision.code === 'waterlogging') {
      n.raise({
        key: 'irrigation-suspended', severity: 'warning',
        title: 'Irrigation suspended due to wet soil',
        detail: decision.reason[0], sample, origin: 'DECISION ENGINE',
      });
    } else if (decision.pump === 1 || !snapshot.weather.rain.yes) {
      // irrigation resumed, or the rain is no longer expected
      n.resolve('irrigation-suspended');
    }

    const healthy = withData.length >= 2
      && withData.every((item) => item.health.status === 'healthy' || item.health.status === 'ready')
      && snapshot.weather.risks.length === 0;
    if (healthy) {
      n.raise({
        key: 'optimal', severity: 'ok', title: 'Crop growth conditions are optimal',
        detail: `${withData.length} field(s) with data are inside their crop ranges; no weather risk.`, sample, origin: snapshot.origin,
      });
    } else {
      n.resolve('optimal');
    }
  }
}
