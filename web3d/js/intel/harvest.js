/**
 * Harvest Prediction module.
 *
 * Harvest readiness is decided from MATURITY evidence, never from soil
 * moisture or air temperature:
 *   • calendar  : crop age vs the configured growth duration (estimate only);
 *   • indicator : the crop-specific maturity criterion (e.g. % red-ripe fruit),
 *                 entered by the operator or measured from a photo;
 *   • observed growth stage selected by the operator.
 *
 * "Ready for harvest" requires indicator or observed-stage evidence. With the
 * calendar alone the module only says "approaching" / "likely ready - inspect".
 */

import { daysBetween, growthStage } from './crops.js';

export const HARVEST_STATUS = {
  unknown: 'Unknown',
  growing: 'Growing',
  approaching: 'Approaching maturity',
  likely: 'Likely ready - inspect',
  ready: 'READY FOR HARVEST',
  overdue: 'Past expected window - inspect',
};

export function predictHarvest(field, profile, seasonDate, ageOverride) {
  const age = Number.isFinite(ageOverride) ? ageOverride
    : (field.plantingDate ? daysBetween(field.plantingDate, seasonDate) : null);
  const growthDays = Number(field.growthDays) || profile.growthDays[0];
  const windowEnd = Math.max(growthDays, profile.growthDays[1]);
  const stage = growthStage(profile, age, growthDays, field.stageOverride);
  const basis = [];
  const missing = [];

  if (!Number.isFinite(age) || age < 0) {
    missing.push('planting date');
    return {
      status: 'unknown', label: HARVEST_STATUS.unknown, readiness: null, daysRemaining: null,
      confidence: 'none', stage, age: null, growthDays, basis,
      missing, recommendation: 'Enter the planting date to estimate the harvest window.',
    };
  }

  const calendar = Math.min(100, Math.round((100 * age) / growthDays));
  const daysRemaining = Math.max(0, growthDays - age);
  basis.push(`calendar: day ${age} of ~${growthDays} (${profile.growthDays[0]}–${profile.growthDays[1]} typical)`);

  const indicator = field.indicator && Number.isFinite(field.indicator.value) ? field.indicator : null;
  const threshold = profile.indicator.threshold;
  const indicatorMet = indicator ? indicator.value >= threshold : false;
  if (indicator) {
    basis.push(`${profile.indicator.label}: ${indicator.value.toFixed(0)} % (${indicator.source === 'image' ? 'image analysis' : 'operator'}; criterion ≥ ${threshold} %)`);
  } else {
    missing.push(`maturity indicator (${profile.indicator.label.toLowerCase()})`);
  }
  const observedFinal = stage.basis === 'observed' && stage.final;
  if (stage.basis === 'observed') basis.push(`observed stage: ${stage.name}`);

  let status;
  let confidence;
  let recommendation;
  let readiness = calendar;

  if (indicatorMet || observedFinal) {
    status = 'ready';
    readiness = 100;
    const early = age < growthDays * 0.85;
    confidence = indicator && indicator.source === 'image' && !early ? 'high'
      : (indicator && !early ? 'high' : 'medium');
    if (early) basis.push('maturity evidence earlier than the calendar estimate - verify in the field');
    recommendation = `Harvest ${profile.name.toLowerCase()} now: maturity evidence meets the criterion. ${profile.indicator.help}`;
  } else if (indicator) {
    // An indicator exists but is below the criterion: trust it over the calendar.
    readiness = Math.min(99, Math.round((100 * indicator.value) / threshold));
    status = age >= growthDays ? 'approaching' : (age >= growthDays - 10 ? 'approaching' : 'growing');
    confidence = 'medium';
    recommendation = `Not ready yet: ${indicator.value.toFixed(0)} % vs the ${threshold} % criterion. Re-check in a few days.`;
  } else if (age > windowEnd + 7) {
    status = 'overdue';
    confidence = 'low';
    recommendation = 'The typical harvest window has passed. Inspect the crop and record the maturity indicator.';
  } else if (age >= growthDays) {
    status = 'likely';
    confidence = 'low';
    recommendation = `By the calendar the crop should be mature. Inspect it and record "${profile.indicator.label.toLowerCase()}" before harvesting.`;
  } else if (age >= growthDays - 10) {
    status = 'approaching';
    confidence = 'low';
    recommendation = `About ${daysRemaining} day(s) to the expected harvest. Start checking maturity in the field.`;
  } else {
    status = 'growing';
    confidence = 'low';
    recommendation = `About ${daysRemaining} day(s) to the expected harvest (calendar estimate).`;
  }

  return {
    status, label: HARVEST_STATUS[status], readiness, daysRemaining: status === 'ready' ? 0 : daysRemaining,
    confidence, stage, age, growthDays, basis, missing, recommendation,
    note: 'Soil moisture and temperature are not used to decide maturity.',
  };
}
