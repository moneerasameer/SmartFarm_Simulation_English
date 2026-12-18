/**
 * Crop Health Monitoring module.
 *
 * Evaluates one field from: its growth stage, the crop-specific requirements of
 * that stage, the field's latest soil-moisture reading and the farm air
 * temperature / humidity. Output status:
 *   healthy · attention ("Needs Attention") · critical · ready ("Ready for Harvest")
 *   · unknown (no fresh data for the field yet)
 */

export const HEALTH_LABEL = {
  healthy: 'Healthy',
  attention: 'Needs Attention',
  critical: 'Critical',
  ready: 'Ready for Harvest',
  unknown: 'Waiting for data',
};

function rangeScore(value, low, high, slope) {
  if (!Number.isFinite(value)) return null;
  if (value >= low && value <= high) return 100;
  const distance = value < low ? low - value : value - high;
  return Math.max(0, Math.round(100 - distance * slope));
}

/**
 * @param {object} field   field configuration (crop, dry, wet ...)
 * @param {object} profile crop profile
 * @param {object} env     {soil, temperature, humidity, fresh}
 * @param {object} harvest output of predictHarvest()
 */
export function assessCropHealth(field, profile, env, harvest) {
  const stage = harvest.stage;
  const dry = Number(field.dry);
  const wet = Number(field.wet);
  const heatLimit = profile.temp.heatStress - (stage.heatSensitive ? 2 : 0);
  const stresses = [];

  const requirements = {
    stage: stage.name,
    stageBasis: stage.basis,
    soil: `${dry}–${wet} %`,
    temperature: `${profile.temp.optimal[0]}–${profile.temp.optimal[1]} °C (stress > ${heatLimit} °C${stage.heatSensitive ? ', flowering-sensitive' : ''})`,
    humidity: `${profile.humidity.optimal[0]}–${profile.humidity.optimal[1]} %`,
    waterDemand: stage.kc >= 1.05 ? 'high' : (stage.kc >= 0.8 ? 'moderate' : 'low'),
  };

  if (!env || !Number.isFinite(env.soil)) {
    return {
      status: harvest.status === 'ready' ? 'ready' : 'unknown',
      label: harvest.status === 'ready' ? HEALTH_LABEL.ready : HEALTH_LABEL.unknown,
      suitability: null, stresses, requirements, stage,
    };
  }

  const { soil, temperature, humidity } = env;
  if (soil < dry * 0.7) {
    stresses.push({ level: 'critical', key: 'drought', text: `Severe water stress: soil ${soil.toFixed(1)} % is far below ${dry} %.` });
  } else if (soil < dry) {
    stresses.push({ level: 'warning', key: 'dry', text: `Soil ${soil.toFixed(1)} % is below the ${profile.name.toLowerCase()} threshold (${dry} %).` });
  }
  if (soil > wet + 15) {
    stresses.push({ level: 'critical', key: 'waterlogging', text: `Waterlogging risk: soil ${soil.toFixed(1)} % is far above ${wet} %; roots lack oxygen.` });
  } else if (soil > wet + 5) {
    stresses.push({ level: 'warning', key: 'wet', text: `Soil ${soil.toFixed(1)} % is wetter than needed (> ${wet} %).` });
  }
  if (Number.isFinite(temperature)) {
    if (temperature > heatLimit + 5) {
      stresses.push({ level: 'critical', key: 'heat', text: `Extreme heat: ${temperature.toFixed(1)} °C (stress limit ${heatLimit} °C).` });
    } else if (temperature > heatLimit) {
      stresses.push({ level: 'warning', key: 'heat', text: `Heat stress: ${temperature.toFixed(1)} °C > ${heatLimit} °C${stage.heatSensitive ? ' during a heat-sensitive stage' : ''}.` });
    }
    if (temperature < profile.temp.coldStress) {
      stresses.push({ level: temperature < 2 ? 'critical' : 'warning', key: 'cold', text: `Cold stress: ${temperature.toFixed(1)} °C < ${profile.temp.coldStress} °C.` });
    }
  }
  if (Number.isFinite(humidity)) {
    if (humidity > 85) {
      stresses.push({ level: 'warning', key: 'humid', text: `Air humidity ${humidity.toFixed(0)} % favours fungal disease.` });
    } else if (humidity < 30) {
      stresses.push({ level: 'warning', key: 'dry-air', text: `Very dry air (${humidity.toFixed(0)} %) increases water loss.` });
    }
  }

  const scores = [
    rangeScore(soil, dry, wet, 6),
    rangeScore(temperature, profile.temp.optimal[0], profile.temp.optimal[1], 8),
    rangeScore(humidity, profile.humidity.optimal[0], profile.humidity.optimal[1], 3),
  ].filter((value) => value !== null);
  const suitability = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;

  let status = 'healthy';
  if (stresses.some((item) => item.level === 'critical')) status = 'critical';
  else if (stresses.length) status = 'attention';
  // Harvest readiness is shown as the field status when it is confirmed,
  // but a critical stress is never hidden behind it.
  if (harvest.status === 'ready' && status !== 'critical') status = 'ready';

  return { status, label: HEALTH_LABEL[status], suitability, stresses, requirements, stage };
}
