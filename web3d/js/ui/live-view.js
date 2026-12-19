/**
 * The simplified, non-technical live-growth screen ("Live View").
 *
 * Pure DOM rendering: all growth/health/control logic lives in
 * js/intel/growth-sim.js. This module only reads the field snapshots it is
 * given and renders cards/detail/alert text, and forwards user actions
 * (mode, speed, switches, harvest, plant, undo) back through its callbacks.
 */

const $ = (id) => document.getElementById(id);

const CROP_ICON = {
  tomato: '🍅', maize: '🌽', grape: '🍇', pumpkin: '🎃', lettuce: '🥬',
  beans: '🫘', pepper: '🫑', cucumber: '🥒', sunflower: '🌻',
};
// Most crops already have a clear English name on their profile (crops.js);
// only a couple need a shorter, more common label for this simplified screen.
const CROP_NAME_OVERRIDE = { maize: 'Corn' };
const STATUS_LABEL = {
  healthy: 'Healthy', attention: 'Needs attention', critical: 'Critical', ready: 'Ready to harvest', unknown: 'Waiting for data',
};

const cropName = (key, profile) => CROP_NAME_OVERRIDE[key] || profile.name;

function etaText(field) {
  if (!field.config.plantingDate) return '';
  if (field.harvest.status === 'ready') return 'Ready now';
  const days = Math.round(field.harvest.daysRemaining);
  if (!Number.isFinite(days)) return '';
  if (days <= 0) return 'Within hours';
  return `~${days} day${days === 1 ? '' : 's'} left`;
}

export class LiveView {
  constructor({
    onSelectField, onSetFieldMode, onSetManualStage, onSetManualControl,
    onHarvest, onPlant, onSetFarmMode, onSetSpeed, onToggleView,
    onUndo, onHasUndo,
  }) {
    this.onSelectField = onSelectField;
    this.onSetFieldMode = onSetFieldMode;
    this.onSetManualStage = onSetManualStage;
    this.onSetManualControl = onSetManualControl;
    this.onHarvest = onHarvest;
    this.onPlant = onPlant;
    this.onSetFarmMode = onSetFarmMode;
    this.onSetSpeed = onSetSpeed;
    this.onToggleView = onToggleView;
    this.onUndo = onUndo;
    this.onHasUndo = onHasUndo;

    this.active = true; // live (simplified) mode is the default screen
    this.selected = null;
    this.expandedDetails = new Set(); // field ids with "More details" open

    this.el = {
      leftFull: $('left-full'), leftLive: $('left-live'),
      rightFull: $('right-full'), rightLive: $('right-live'),
      quickViews: $('live-quick-views'), topbarLive: $('topbar-live'),
      alertBar: $('live-alert-bar'), farmStatus: $('live-farm-status'),
      viewToggle: $('live-view-toggle'),
      modeToggle: $('live-mode-toggle'), speedToggle: $('live-speed-toggle'),
    };

    this.el.viewToggle.addEventListener('click', () => this.onToggleView());
    this.el.modeToggle.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.el.modeToggle.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        this.onSetFarmMode(btn.dataset.mode);
      });
    });
    this.el.speedToggle.querySelectorAll('[data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.el.speedToggle.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('active', b === btn));
        this.onSetSpeed(btn.dataset.speed);
      });
    });

    // On narrow screens the right panel (crop detail/controls) becomes a
    // slide-up bottom sheet: tap its handle strip to open or close it.
    this.el.panelRight = document.querySelector('.panel-right');
    if (this.el.panelRight) {
      this.el.panelRight.addEventListener('click', (event) => {
        if (!this.active || window.innerWidth > 1180) return;
        const open = document.body.classList.contains('live-sheet-open');
        if (!open) { document.body.classList.add('live-sheet-open'); return; }
        const rect = this.el.panelRight.getBoundingClientRect();
        if (event.clientY - rect.top < 46) document.body.classList.remove('live-sheet-open');
      });
    }

    this.applyVisibility();
  }

  toggleView() {
    this.active = !this.active;
    this.applyVisibility();
  }

  applyVisibility() {
    this.el.leftFull.classList.toggle('hidden', this.active);
    this.el.leftLive.classList.toggle('hidden', !this.active);
    this.el.rightFull.classList.toggle('hidden', this.active);
    this.el.rightLive.classList.toggle('hidden', !this.active);
    this.el.quickViews.classList.toggle('hidden', !this.active);
    this.el.topbarLive.classList.toggle('hidden', !this.active);
    this.el.alertBar.classList.toggle('hidden', !this.active);
    document.body.classList.toggle('live-sheet-ready', this.active);
    if (!this.active) document.body.classList.remove('live-sheet-open');
    this.el.viewToggle.textContent = this.active ? 'Full View' : 'Simple View';
  }

  selectField(fieldId) {
    this.selected = fieldId;
  }

  /** @param {object[]} fields growth-sim tick() output, one entry per field */
  render(fields) {
    if (!this.active) return;
    if (!this.selected || !fields.some((f) => f.id === this.selected)) {
      this.selected = (fields.find((f) => f.config.plantingDate) || fields[0]).id;
    }
    this.renderCards(fields);
    this.renderDetail(fields.find((f) => f.id === this.selected));
    this.renderAlertBar(fields);
    this.renderFarmStatus(fields);
  }

  // Left panel: one card per crop (icon, stage, growth %, time left, status).
  renderCards(fields) {
    let html = '<div class="live-crop-grid">';
    fields.forEach((field) => {
      const planted = Boolean(field.config.plantingDate);
      const status = planted ? field.health.status : 'unknown';
      const pct = planted && field.stage.progress !== null && field.stage.progress !== undefined
        ? Math.round(Math.min(1, field.stage.progress) * 100) : 0;
      html += `
        <div class="live-crop-card ${planted ? status : 'fallow'}${this.selected === field.id ? ' selected' : ''}" data-field="${field.id}">
          <div class="live-crop-head">
            <span class="live-crop-icon">${CROP_ICON[field.config.crop] || '🌱'}</span>
            <span class="live-crop-badge ${planted ? status : 'unknown'}">${planted ? STATUS_LABEL[status] : 'Bare land'}</span>
          </div>
          <div class="live-crop-name">${cropName(field.config.crop, field.profile)} · ${field.name}</div>
          <div class="live-crop-stage">${planted ? field.stage.name : 'Waiting to be planted'}</div>
          ${planted ? `<div class="live-progress"><i style="width:${pct}%"></i></div><div class="live-crop-eta">${pct}% · ${etaText(field)}</div>` : ''}
        </div>`;
    });
    html += '</div>';
    this.el.leftLive.innerHTML = html;
    this.el.leftLive.querySelectorAll('[data-field]').forEach((card) => {
      card.addEventListener('click', () => {
        this.selected = card.dataset.field;
        this.onSelectField(this.selected);
      });
    });
  }

  // Right panel: details and controls for the selected crop.
  renderDetail(field) {
    if (!field) { this.el.rightLive.innerHTML = ''; return; }
    const s = field.simState;
    const planted = Boolean(field.config.plantingDate);
    if (!planted) {
      this.el.rightLive.innerHTML = `
        <div class="live-detail-title">${CROP_ICON[field.config.crop] || '🌱'} ${field.name}</div>
        <div class="live-detail-sub">Bare land, waiting to be planted - ready for ${cropName(field.config.crop, field.profile)}.</div>
        <button type="button" class="btn btn-primary full" data-el="plant-btn">🌱 Plant Now</button>
      `;
      this.el.rightLive.querySelector('[data-el="plant-btn"]').addEventListener('click', () => this.onPlant(field.id));
      return;
    }

    const mode = s ? s.mode : 'auto';
    const pct = field.stage.progress !== null && field.stage.progress !== undefined
      ? Math.round(Math.min(1, field.stage.progress) * 100) : 0;
    const stresses = field.health.stresses.map((item) => `<div class="${item.level === 'critical' ? 'critical' : ''}">• ${item.text}</div>`).join('');
    const switches = s ? s.manualControls : { irrigation: true, ventilation: true, lighting: true };
    const expanded = this.expandedDetails.has(field.id);
    const canUndo = mode === 'manual' && this.onHasUndo && this.onHasUndo(field.id);

    this.el.rightLive.innerHTML = `
      <div>
        <div class="live-detail-title">${CROP_ICON[field.config.crop] || '🌱'} ${cropName(field.config.crop, field.profile)} · ${field.name}</div>
        <div class="live-detail-sub">${field.stage.name} · ${STATUS_LABEL[field.health.status]}${field.irrigating ? ' · 💧 Irrigating' : ''}</div>
      </div>

      <div class="live-progress" style="height:10px;"><i style="width:${pct}%"></i></div>
      <div class="live-crop-eta">${etaText(field)}</div>

      <div class="live-harvest-banner${field.harvest.status === 'ready' ? ' show' : ''}">
        <span>🎉 ${cropName(field.config.crop, field.profile)} is ready to harvest!</span>
      </div>
      <button type="button" class="btn btn-primary full" data-el="harvest-btn">🌾 Harvest Now</button>

      <div class="seg-group" style="align-self:flex-start;">
        <button type="button" class="seg${mode === 'auto' ? ' active' : ''}" data-field-mode="auto">Auto</button>
        <button type="button" class="seg${mode === 'manual' ? ' active' : ''}" data-field-mode="manual">Manual</button>
      </div>

      ${mode === 'manual' ? `
        <div>
          <label style="font-size:11.5px;color:var(--text-dim);">Growth stage</label>
          <input type="range" class="live-stage-slider" data-el="stage-slider"
            min="0" max="${field.profile.stages.length - 1}" step="1" value="${s.manualStageIndex}" />
        </div>
        <div class="live-switch-row">
          <label>Irrigation</label>
          <button type="button" class="live-switch${switches.irrigation ? ' on' : ''}" data-switch="irrigation"></button>
        </div>
        <div class="live-switch-row">
          <label>Ventilation</label>
          <button type="button" class="live-switch${switches.ventilation ? ' on' : ''}" data-switch="ventilation"></button>
        </div>
        <div class="live-switch-row">
          <label>Lighting</label>
          <button type="button" class="live-switch${switches.lighting ? ' on' : ''}" data-switch="lighting"></button>
        </div>
        ${canUndo ? '<button type="button" class="btn btn-ghost btn-small" data-el="undo-btn">↩ Undo last change</button>' : ''}
      ` : ''}

      <button type="button" class="btn btn-ghost btn-small" data-el="more-details-toggle">${expanded ? 'Hide details ▴' : 'More details ▾'}</button>
      ${expanded ? `
        <div class="live-detail-more">
          <div class="live-crop-eta">Cycle #${s ? s.cycles + 1 : 1} · ${pct}% grown</div>
          ${stresses ? `<div class="live-detail-stress">${stresses}</div>` : '<div class="live-detail-stress">No issues detected.</div>'}
        </div>
      ` : ''}
    `;

    this.el.rightLive.querySelector('[data-el="harvest-btn"]').addEventListener('click', () => this.onHarvest(field.id));
    this.el.rightLive.querySelectorAll('[data-field-mode]').forEach((btn) => {
      btn.addEventListener('click', () => this.onSetFieldMode(field.id, btn.dataset.fieldMode));
    });
    const slider = this.el.rightLive.querySelector('[data-el="stage-slider"]');
    if (slider) slider.addEventListener('change', () => this.onSetManualStage(field.id, Number(slider.value)));
    this.el.rightLive.querySelectorAll('[data-switch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.switch;
        const next = !btn.classList.contains('on');
        btn.classList.toggle('on', next);
        this.onSetManualControl(field.id, key, next);
      });
    });
    const undoBtn = this.el.rightLive.querySelector('[data-el="undo-btn"]');
    if (undoBtn) undoBtn.addEventListener('click', () => this.onUndo(field.id));
    const moreBtn = this.el.rightLive.querySelector('[data-el="more-details-toggle"]');
    if (moreBtn) moreBtn.addEventListener('click', () => {
      if (expanded) this.expandedDetails.delete(field.id); else this.expandedDetails.add(field.id);
      this.renderDetail(field);
    });
  }

  renderAlertBar(fields) {
    const planted = fields.filter((f) => f.config.plantingDate);
    const critical = planted.find((f) => f.health.status === 'critical');
    const ready = planted.find((f) => f.harvest.status === 'ready');
    const irrigating = planted.find((f) => f.irrigating);
    const attention = planted.find((f) => f.health.status === 'attention');

    let tone = 'ok';
    let icon = '🌿';
    let text = 'All crops are doing well.';
    if (critical) {
      tone = 'bad'; icon = '⚠️';
      const reason = critical.health.stresses[0] ? critical.health.stresses[0].text : '';
      text = `${cropName(critical.config.crop, critical.profile)} in ${critical.name} is in critical condition${reason ? ` - ${reason}` : ''}.`;
    } else if (ready) {
      tone = 'ok'; icon = '✅';
      text = `${cropName(ready.config.crop, ready.profile)} in ${ready.name} is ready to harvest.`;
    } else if (irrigating) {
      tone = 'ok'; icon = '💧';
      text = `${cropName(irrigating.config.crop, irrigating.profile)} is thirsty. Irrigation started in ${irrigating.name}.`;
    } else if (attention) {
      tone = 'warn'; icon = '🟡';
      text = `${cropName(attention.config.crop, attention.profile)} in ${attention.name} needs attention.`;
    }
    this.el.alertBar.className = tone;
    this.el.alertBar.innerHTML = `<span class="live-alert-icon">${icon}</span><span>${text}</span>`;
  }

  renderFarmStatus(fields) {
    const planted = fields.filter((f) => f.config.plantingDate);
    const bad = planted.filter((f) => f.health.status === 'critical').length;
    const warn = planted.filter((f) => f.health.status === 'attention').length;
    let text = 'Farm is healthy';
    let cls = 'chip-ok';
    if (bad) { text = `${bad} field${bad === 1 ? '' : 's'} critical`; cls = 'chip-bad'; } else if (warn) { text = `${warn} field${warn === 1 ? '' : 's'} need attention`; cls = 'chip-warn'; }
    this.el.farmStatus.textContent = text;
    this.el.farmStatus.className = `chip ${cls}`;
  }
}
