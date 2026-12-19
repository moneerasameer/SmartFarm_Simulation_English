/**
 * "العرض المباشر" - the simplified, Arabic, non-technical live-growth screen.
 *
 * Pure DOM rendering: all growth/health/control logic lives in
 * js/intel/growth-sim.js. This module only reads the field snapshots it is
 * given and renders cards/detail/alert text, and forwards user actions
 * (mode, speed, switches, harvest, plant) back through its callbacks.
 */

const $ = (id) => document.getElementById(id);

const CROP_ICON = {
  tomato: '🍅', maize: '🌽', grape: '🍇', pumpkin: '🎃', lettuce: '🥬',
  beans: '🫘', pepper: '🫑', cucumber: '🥒', sunflower: '🌻',
};
const CROP_NAME_AR = {
  tomato: 'بندورة', maize: 'ذرة', grape: 'عنب', pumpkin: 'قرع', lettuce: 'خس',
  beans: 'فاصولياء', pepper: 'فلفل', cucumber: 'خيار', sunflower: 'عباد الشمس',
};
const STATUS_AR = {
  healthy: 'سليم', attention: 'يحتاج انتباه', critical: 'حالة حرجة', ready: 'جاهز للحصاد', unknown: 'بانتظار البيانات',
};
const STAGE_AR = {
  Establishment: 'التأسيس',
  'Vegetative growth': 'نمو خضري',
  Flowering: 'إزهار',
  'Fruit development': 'تكوّن الثمار',
  'Ripening / maturity': 'نضج',
  Emergence: 'إنبات',
  'Tasselling / silking': 'تزهير السنابل',
  'Kernel fill': 'امتلاء الحبوب',
  'Milk stage / harvest window': 'طور الحليب - جاهز للحصاد',
  'Leaf development': 'نمو الأوراق',
  'Head formation': 'تكوّن الرأس',
  'Harvest-ready head': 'الرأس جاهز للحصاد',
  'Pod fill': 'امتلاء القرون',
  'Harvest window': 'نافذة الحصاد',
  'Colour change / maturity': 'تغيّر اللون - النضج',
  'Vine growth': 'نمو المتسلقات',
  'Fruiting / harvest window': 'إثمار - جاهز للحصاد',
  'Seed fill': 'امتلاء البذور',
  'Head dry-down / harvest-ready': 'جفاف الرأس - جاهز للحصاد',
  'Bud break': 'تفتّح البراعم',
  'Fruit set / berry growth': 'عقد الثمار - نمو الحبات',
  'Véraison (colour change)': 'تغيّر لون الحبوب (فيرزون)',
  'Harvest-ready': 'جاهز للحصاد',
  'Fruit sizing': 'تكبّر الثمار',
  'Rind hardening / harvest-ready': 'تصلّب القشرة - جاهز للحصاد',
};
const STRESS_AR = {
  drought: 'عطش شديد', dry: 'جفاف خفيف', waterlogging: 'غرق التربة', wet: 'رطوبة زائدة',
  heat: 'حرارة مرتفعة', cold: 'برد شديد', humid: 'رطوبة هواء عالية', 'dry-air': 'جفاف الهواء', light: 'نقص إضاءة',
};

const stageAr = (name) => STAGE_AR[name] || name;
const cropName = (key) => CROP_NAME_AR[key] || key;

function etaText(field) {
  if (!field.config.plantingDate) return '';
  if (field.harvest.status === 'ready') return 'جاهز الآن';
  const days = Math.round(field.harvest.daysRemaining);
  if (!Number.isFinite(days)) return '';
  if (days <= 0) return 'خلال ساعات';
  return `باقي ~${days} يوم`;
}

export class LiveView {
  constructor({
    onSelectField, onSetFieldMode, onSetManualStage, onSetManualControl,
    onHarvest, onPlant, onSetFarmMode, onSetSpeed, onToggleView,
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

    this.active = true; // live (simplified) mode is the default screen
    this.selected = null;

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
    this.el.viewToggle.textContent = this.active ? 'العرض الكامل' : 'العرض المبسط';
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
            <span class="live-crop-badge ${planted ? status : 'unknown'}">${planted ? STATUS_AR[status] : 'أرض فارغة'}</span>
          </div>
          <div class="live-crop-name">${cropName(field.config.crop)} · ${field.name}</div>
          <div class="live-crop-stage">${planted ? stageAr(field.stage.name) : 'بانتظار الزراعة'}</div>
          ${planted ? `<div class="live-progress"><i style="width:${pct}%"></i></div><div class="live-crop-eta">${etaText(field)}</div>` : ''}
        </div>`;
    });
    html += '</div>';
    this.el.rightLive.innerHTML = html;
    this.el.rightLive.querySelectorAll('[data-field]').forEach((card) => {
      card.addEventListener('click', () => {
        this.selected = card.dataset.field;
        this.onSelectField(this.selected);
      });
    });
  }

  renderDetail(field) {
    if (!field) { this.el.leftLive.innerHTML = ''; return; }
    const s = field.simState;
    const planted = Boolean(field.config.plantingDate);
    if (!planted) {
      this.el.leftLive.innerHTML = `
        <div class="live-detail-title">${CROP_ICON[field.config.crop] || '🌱'} ${field.name}</div>
        <div class="live-detail-sub">أرض فارغة بانتظار الزراعة - جاهزة لزراعة ${cropName(field.config.crop)}.</div>
        <button type="button" class="btn btn-primary full" data-el="plant-btn">🌱 ازرع الآن</button>
      `;
      this.el.leftLive.querySelector('[data-el="plant-btn"]').addEventListener('click', () => this.onPlant(field.id));
      return;
    }

    const mode = s ? s.mode : 'auto';
    const pct = field.stage.progress !== null && field.stage.progress !== undefined
      ? Math.round(Math.min(1, field.stage.progress) * 100) : 0;
    const stresses = field.health.stresses.map((item) => `<div class="${item.level === 'critical' ? 'critical' : ''}">• ${STRESS_AR[item.key] || item.text}</div>`).join('');
    const switches = s ? s.manualControls : { irrigation: true, ventilation: true, lighting: true };

    this.el.leftLive.innerHTML = `
      <div>
        <div class="live-detail-title">${CROP_ICON[field.config.crop] || '🌱'} ${cropName(field.config.crop)} · ${field.name}</div>
        <div class="live-detail-sub">${stageAr(field.stage.name)} · ${STATUS_AR[field.health.status]}${field.irrigating ? ' · 💧 جاري الري' : ''}</div>
      </div>

      <div class="live-progress" style="height:10px;"><i style="width:${pct}%"></i></div>
      <div class="live-crop-eta">${etaText(field)} · دورة رقم ${s ? s.cycles + 1 : 1}</div>

      <div class="live-harvest-banner${field.harvest.status === 'ready' ? ' show' : ''}">
        <span>🎉 ${cropName(field.config.crop)} جاهز للحصاد!</span>
      </div>
      <button type="button" class="btn btn-primary full" data-el="harvest-btn">🌾 حصاد الآن</button>

      <div class="seg-group" style="align-self:flex-start;">
        <button type="button" class="seg${mode === 'auto' ? ' active' : ''}" data-field-mode="auto">تلقائي</button>
        <button type="button" class="seg${mode === 'manual' ? ' active' : ''}" data-field-mode="manual">يدوي</button>
      </div>

      ${mode === 'manual' ? `
        <div>
          <label style="font-size:11.5px;color:var(--text-dim);">مرحلة النمو</label>
          <input type="range" class="live-stage-slider" data-el="stage-slider"
            min="0" max="${field.profile.stages.length - 1}" step="1" value="${s.manualStageIndex}" />
        </div>
        <div class="live-switch-row">
          <label>ري</label>
          <button type="button" class="live-switch${switches.irrigation ? ' on' : ''}" data-switch="irrigation"></button>
        </div>
        <div class="live-switch-row">
          <label>تهوية</label>
          <button type="button" class="live-switch${switches.ventilation ? ' on' : ''}" data-switch="ventilation"></button>
        </div>
        <div class="live-switch-row">
          <label>إضاءة</label>
          <button type="button" class="live-switch${switches.lighting ? ' on' : ''}" data-switch="lighting"></button>
        </div>
      ` : ''}

      ${stresses ? `<div class="live-detail-stress">${stresses}</div>` : ''}
    `;

    this.el.leftLive.querySelector('[data-el="harvest-btn"]').addEventListener('click', () => this.onHarvest(field.id));
    this.el.leftLive.querySelectorAll('[data-field-mode]').forEach((btn) => {
      btn.addEventListener('click', () => this.onSetFieldMode(field.id, btn.dataset.fieldMode));
    });
    const slider = this.el.leftLive.querySelector('[data-el="stage-slider"]');
    if (slider) slider.addEventListener('input', () => this.onSetManualStage(field.id, Number(slider.value)));
    this.el.leftLive.querySelectorAll('[data-switch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.switch;
        const next = !btn.classList.contains('on');
        btn.classList.toggle('on', next);
        this.onSetManualControl(field.id, key, next);
      });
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
    let text = 'كل المحاصيل بخير.';
    if (critical) {
      tone = 'bad'; icon = '⚠️';
      const reason = critical.health.stresses[0] ? STRESS_AR[critical.health.stresses[0].key] || '' : '';
      text = `${cropName(critical.config.crop)} في ${critical.name} بحالة حرجة${reason ? ` - ${reason}` : ''}.`;
    } else if (ready) {
      tone = 'ok'; icon = '✅';
      text = `${cropName(ready.config.crop)} في ${ready.name} جاهز للحصاد.`;
    } else if (irrigating) {
      tone = 'ok'; icon = '💧';
      text = `${cropName(irrigating.config.crop)} عطشان، بدأ الري في ${irrigating.name}.`;
    } else if (attention) {
      tone = 'warn'; icon = '🟡';
      text = `${cropName(attention.config.crop)} في ${attention.name} يحتاج انتباه.`;
    }
    this.el.alertBar.className = tone;
    this.el.alertBar.innerHTML = `<span class="live-alert-icon">${icon}</span><span>${text}</span>`;
  }

  renderFarmStatus(fields) {
    const planted = fields.filter((f) => f.config.plantingDate);
    const bad = planted.filter((f) => f.health.status === 'critical').length;
    const warn = planted.filter((f) => f.health.status === 'attention').length;
    let text = 'المزرعة بخير';
    let cls = 'chip-ok';
    if (bad) { text = `${bad} حقل بحالة حرجة`; cls = 'chip-bad'; } else if (warn) { text = `${warn} حقل يحتاج انتباه`; cls = 'chip-warn'; }
    this.el.farmStatus.textContent = text;
    this.el.farmStatus.className = `chip ${cls}`;
  }
}
