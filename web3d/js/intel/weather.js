/**
 * Weather Intelligence module.
 *
 * Two clearly separated kinds of information:
 *   • RECORDED conditions - the telemetry frame (air temperature, humidity,
 *     soil moisture). The project dataset has no rainfall column, so recorded
 *     rainfall is "not available" unless a live frame provides `rain`.
 *   • FORECAST - either a real forecast fetched on request from the Open-Meteo
 *     API (labelled FORECAST (API)) or a scenario chosen for testing
 *     (labelled SIMULATED FORECAST). A forecast never overwrites a recorded value.
 */

import { ORIGIN } from './crops.js';

export const HEAVY_RAIN_MM = 20;      // mm in 24 h
export const VERY_HEAVY_RAIN_MM = 50;

/** Scenario forecasts used for demonstrations and tests (SIMULATED). */
export const SCENARIOS = {
  none: { label: 'No forecast scenario', forecast: null },
  heavyRain: {
    label: 'Heavy rain expected',
    forecast: { rainMm: 35, rainProbability: 90, tempMax: 22, tempMin: 15, windMax: 9, summary: 'Heavy rain, 35 mm in the next 24 h' },
  },
  heatWave: {
    label: 'Heat wave',
    forecast: { rainMm: 0, rainProbability: 5, tempMax: 39, tempMin: 26, windMax: 4, summary: 'Heat wave, up to 39 °C' },
  },
  drySpell: {
    label: 'Hot, dry spell',
    forecast: { rainMm: 0, rainProbability: 0, tempMax: 33, tempMin: 20, windMax: 7, summary: 'No rain, dry wind' },
  },
  mild: {
    label: 'Mild, favourable weather',
    forecast: { rainMm: 2, rainProbability: 30, tempMax: 25, tempMin: 16, windMax: 3, summary: 'Mild with light showers' },
  },
};

export function scenarioForecast(key) {
  const scenario = SCENARIOS[key];
  if (!scenario || !scenario.forecast) return null;
  return { ...scenario.forecast, origin: ORIGIN.simForecast, provider: `scenario: ${scenario.label}`, fetchedAt: null };
}

/**
 * Fetch a 24 h forecast from Open-Meteo (no API key). Only called when the
 * operator presses the button; only the coordinates typed by the operator are
 * sent.
 */
export async function fetchForecast(latitude, longitude, fetchImpl = window.fetch.bind(window)) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error('Enter a valid latitude (−90…90) and longitude (−180…180).');
  }
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`
    + '&daily=precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min,wind_speed_10m_max'
    + '&wind_speed_unit=ms&timezone=auto&forecast_days=2';
  const response = await fetchImpl(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Weather service answered HTTP ${response.status}`);
  return parseOpenMeteo(await response.json());
}

export function parseOpenMeteo(json) {
  const daily = json && json.daily;
  if (!daily || !Array.isArray(daily.time) || daily.time.length === 0) {
    throw new Error('Unexpected forecast format.');
  }
  const first = (key) => (Array.isArray(daily[key]) && Number.isFinite(daily[key][0]) ? daily[key][0] : NaN);
  const rainMm = first('precipitation_sum');
  return {
    rainMm,
    rainProbability: first('precipitation_probability_max'),
    tempMax: first('temperature_2m_max'),
    tempMin: first('temperature_2m_min'),
    windMax: first('wind_speed_10m_max'),
    summary: `${Number.isFinite(rainMm) ? `${rainMm.toFixed(1)} mm rain` : 'rain n/a'} · max ${first('temperature_2m_max')} °C (${daily.time[0]})`,
    origin: ORIGIN.forecast,
    provider: 'Open-Meteo',
    fetchedAt: new Date(),
  };
}

/** True when heavy rain is recorded or (probably) forecast in the next 24 h. */
export function heavyRainExpected(recorded, forecast) {
  if (recorded && Number.isFinite(recorded.rain) && recorded.rain >= HEAVY_RAIN_MM) {
    return { yes: true, source: 'recorded', mm: recorded.rain };
  }
  if (forecast && Number.isFinite(forecast.rainMm) && forecast.rainMm >= HEAVY_RAIN_MM
    && (!Number.isFinite(forecast.rainProbability) || forecast.rainProbability >= 60)) {
    return { yes: true, source: forecast.origin, mm: forecast.rainMm };
  }
  return { yes: false, source: null, mm: forecast && Number.isFinite(forecast.rainMm) ? forecast.rainMm : null };
}

/**
 * Evaluate weather risks for the farm.
 * @param {object} recorded  {temperature, humidity, rain?, origin}
 * @param {Array}  fields    [{id, cropName, soil, dry, wet, heatLimit}]
 * @param {object|null} forecast
 */
export function evaluateWeather(recorded, fields, forecast) {
  const risks = [];
  const add = (key, level, title, detail, source) => risks.push({ key, level, title, detail, source });
  const recOrigin = recorded.origin || ORIGIN.simulated;
  const t = recorded.temperature;
  const rh = recorded.humidity;
  const withSoil = fields.filter((field) => Number.isFinite(field.soil));

  const heatFields = withSoil.filter((field) => Number.isFinite(t) && t > field.heatLimit);
  if (heatFields.length) {
    add('heat', t > Math.max(...heatFields.map((f) => f.heatLimit)) + 5 ? 'critical' : 'warning',
      'High-temperature conditions',
      `Air ${t.toFixed(1)} °C exceeds the stress limit of ${heatFields.map((f) => f.cropName).join(', ')}.`, recOrigin);
  }
  if (forecast && Number.isFinite(forecast.tempMax) && forecast.tempMax >= 35) {
    add('heat-forecast', 'warning', 'Heat expected', `Forecast maximum ${forecast.tempMax.toFixed(0)} °C in the next 24 h.`, forecast.origin);
  }

  const dryFields = withSoil.filter((field) => field.soil < field.dry * 0.8);
  if (dryFields.length || (Number.isFinite(rh) && rh < 30 && Number.isFinite(t) && t > 28)) {
    add('dryness', dryFields.some((f) => f.soil < f.dry * 0.7) ? 'critical' : 'warning', 'Excessive dryness',
      dryFields.length
        ? `Soil well below the crop threshold in ${dryFields.map((f) => `field ${f.id} (${f.soil.toFixed(1)} %)`).join(', ')}.`
        : `Hot, dry air: ${t.toFixed(1)} °C and ${rh.toFixed(0)} % RH.`, recOrigin);
  }

  const wetFields = withSoil.filter((field) => field.soil > field.wet + 5);
  if (wetFields.length) {
    add('moisture', 'warning', 'Excessive soil moisture',
      `Soil above the crop range in ${wetFields.map((f) => `field ${f.id} (${f.soil.toFixed(1)} %)`).join(', ')}.`, recOrigin);
  }
  if (Number.isFinite(rh) && rh > 85) {
    add('humid', 'warning', 'Excessive air humidity', `RH ${rh.toFixed(0)} % - fungal disease risk.`, recOrigin);
  }

  const rain = heavyRainExpected(recorded, forecast);
  if (rain.yes) {
    add('heavy-rain', rain.mm >= VERY_HEAVY_RAIN_MM ? 'critical' : 'warning',
      rain.source === 'recorded' ? 'Heavy rainfall recorded' : 'Heavy rainfall expected',
      `${rain.mm.toFixed(0)} mm ${rain.source === 'recorded' ? 'measured' : 'forecast for the next 24 h'}.`,
      rain.source === 'recorded' ? recOrigin : rain.source);
    const soggy = withSoil.filter((field) => field.soil >= field.wet);
    if (soggy.length) {
      add('waterlogging', 'critical', 'Potential waterlogging',
        `Heavy rain on already wet soil in ${soggy.map((f) => `field ${f.id}`).join(', ')}.`,
        rain.source === 'recorded' ? recOrigin : rain.source);
    }
  } else if (withSoil.some((field) => field.soil > field.wet + 15)) {
    add('waterlogging', 'warning', 'Potential waterlogging', 'Soil far above the crop range; check drainage.', recOrigin);
  }
  if (forecast && Number.isFinite(forecast.windMax) && forecast.windMax > 14) {
    add('wind', 'warning', 'Strong wind expected', `Up to ${forecast.windMax.toFixed(0)} m/s.`, forecast.origin);
  }

  return {
    risks,
    rain,
    recorded: {
      temperature: t, humidity: rh,
      rain: Number.isFinite(recorded.rain) ? recorded.rain : null,
      origin: recOrigin,
    },
    forecast,
  };
}
