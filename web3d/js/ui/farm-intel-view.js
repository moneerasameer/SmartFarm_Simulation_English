/**
 * Renders the "Farm AI" tab (decision explanation, crop fields, weather) and
 * the "Notifications" tab (smart alerts) for the autonomous intelligence
 * upgrade. Pure DOM rendering: all agricultural logic lives in js/intel/*.
 */

import { CROP_KEYS, cropProfile, ORIGIN } from '../intel/crops.js';

const $ = (id) => document.getElementById(id);

const ORIGIN_TAG_CLASS = {
  [ORIGIN.simulated]: 'tag-sim',
  [ORIGIN.measured]: 'tag-measured',
  [ORIGIN.synthetic]: 'tag-synthetic',
  [ORIGIN.user]: 'tag-user',
  [ORIGIN.forecast]: 'tag-forecast',
  [ORIGIN.simForecast]: 'tag-simforecast',
  [ORIGIN.image]: 'tag-image',
  [ORIGIN.reference]: 'tag-reference',
};

function originTag(origin) {
  const span = document.createElement('span');
  span.className = `data-tag ${ORIGIN_TAG_CLASS[origin] || 'tag-recorded'}`;
  span.textContent = origin || '—';
  return span;
}

function fieldCardTemplate(field, profile) {
  const cropOptions = CROP_KEYS.map((key) => `<option value="${key}"${key === field.crop ? ' selected' : ''}>${cropProfile(key).name}</option>`).join('');
  const stageOptions = ['<option value="">(from calendar)</option>']
    .concat(profile.stages.map((stage) => `<option value="${stage.name}"${stage.name === field.stageOverride ? ' selected' : ''}>${stage.name}</option>`))
    .join('');
  return `
    <div class="field-card-head">
      <div>
        <b data-el="name">${field.name}</b>
        <div class="field-card-sub" data-el="sub">—</div>
      </div>
      <span class="field-card-status" data-el="status">—</span>
    </div>
    <div class="field-card-row" data-el="harvest-row"><span data-el="harvest-label">Harvest</span><span data-el="harvest-value">—</span></div>
    <div class="field-card-stress" data-el="stress"></div>
    <div class="field-card-preplant" data-el="preplant">
      <div class="field-card-verdict" data-el="verdict">—</div>
      <button type="button" class="btn btn-primary btn-small field-card-plant-btn" data-el="plant-btn">🌱 Plant now</button>
    </div>
    <div class="field-card-rec" data-el="rec"></div>
    <div class="field-card-config">
      <label>Crop<select data-el="crop">${cropOptions}</select></label>
      <label>Stage override<select data-el="stage">${stageOptions}</select></label>
      <label>Dry threshold (%)<input type="number" data-el="dry" min="1" max="99" value="${field.dry}" /></label>
      <label>Wet threshold (%)<input type="number" data-el="wet" min="2" max="100" value="${field.wet}" /></label>
      <label>Planting date<input type="date" data-el="planting" value="${field.plantingDate || ''}" /></label>
      <label>Growth duration (days)<input type="number" data-el="growthdays" min="20" max="400" value="${field.growthDays}" /></label>
      <label class="full">Maturity indicator <span data-el="indicator-label"></span>
        <div class="field-card-indicator">
          <input type="number" data-el="indicator-value" min="0" max="100" step="1" placeholder="%" />
          <input type="file" data-el="indicator-image" accept="image/*" />
        </div>
      </label>
      <div class="full" data-el="indicator-note" style="font-size:9px;color:var(--text-faint);"></div>
    </div>
  `;
}

const HEALTH_TEXT = {
  healthy: 'Healthy', attention: 'Needs Attention', critical: 'Critical', ready: 'Ready for Harvest', unknown: 'Waiting for data',
};

export class FarmIntelView {
  constructor({ onFieldChange, onIndicatorImage, onSelectField, onModeChange, onSeasonChange, onScenarioChange, onFetchForecast, onReplantAll }) {
    this.onFieldChange = onFieldChange;
    this.onIndicatorImage = onIndicatorImage;
    this.onSelectField = onSelectField;
    this.onModeChange = onModeChange;
    this.onSeasonChange = onSeasonChange;
    this.onScenarioChange = onScenarioChange;
    this.onFetchForecast = onFetchForecast;
    this.onReplantAll = onReplantAll;

    this.el = {
      modeSelect: $('engine-mode-select'),
      seasonInput: $('season-date-input'),
      replantBtn: $('replant-all-btn'),
      modeChip: $('decision-mode-chip'),
      headline: $('decision-headline'),
      reasons: $('decision-reasons'),
      ruleBody: $('rule-trace-body'),
      fieldsContainer: $('field-cards'),
      fieldsSummaryChip: $('fields-summary-chip'),
      weatherChip: $('weather-chip'),
      weatherStats: $('weather-stats'),
      weatherRisks: $('weather-risks'),
      scenarioSelect: $('weather-scenario-select'),
      lat: $('weather-lat'),
      lon: $('weather-lon'),
      fetchBtn: $('weather-fetch-btn'),
      fetchStatus: $('weather-fetch-status'),
      notifList: $('notif-list'),
      notifSummary: $('notif-summary'),
      notifBadge: $('tab-notif-count'),
      clearNotifications: $('clear-notifications'),
    };
    this.fieldEls = {};
    this.selected = null;

    this.el.modeSelect.addEventListener('change', () => this.onModeChange(this.el.modeSelect.value));
    this.el.seasonInput.addEventListener('change', () => this.onSeasonChange(this.el.seasonInput.value));
    this.el.scenarioSelect.addEventListener('change', () => this.onScenarioChange(this.el.scenarioSelect.value));
    this.el.fetchBtn.addEventListener('click', () => this.fetchForecast());
    this.el.replantBtn.addEventListener('click', () => this.onReplantAll());
    this.el.clearNotifications.addEventListener('click', () => {
      this.el.notifList.querySelectorAll('li.resolved').forEach((li) => li.remove());
    });
  }

  async fetchForecast() {
    this.el.fetchBtn.disabled = true;
    this.el.fetchStatus.textContent = 'fetching…';
    try {
      await this.onFetchForecast(this.el.lat.value, this.el.lon.value);
      this.el.fetchStatus.textContent = 'forecast received';
      this.el.fetchStatus.style.color = '#9ff5c4';
    } catch (error) {
      this.el.fetchStatus.textContent = error.message;
      this.el.fetchStatus.style.color = '#ffb4b4';
    } finally {
      this.el.fetchBtn.disabled = false;
    }
  }

  setSeasonDate(iso) {
    this.el.seasonInput.value = iso;
  }

  /** Build the field cards once (called after FarmIntelligence is created). */
  buildFields(fields) {
    this.el.fieldsContainer.textContent = '';
    fields.forEach((field) => {
      const profile = cropProfile(field.crop);
      const card = document.createElement('div');
      card.className = 'field-card unknown';
      card.dataset.field = field.id;
      card.innerHTML = fieldCardTemplate(field, profile);
      this.el.fieldsContainer.appendChild(card);

      const grab = (name) => card.querySelector(`[data-el="${name}"]`);
      const refs = {
        card, name: grab('name'), sub: grab('sub'), status: grab('status'),
        harvestValue: grab('harvest-value'), stress: grab('stress'), rec: grab('rec'),
        crop: grab('crop'), stage: grab('stage'), dry: grab('dry'), wet: grab('wet'),
        planting: grab('planting'), growthdays: grab('growthdays'),
        indicatorLabel: grab('indicator-label'), indicatorValue: grab('indicator-value'),
        indicatorImage: grab('indicator-image'), indicatorNote: grab('indicator-note'),
        verdict: grab('verdict'), plantBtn: grab('plant-btn'),
      };
      this.fieldEls[field.id] = refs;

      card.addEventListener('click', (event) => {
        if (event.target.closest('.field-card-config')) return; // let inputs work normally
        this.onSelectField(field.id);
      });
      refs.crop.addEventListener('change', () => {
        this.onFieldChange(field.id, { crop: refs.crop.value });
        this.rebuildStageOptions(field.id, cropProfile(refs.crop.value));
      });
      refs.stage.addEventListener('change', () => this.onFieldChange(field.id, { stageOverride: refs.stage.value }));
      refs.dry.addEventListener('change', () => this.onFieldChange(field.id, { dry: refs.dry.value }));
      refs.wet.addEventListener('change', () => this.onFieldChange(field.id, { wet: refs.wet.value }));
      refs.planting.addEventListener('change', () => this.onFieldChange(field.id, { plantingDate: refs.planting.value, origin: ORIGIN.user }));
      refs.growthdays.addEventListener('change', () => this.onFieldChange(field.id, { growthDays: refs.growthdays.value }));
      refs.plantBtn.addEventListener('click', () => {
        this.onFieldChange(field.id, { plantingDate: this.el.seasonInput.value, origin: ORIGIN.user });
      });
      refs.indicatorValue.addEventListener('change', () => {
        const value = Number(refs.indicatorValue.value);
        if (Number.isFinite(value)) {
          this.onFieldChange(field.id, { indicator: { value, source: 'manual', origin: ORIGIN.user } });
        }
      });
      refs.indicatorImage.addEventListener('change', async (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        refs.indicatorNote.textContent = 'analysing image…';
        try {
          await this.onIndicatorImage(field.id, file);
        } catch (error) {
          refs.indicatorNote.textContent = error.message;
        } finally {
          event.target.value = '';
        }
      });
    });
  }

  rebuildStageOptions(fieldId, profile) {
    const refs = this.fieldEls[fieldId];
    if (!refs) return;
    refs.stage.innerHTML = '<option value="">(from calendar)</option>'
      + profile.stages.map((stage) => `<option value="${stage.name}">${stage.name}</option>`).join('');
  }

  selectField(fieldId) {
    this.selected = fieldId;
    Object.entries(this.fieldEls).forEach(([id, refs]) => refs.card.classList.toggle('selected', id === fieldId));
  }

  /** Sync the field-card inputs to a bulk programmatic change (e.g. "replant all"). */
  refreshFieldInputs(fields) {
    fields.forEach((field) => {
      const refs = this.fieldEls[field.id];
      if (!refs) return;
      if (refs.crop.value !== field.crop) {
        refs.crop.value = field.crop;
        this.rebuildStageOptions(field.id, cropProfile(field.crop));
      }
      refs.stage.value = field.stageOverride || '';
      refs.dry.value = field.dry;
      refs.wet.value = field.wet;
      refs.planting.value = field.plantingDate;
      refs.growthdays.value = field.growthDays;
    });
  }

  /** @param {object} snapshot FarmIntelligence snapshot (see farm-intel.js) */
  render(snapshot) {
    this.el.modeChip.textContent = snapshot.mode;
    this.el.modeChip.className = `chip ${snapshot.mode === 'advisory' ? '' : (snapshot.mode === 'autonomous' ? 'chip-warn' : 'chip-cyan')}`;
    if (this.el.modeSelect.value !== snapshot.mode) this.el.modeSelect.value = snapshot.mode;

    const decision = snapshot.decision;
    this.el.headline.textContent = decision.headline || 'Waiting for telemetry…';
    this.el.reasons.textContent = '';
    (decision.reason || []).forEach((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      this.el.reasons.appendChild(li);
    });
    this.el.ruleBody.textContent = '';
    (decision.rules || []).forEach((rule) => {
      const row = document.createElement('tr');
      if (rule.fired) row.className = 'fired-row';
      row.innerHTML = `<td>${rule.id}</td><td>${rule.title}</td>`
        + `<td class="${rule.fired ? 'fired' : 'not-fired'}">${rule.fired ? 'YES' : 'no'}</td><td>${rule.detail}</td>`;
      this.el.ruleBody.appendChild(row);
    });

    let healthyCount = 0;
    let readyCount = 0;
    let attentionCount = 0;
    snapshot.fields.forEach((field) => {
      const refs = this.fieldEls[field.id];
      if (!refs) return;
      const status = field.health.status;
      const fallow = !field.config.plantingDate;
      if (status === 'healthy') healthyCount += 1;
      else if (status === 'ready') readyCount += 1;
      else if (status === 'attention' || status === 'critical') attentionCount += 1;

      refs.card.className = `field-card ${status}${fallow ? ' fallow' : ''}${this.selected === field.id ? ' selected' : ''}`;
      refs.name.textContent = `${field.name} · ${field.profile.name}`;
      const soilText = Number.isFinite(field.soil) ? `${field.soil.toFixed(1)} %` : 'no data';

      if (fallow) {
        refs.status.textContent = 'Bare soil — checking';
        refs.sub.textContent = `Not yet planted · Soil moisture: ${soilText}`;
        const suitability = field.health.suitability;
        let verdictClass = 'marginal';
        let verdictText = 'No soil reading yet — waiting for telemetry before deciding.';
        if (Number.isFinite(suitability)) {
          if (suitability >= 70) {
            verdictClass = 'suitable';
            verdictText = `Soil suitability ${suitability}/100 for ${field.profile.name.toLowerCase()} — conditions look suitable for planting.`;
          } else if (suitability >= 40) {
            verdictClass = 'marginal';
            verdictText = `Soil suitability ${suitability}/100 for ${field.profile.name.toLowerCase()} — marginal; irrigate or wait before planting.`;
          } else {
            verdictClass = 'unsuitable';
            verdictText = `Soil suitability ${suitability}/100 for ${field.profile.name.toLowerCase()} — not suitable yet; fix soil moisture first.`;
          }
        }
        refs.verdict.className = `field-card-verdict ${verdictClass}`;
        refs.verdict.textContent = verdictText;
        refs.rec.textContent = 'Measuring soil moisture and checking it against the chosen crop\'s requirements before planting (no soil moisture/temperature evidence is used to judge ripeness later — only to judge whether it is a reasonable time to plant).';
      } else {
        refs.status.textContent = HEALTH_TEXT[status];
        refs.sub.textContent = `Stage: ${field.stage.name} · Soil: ${soilText}${field.irrigating ? ' · 💧 irrigating' : ''}`;

        const h = field.harvest;
        refs.harvestValue.textContent = `${h.label}${h.daysRemaining !== null && h.status !== 'ready' ? ` (~${h.daysRemaining} d)` : ''}`;
        refs.harvestValue.title = h.recommendation || '';

        refs.stress.textContent = '';
        field.health.stresses.forEach((item) => {
          const line = document.createElement('div');
          line.className = item.level === 'critical' ? 'critical' : '';
          line.textContent = `• ${item.text}`;
          refs.stress.appendChild(line);
        });
        refs.rec.textContent = h.recommendation || '';
      }

      refs.indicatorLabel.textContent = `(${field.profile.indicator.label}, ≥ ${field.profile.indicator.threshold} %)`;
      if (document.activeElement !== refs.indicatorValue && field.config.indicator) {
        refs.indicatorValue.value = field.config.indicator.value;
      }
      refs.indicatorNote.textContent = field.config.indicator
        ? `${field.config.indicator.source === 'image' ? 'from photo' : 'entered manually'} (${field.config.indicator.origin})`
        : 'not recorded yet';
    });
    this.el.fieldsSummaryChip.textContent = `${healthyCount} healthy · ${attentionCount} attention · ${readyCount} ready`;

    const weather = snapshot.weather;
    this.el.weatherChip.textContent = weather.risks.length ? `${weather.risks.length} risk(s)` : 'no risk';
    this.el.weatherChip.className = `chip ${weather.risks.some((r) => r.level === 'critical') ? 'chip-bad' : (weather.risks.length ? 'chip-warn' : 'chip-ok')}`;
    this.el.weatherStats.textContent = '';
    const stat = (label, value, origin) => {
      const box = document.createElement('div');
      box.className = 'weather-stat';
      const span = document.createElement('span');
      span.textContent = label;
      const b = document.createElement('b');
      b.textContent = value;
      box.append(span, b);
      if (origin) box.appendChild(originTag(origin));
      this.el.weatherStats.appendChild(box);
    };
    stat('Air temperature', Number.isFinite(weather.recorded.temperature) ? `${weather.recorded.temperature.toFixed(1)} °C` : '—', weather.recorded.origin);
    stat('Air humidity', Number.isFinite(weather.recorded.humidity) ? `${weather.recorded.humidity.toFixed(0)} %` : '—', weather.recorded.origin);
    stat('Recorded rain', weather.recorded.rain !== null ? `${weather.recorded.rain.toFixed(0)} mm` : 'not available', weather.recorded.rain !== null ? weather.recorded.origin : null);
    if (weather.forecast) {
      stat('Forecast rain (24 h)', Number.isFinite(weather.forecast.rainMm) ? `${weather.forecast.rainMm.toFixed(0)} mm` : '—', weather.forecast.origin);
      stat('Forecast max temp', Number.isFinite(weather.forecast.tempMax) ? `${weather.forecast.tempMax.toFixed(0)} °C` : '—', weather.forecast.origin);
    }
    this.el.weatherRisks.textContent = '';
    if (!weather.risks.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No weather risk detected.';
      this.el.weatherRisks.appendChild(li);
    } else {
      weather.risks.forEach((risk) => {
        const li = document.createElement('li');
        li.className = risk.level;
        const b = document.createElement('b');
        b.textContent = risk.title;
        const span = document.createElement('span');
        span.textContent = ` ${risk.detail} `;
        li.append(b, span, originTag(risk.source));
        this.el.weatherRisks.appendChild(li);
      });
    }
  }

  renderNotifications(center) {
    const items = center.log.slice(0, 40);
    this.el.notifList.textContent = '';
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No notifications yet.';
      this.el.notifList.appendChild(li);
    } else {
      items.forEach((item) => {
        const li = document.createElement('li');
        li.className = `${item.severity}${item.resolved ? ' resolved' : ''}`;
        const b = document.createElement('b');
        b.textContent = item.title;
        const detail = document.createElement('span');
        detail.textContent = item.detail || '';
        const meta = document.createElement('span');
        meta.className = 'ts';
        const time = item.time instanceof Date ? item.time.toLocaleTimeString('en-GB', { hour12: false }) : '—';
        meta.textContent = `${time} · frame #${item.sample ?? '—'}${item.count > 1 ? ` · ×${item.count}` : ''}${item.resolved ? ' · resolved' : ''}`;
        li.append(b, detail, document.createElement('br'), meta);
        if (item.origin) li.appendChild(originTag(item.origin));
        this.el.notifList.appendChild(li);
      });
    }
    const counts = center.counts;
    this.el.notifSummary.textContent = counts.total === 0
      ? 'no active notifications'
      : `${counts.total} active · ${counts.critical || 0} critical · ${counts.harvest || 0} harvest`;
    this.el.notifBadge.textContent = String(counts.total);
    this.el.notifBadge.classList.toggle('hot', (counts.critical || 0) > 0);
  }
}
