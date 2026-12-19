/**
 * "Simple View" - a calm, plain-language screen for a first-time,
 * non-technical user. It must answer three questions at a glance: how is my
 * farm, where is the problem, and what should I do.
 *
 * Pure DOM rendering: all growth/health/control logic lives in
 * js/intel/growth-sim.js, and every status word comes from the single
 * shared js/intel/status.js (fieldStatus) so the cards, the 3D labels, the
 * detail panel and the alerts can never disagree with each other.
 */

import { fieldStatus, STATUS_LABEL, STATUS_ICON, FIELD_STATUS } from '../intel/status.js';

const $ = (id) => document.getElementById(id);
const TIPS_SEEN_KEY = 'smartfarm.tipsSeen';

const CROP_ICON = {
  tomato: '🍅', maize: '🌽', grape: '🍇', pumpkin: '🎃', lettuce: '🥬',
  beans: '🫘', pepper: '🫑', cucumber: '🥒', sunflower: '🌻',
};
// Most crops already have a clear English name on their profile (crops.js);
// only a couple need a shorter, more everyday label for this simple screen.
const CROP_NAME_OVERRIDE = { maize: 'Corn' };
// Which saved camera view each crop's card/label jumps to (config.js SITE.camera).
export const CROP_CAMERA = { tomato: 'greenhouse', maize: 'maize', grape: 'grape', pumpkin: 'pumpkin' };

const TIPS = [
  'These are your crops.',
  'This is their status.',
  'Control the farm here.',
];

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
    onHarvest, onPlant, onQuickWater, onSetFarmMode, onSetSpeed, onToggleView,
    onUndo, onHasUndo, panels, world,
  }) {
    this.onSelectField = onSelectField;
    this.onSetFieldMode = onSetFieldMode;
    this.onSetManualStage = onSetManualStage;
    this.onSetManualControl = onSetManualControl;
    this.onHarvest = onHarvest;
    this.onPlant = onPlant;
    this.onQuickWater = onQuickWater;
    this.onSetFarmMode = onSetFarmMode;
    this.onSetSpeed = onSetSpeed;
    this.onToggleView = onToggleView;
    this.onUndo = onUndo;
    this.onHasUndo = onHasUndo;
    this.panels = panels;
    this.world = world;

    this.active = true; // live (simplified) mode is the default screen
    this.selected = null;
    this.expandedProblem = new Set(); // field ids with "see problem" detail open
    this.lastFields = [];
    this.tipStep = -1;

    this.el = {
      leftFull: $('left-full'), leftLive: $('left-live'),
      rightFull: $('right-full'), rightLive: $('right-live'),
      topbarLive: $('topbar-live'),
      alertBar: $('live-alert-bar'), farmStatus: $('live-farm-status'),
      viewToggle: $('live-view-toggle'),
      modeToggle: $('live-mode-toggle'), speedSelect: $('live-speed-select'),
      helpBtn: $('live-help-btn'),
      banner: $('simple-banner'), bannerIcon: $('simple-banner-icon'), bannerText: $('simple-banner-text'),
      tips: $('simple-tips'), tipText: $('simple-tip-text'), tipDots: $('simple-tip-dots'),
      tipSkip: $('simple-tip-skip'), tipNext: $('simple-tip-next'),
      viewportTitle: document.querySelector('.viewport-title'),
      legend: document.querySelector('.legend'), flightHud: $('flight-hud'),
      rendererStats: $('renderer-stats'),
    };

    this.el.viewToggle.addEventListener('click', () => this.onToggleView());
    this.el.modeToggle.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.el.modeToggle.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        this.onSetFarmMode(btn.dataset.mode);
      });
    });
    this.el.speedSelect.addEventListener('change', () => this.onSetSpeed(this.el.speedSelect.value));
    this.el.helpBtn.addEventListener('click', () => this.showTips());
    this.el.tipSkip.addEventListener('click', () => this.closeTips());
    this.el.tipNext.addEventListener('click', () => this.nextTip());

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
    if (this.active && !localStorage.getItem(TIPS_SEEN_KEY)) {
      window.setTimeout(() => this.showTips(), 900);
    }
  }

  toggleView() {
    this.active = !this.active;
    this.applyVisibility();
  }

  applyVisibility() {
    this.el.leftFull.classList.toggle('hidden', this.active);
    this.el.leftLive.classList.toggle('hidden', !this.active);
    this.el.rightFull.classList.toggle('hidden', this.active);
    this.el.topbarLive.classList.toggle('hidden', !this.active);
    this.el.alertBar.classList.toggle('hidden', !this.active);
    this.el.banner.classList.toggle('hidden', !this.active);
    this.el.viewportTitle.classList.toggle('hidden', this.active);
    this.el.legend.classList.toggle('hidden', this.active);
    this.el.flightHud.classList.toggle('hidden', this.active);
    this.el.rendererStats.classList.toggle('hidden', this.active);
    document.body.classList.toggle('simple-view', this.active);
    document.body.classList.toggle('live-sheet-ready', this.active);
    if (!this.active) { document.body.classList.remove('live-sheet-open'); this.closeTips(); }
    this.el.viewToggle.textContent = this.active ? 'Full View' : 'Simple View';
    if (this.panels) this.panels.setSimpleMode(this.active);
    if (this.world) this.world.setCompactLabels(this.active);
    this.applySelection();
  }

  /** Right panel only opens once a crop is selected, and can be closed. */
  applySelection() {
    const open = this.active && Boolean(this.selected);
    document.body.classList.toggle('simple-detail-open', open);
    this.el.rightLive.classList.toggle('hidden', !open);
    if (this.active && window.innerWidth <= 1180) {
      document.body.classList.toggle('live-sheet-open', open);
    }
  }

  selectField(fieldId) {
    this.selected = fieldId;
    this.applySelection();
  }

  closeDetail() {
    this.selected = null;
    this.applySelection();
    this.renderCards(this.lastFields);
  }

  showTips() {
    this.tipStep = 0;
    this.el.tips.classList.remove('hidden');
    this.renderTip();
  }

  nextTip() {
    this.tipStep += 1;
    if (this.tipStep >= TIPS.length) { this.closeTips(); return; }
    this.renderTip();
  }

  renderTip() {
    this.el.tipText.textContent = TIPS[this.tipStep];
    this.el.tipDots.innerHTML = TIPS.map((_, i) => `<span class="${i === this.tipStep ? 'on' : ''}"></span>`).join('');
    this.el.tipNext.textContent = this.tipStep === TIPS.length - 1 ? 'Got it' : 'Next';
  }

  closeTips() {
    this.tipStep = -1;
    this.el.tips.classList.add('hidden');
    localStorage.setItem(TIPS_SEEN_KEY, '1');
  }

  /** @param {object[]} fields growth-sim tick() output, one entry per field */
  render(fields) {
    this.lastFields = fields;
    if (!this.active) return;
    if (this.selected && !fields.some((f) => f.id === this.selected)) this.selected = null;
    this.renderCards(fields);
    this.renderDetail(this.selected ? fields.find((f) => f.id === this.selected) : null);
    this.renderAlertBar(fields);
    this.renderBanner(fields);
  }

  renderBanner(fields) {
    const planted = fields.filter((f) => f.config.plantingDate);
    const thirsty = planted.filter((f) => fieldStatus(f) === FIELD_STATUS.NEEDS_WATER);
    const problem = planted.filter((f) => fieldStatus(f) === FIELD_STATUS.PROBLEM);
    const ready = planted.filter((f) => fieldStatus(f) === FIELD_STATUS.READY);
    let icon = '🌿';
    let text = 'All crops are growing well.';
    let tone = 'ok';
    if (problem.length) {
      tone = 'bad'; icon = STATUS_ICON.problem;
      text = problem.length === 1
        ? `${cropName(problem[0].config.crop, problem[0].profile)} has a problem.`
        : `${problem.length} crops have a problem.`;
    } else if (thirsty.length) {
      tone = 'warn'; icon = STATUS_ICON.needs_water;
      text = thirsty.length === 1
        ? `${cropName(thirsty[0].config.crop, thirsty[0].profile)} needs water. Irrigation is running.`
        : `${thirsty.length} crops need water. Irrigation is running.`;
    } else if (ready.length) {
      tone = 'ok'; icon = STATUS_ICON.ready;
      text = ready.length === 1
        ? `${cropName(ready[0].config.crop, ready[0].profile)} is ready to harvest.`
        : `${ready.length} crops are ready to harvest.`;
    }
    this.el.bannerIcon.textContent = icon;
    this.el.bannerText.textContent = text;
    this.el.banner.className = `simple-banner ${tone}`;
    this.el.farmStatus.textContent = tone === 'bad' ? 'Needs attention' : tone === 'warn' ? 'Needs water' : 'Farm is healthy';
    this.el.farmStatus.className = `chip ${tone === 'bad' ? 'chip-bad' : tone === 'warn' ? 'chip-warn' : 'chip-ok'}`;
  }

  // Left panel: one card per crop (icon, status, growth %, one action).
  renderCards(fields) {
    let html = '<div class="live-crop-grid">';
    fields.forEach((field) => {
      const status = fieldStatus(field);
      const planted = Boolean(field.config.plantingDate);
      const pct = planted && field.stage.progress !== null && field.stage.progress !== undefined
        ? Math.round(Math.min(1, field.stage.progress) * 100) : (planted && status === FIELD_STATUS.READY ? 100 : 0);
      const action = this.cardAction(field, status);
      html += `
        <div class="live-crop-card ${status}${this.selected === field.id ? ' selected' : ''}" data-field="${field.id}"
          role="button" tabindex="0" aria-pressed="${this.selected === field.id}"
          aria-label="${cropName(field.config.crop, field.profile)}, ${STATUS_LABEL[status]}">
          <div class="live-crop-head">
            <span class="live-crop-icon">${CROP_ICON[field.config.crop] || '🌱'}</span>
            <span class="live-crop-badge ${status}">${STATUS_ICON[status]} ${STATUS_LABEL[status]}</span>
          </div>
          <div class="live-crop-name">${cropName(field.config.crop, field.profile)} · ${field.name}</div>
          ${planted ? `<div class="live-progress"><i style="width:${pct}%"></i></div><div class="live-crop-eta">${pct}% · ${etaText(field)}</div>` : '<div class="live-crop-eta">Waiting to be planted</div>'}
          ${action ? `<button type="button" class="btn simple-card-btn ${status}" data-action="${action.type}">${action.label}</button>` : ''}
        </div>`;
    });
    html += '</div>';
    this.el.leftLive.innerHTML = html;
    this.el.leftLive.querySelectorAll('[data-field]').forEach((card) => {
      const fieldId = card.dataset.field;
      const open = () => { this.selectField(fieldId); this.onSelectField(fieldId); this.renderCards(this.lastFields); this.renderDetail(this.lastFields.find((f) => f.id === fieldId)); };
      card.addEventListener('click', (event) => { if (!event.target.closest('[data-action]')) open(); });
      card.addEventListener('keydown', (event) => {
        if (event.target.closest('[data-action]')) return;
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
      });
      const actionBtn = card.querySelector('[data-action]');
      if (actionBtn) actionBtn.addEventListener('click', () => this.handleAction(fieldId, actionBtn.dataset.action));
    });
  }

  /** The one action button a status allows - never Harvest before ready. */
  cardAction(field, status) {
    if (status === FIELD_STATUS.NOT_PLANTED) return { type: 'plant', label: '🌱 Plant' };
    if (status === FIELD_STATUS.READY) return { type: 'harvest', label: '🌾 Harvest' };
    if (status === FIELD_STATUS.NEEDS_WATER) {
      return field.irrigating ? { type: 'watering', label: '💧 Watering…' } : { type: 'water', label: '💧 Water now' };
    }
    if (status === FIELD_STATUS.PROBLEM) return { type: 'problem', label: '🔍 See problem' };
    return null;
  }

  handleAction(fieldId, action) {
    const field = this.lastFields.find((f) => f.id === fieldId);
    if (!field || action === 'watering') return; // already running - nothing to do
    if (action === 'plant') { this.onPlant(fieldId); return; }
    if (action === 'water') { this.onQuickWater(fieldId); this.renderCards(this.lastFields); return; }
    if (action === 'harvest') {
      if (fieldStatus(field) !== FIELD_STATUS.READY) return; // enforced here too, not just in the button
      this.onHarvest(fieldId);
      return;
    }
    if (action === 'problem') {
      this.selectField(fieldId);
      this.onSelectField(fieldId);
      if (field.health.stresses.length) this.expandedProblem.add(fieldId);
      this.renderCards(this.lastFields);
      this.renderDetail(field);
    }
  }

  // Right panel: opens only once a crop is selected; details and controls.
  renderDetail(field) {
    if (!field) { this.el.rightLive.innerHTML = ''; return; }
    const s = field.simState;
    const planted = Boolean(field.config.plantingDate);
    const status = fieldStatus(field);
    if (!planted) {
      this.el.rightLive.innerHTML = `
        <button type="button" class="simple-detail-close" data-el="close-btn" aria-label="Close">✕</button>
        <div class="live-detail-title">${CROP_ICON[field.config.crop] || '🌱'} ${field.name}</div>
        <div class="live-detail-sub">Not planted yet - ready for ${cropName(field.config.crop, field.profile)}.</div>
        <button type="button" class="btn btn-primary full" data-el="plant-btn">🌱 Plant</button>
      `;
      this.el.rightLive.querySelector('[data-el="plant-btn"]').addEventListener('click', () => this.onPlant(field.id));
      this.el.rightLive.querySelector('[data-el="close-btn"]').addEventListener('click', () => this.closeDetail());
      return;
    }

    const mode = s ? s.mode : 'auto';
    const pct = field.stage.progress !== null && field.stage.progress !== undefined
      ? Math.round(Math.min(1, field.stage.progress) * 100) : (status === FIELD_STATUS.READY ? 100 : 0);
    const stresses = field.health.stresses.map((item) => `<div class="${item.level === 'critical' ? 'critical' : ''}">• ${item.text}</div>`).join('');
    const switches = s ? s.manualControls : { irrigation: true, ventilation: true, lighting: true };
    const expanded = this.expandedProblem.has(field.id);
    const canUndo = mode === 'manual' && this.onHasUndo && this.onHasUndo(field.id);
    const action = this.cardAction(field, status);

    this.el.rightLive.innerHTML = `
      <button type="button" class="simple-detail-close" data-el="close-btn" aria-label="Close">✕</button>
      <div>
        <div class="live-detail-title">${CROP_ICON[field.config.crop] || '🌱'} ${cropName(field.config.crop, field.profile)} · ${field.name}</div>
        <div class="live-detail-sub"><span class="live-crop-badge ${status}">${STATUS_ICON[status]} ${STATUS_LABEL[status]}</span></div>
      </div>

      <div class="live-progress" style="height:10px;"><i style="width:${pct}%"></i></div>
      <div class="live-crop-eta">${etaText(field)}</div>

      ${action && action.type !== 'watering' ? `<button type="button" class="btn btn-primary full" data-el="action-btn" data-action="${action.type}">${action.label}</button>` : ''}
      ${action && action.type === 'watering' ? '<div class="live-crop-eta">💧 Watering now…</div>' : ''}

      ${expanded && stresses ? `<div class="live-detail-stress">${stresses}</div>` : ''}

      <div class="seg-group" style="align-self:flex-start;">
        <button type="button" class="seg${mode === 'auto' ? ' active' : ''}" data-field-mode="auto">Auto</button>
        <button type="button" class="seg${mode === 'manual' ? ' active' : ''}" data-field-mode="manual">Manual</button>
      </div>
      ${mode === 'manual' ? `<div class="live-crop-eta">You are in control of this crop. <a href="#" data-el="return-auto">Return to Auto</a></div>` : ''}

      ${mode === 'manual' ? `
        <div class="live-switch-row">
          <label>Water</label>
          <button type="button" class="live-switch${switches.irrigation ? ' on' : ''}" data-switch="irrigation"></button>
        </div>
        <div class="live-switch-row">
          <label>Air</label>
          <button type="button" class="live-switch${switches.ventilation ? ' on' : ''}" data-switch="ventilation"></button>
        </div>
        <div class="live-switch-row">
          <label>Light</label>
          <button type="button" class="live-switch${switches.lighting ? ' on' : ''}" data-switch="lighting"></button>
        </div>
        ${canUndo ? '<button type="button" class="btn btn-ghost btn-small" data-el="undo-btn">↩ Undo last change</button>' : ''}
      ` : ''}
    `;

    this.el.rightLive.querySelector('[data-el="close-btn"]').addEventListener('click', () => this.closeDetail());
    const actionBtn = this.el.rightLive.querySelector('[data-el="action-btn"]');
    if (actionBtn) actionBtn.addEventListener('click', () => this.handleAction(field.id, actionBtn.dataset.action));
    this.el.rightLive.querySelectorAll('[data-field-mode]').forEach((btn) => {
      btn.addEventListener('click', () => { this.onSetFieldMode(field.id, btn.dataset.fieldMode); this.renderDetail(field); });
    });
    const returnAuto = this.el.rightLive.querySelector('[data-el="return-auto"]');
    if (returnAuto) returnAuto.addEventListener('click', (event) => { event.preventDefault(); this.onSetFieldMode(field.id, 'auto'); this.renderDetail(field); });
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
  }

  renderAlertBar(fields) {
    const planted = fields.filter((f) => f.config.plantingDate);
    const byStatus = (st) => planted.find((f) => fieldStatus(f) === st);
    const problem = byStatus(FIELD_STATUS.PROBLEM);
    const ready = byStatus(FIELD_STATUS.READY);
    const thirsty = byStatus(FIELD_STATUS.NEEDS_WATER);

    let tone = 'ok';
    let icon = STATUS_ICON.growing;
    let text = 'All crops are doing well.';
    if (problem) {
      tone = 'bad'; icon = STATUS_ICON.problem;
      const reason = problem.health.stresses[0] ? problem.health.stresses[0].text : '';
      text = `${cropName(problem.config.crop, problem.profile)} in ${problem.name} has a problem${reason ? ` - ${reason}` : ''}.`;
    } else if (ready) {
      tone = 'ok'; icon = STATUS_ICON.ready;
      text = `${cropName(ready.config.crop, ready.profile)} in ${ready.name} is ready to harvest.`;
    } else if (thirsty) {
      tone = 'warn'; icon = STATUS_ICON.needs_water;
      text = `${cropName(thirsty.config.crop, thirsty.profile)} in ${thirsty.name} needs water. Irrigation is running.`;
    }
    this.el.alertBar.className = tone;
    this.el.alertBar.innerHTML = `<span class="live-alert-icon">${icon}</span><span>${text}</span><button type="button" class="simple-alert-viewall" data-el="view-all">View all</button>`;
    const viewAll = this.el.alertBar.querySelector('[data-el="view-all"]');
    if (viewAll) viewAll.addEventListener('click', () => this.onToggleView());
  }
}
