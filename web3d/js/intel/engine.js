/**
 * Autonomous Decision Engine.
 *
 * Sits ON TOP of the verified irrigation controller (logic/irrigation.js,
 * identical to the MATLAB / VHDL / SystemC law). It never replaces it:
 *
 *   advisory   - the verified 30/40 % law drives the pump; the engine only
 *                recommends and explains.
 *   supervised - (default) the verified law drives the pump, and the engine may
 *                only make the command SAFER: it can suspend irrigation
 *                (heavy rain on wet-enough soil, waterlogging), never force ON.
 *   autonomous - crop-specific thresholds of each field drive one valve per
 *                field; the pump runs while at least one valve is open. The
 *                same safety rules apply.
 *
 * In every mode a lost/invalid frame keeps the verified controller's
 * behaviour (hold, or fail-safe OFF after the watchdog).
 *
 * Every evaluation returns the rule trace: which rule fired, with which
 * values, and why - so the dashboard can show WHAT was decided and WHY.
 */

export const ENGINE_MODES = {
  advisory: 'Advisory - verified law drives the pump',
  supervised: 'Supervised - verified law + safety overrides',
  autonomous: 'Autonomous - crop-specific control per field',
};

export const HEAT_BOOST = 5; // % added to the dry threshold during heat stress (autonomous)

export class DecisionEngine {
  constructor(fieldIds, mode = 'supervised') {
    this.fieldIds = fieldIds;
    this.mode = ENGINE_MODES[mode] ? mode : 'supervised';
    this.reset();
  }

  setMode(mode) {
    if (ENGINE_MODES[mode]) this.mode = mode;
    this.reset();
  }

  reset() {
    this.valves = Object.fromEntries(this.fieldIds.map((id) => [id, false]));
    this.pump = 0;
    this.overrides = 0;
    this.last = null;
  }

  /**
   * @param {object} ctx
   *   frame        telemetry row {sample, soil, temperature, humidity, received, valid}
   *   zoneId       field the frame belongs to
   *   baseline     decision of the verified controller {pump, code, action}
   *   fields       {id: {crop, cropName, dry, wet, heatLimit, soil, harvestReady}}
   *   rain         heavyRainExpected() result
   */
  evaluate(ctx) {
    const { frame, zoneId, baseline, fields, rain } = ctx;
    const field = fields[zoneId];
    const rules = [];
    const rule = (id, title, fired, detail) => rules.push({ id, title, fired, detail });
    const trustworthy = Boolean(frame && frame.received !== false && frame.valid !== false
      && Number.isFinite(frame.soil));
    const previous = this.pump;
    let headline = '';
    let code = '';
    let reason = [];

    // R1 - data safety (always the verified controller's behaviour)
    rule('R1', 'Telemetry is fresh and valid', trustworthy,
      trustworthy ? `frame #${frame.sample} accepted` : `frame #${frame ? frame.sample : '?'} lost or invalid - ${baseline.code === 'loss-failsafe' ? 'fail-safe watchdog forces OFF' : 'hold last command'}`);

    if (!trustworthy) {
      if (baseline.code === 'loss-failsafe') {
        this.fieldIds.forEach((id) => { this.valves[id] = false; });
        this.pump = 0;
      } else if (this.mode !== 'autonomous') {
        this.pump = baseline.pump;
      }
      headline = baseline.code === 'loss-failsafe' ? 'Pump OFF - fail-safe after lost frames' : 'Holding last command - no fresh telemetry';
      code = baseline.code;
      reason = ['Acting on missing or invalid data is unsafe, so the last valid command is kept (or the fail-safe switches OFF).'];
      return this.finish({ rules, headline, code, reason, previous, zoneId, field, baseline, overridden: false });
    }

    const soil = frame.soil;
    const t = frame.temperature;
    const heat = Number.isFinite(t) && t > field.heatLimit;
    const dryEff = this.mode === 'autonomous' && heat ? field.dry + HEAT_BOOST : field.dry;
    const wet = field.wet;
    const wetEnough = soil >= field.dry;
    const rainSuspend = rain.yes && wetEnough;
    const waterlogged = soil > wet + 15;

    rule('R2', `Soil already wet (> ${wet} % for ${field.cropName})`, soil > wet,
      `field ${zoneId}: ${soil.toFixed(1)} %`);
    rule('R3', 'Heavy rain detected/forecast AND soil sufficiently wet', rainSuspend,
      rain.yes
        ? `${rain.mm.toFixed(0)} mm (${rain.source}); soil ${soil.toFixed(1)} % ${wetEnough ? '≥' : '<'} ${field.dry} %`
        : 'no heavy rain recorded or forecast');
    rule('R4', `Heat stress (> ${field.heatLimit} °C)`, heat,
      Number.isFinite(t) ? `air ${t.toFixed(1)} °C${heat && this.mode === 'autonomous' ? ` - dry threshold raised to ${dryEff} %` : ''}` : 'no temperature');
    rule('R5', `Soil below the ${field.cropName} threshold (< ${dryEff} %)`, soil < dryEff,
      `field ${zoneId}: ${soil.toFixed(1)} %`);
    rule('R6', 'Crop maturity criteria met', Boolean(field.harvestReady),
      field.harvestReady ? `field ${zoneId} marked READY FOR HARVEST` : 'maturity evidence not complete');

    // Recommendation for the field of this frame (crop-specific hysteresis).
    let recommendOpen = this.valves[zoneId];
    let fieldReason = '';
    if (waterlogged || soil > wet) {
      recommendOpen = false;
      fieldReason = `soil ${soil.toFixed(1)} % is above ${wet} % - keep the pump OFF`;
    } else if (rainSuspend) {
      recommendOpen = false;
      fieldReason = `heavy rain (${rain.mm.toFixed(0)} mm) is expected and the soil is already ≥ ${field.dry} % - irrigation suspended`;
    } else if (soil < dryEff) {
      recommendOpen = true;
      fieldReason = `soil ${soil.toFixed(1)} % < ${dryEff} %${heat && this.mode === 'autonomous' ? ' (heat-adjusted)' : ''} and irrigation is safe - irrigate`;
    } else {
      fieldReason = `soil ${soil.toFixed(1)} % is inside ${dryEff}–${wet} % - keep the previous state`;
    }

    let overridden = false;
    if (this.mode === 'autonomous') {
      this.valves[zoneId] = recommendOpen;
      if (rain.yes) {
        // Suspension applies to every field whose last reading is wet enough.
        this.fieldIds.forEach((id) => {
          const other = fields[id];
          if (id !== zoneId && Number.isFinite(other.soil) && other.soil >= other.dry) this.valves[id] = false;
        });
      }
      this.pump = Object.values(this.valves).some(Boolean) ? 1 : 0;
      const open = this.fieldIds.filter((id) => this.valves[id]);
      headline = this.pump
        ? `Pump ON - irrigating field${open.length > 1 ? 's' : ''} ${open.join(', ')}`
        : 'Pump OFF - no field needs water';
      code = rainSuspend ? 'rain-suspend' : (soil > wet ? 'wet' : (soil < dryEff ? 'dry' : 'band'));
      reason = [`Field ${zoneId} (${field.cropName}): ${fieldReason}.`];
      if (open.length && !open.includes(zoneId)) reason.push(`Pump stays ON for field(s) ${open.join(', ')} from their own last readings.`);
    } else {
      this.fieldIds.forEach((id) => { this.valves[id] = Boolean(baseline.pump); });
      let pump = baseline.pump;
      if (this.mode === 'supervised' && baseline.pump && (rainSuspend || waterlogged)) {
        pump = 0;
        overridden = true;
        this.overrides += 1;
        this.fieldIds.forEach((id) => { this.valves[id] = false; });
      }
      this.pump = pump;
      code = overridden ? (rainSuspend ? 'rain-suspend' : 'waterlogging') : baseline.code;
      headline = overridden
        ? 'Irrigation SUSPENDED - safety override of the verified law'
        : `Pump ${pump ? 'ON' : 'OFF'} - verified law (${baseline.action})`;
      reason = [overridden
        ? `The verified law asked for ON, but ${fieldReason}.`
        : `Verified 30/40 % law: ${baseline.action}.`];
      if (this.mode === 'advisory' || !overridden) {
        reason.push(`Engine recommendation for field ${zoneId} (${field.cropName}): ${recommendOpen ? 'irrigate' : 'no irrigation'} - ${fieldReason}.`);
      }
    }
    if (heat) {
      reason.push(this.mode === 'autonomous'
        ? `Heat stress: irrigation starts earlier (dry threshold ${field.dry} → ${dryEff} %).`
        : `Heat stress at ${t.toFixed(1)} °C - consider irrigating earlier (autonomous mode raises the dry threshold by ${HEAT_BOOST} %).`);
    }
    if (field.harvestReady) reason.push(`Field ${zoneId} meets its maturity criteria: READY FOR HARVEST.`);

    return this.finish({ rules, headline, code, reason, previous, zoneId, field, baseline, overridden, recommendOpen });
  }

  finish({ rules, headline, code, reason, previous, zoneId, baseline, overridden, recommendOpen = null }) {
    this.last = {
      mode: this.mode,
      pump: this.pump,
      previous,
      changed: this.pump !== previous,
      baselinePump: baseline.pump,
      valves: { ...this.valves },
      zoneId,
      headline,
      code,
      reason,
      rules,
      overridden,
      recommendOpen,
    };
    return this.last;
  }
}
