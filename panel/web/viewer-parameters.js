(() => {
  "use strict";

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const curves = [t => t, t => 1 - (1 - t) ** 2, t => t ** 2, t => t * t * (3 - 2 * t)];
  const loopCurves = [
    t => t,
    t => .5 + .5 * Math.sin(t * 2 * Math.PI),
    null,
    t => 1 - Math.abs(2 * t - 1),
    t => 1 - t,
    t => Math.abs(2 * t - 1),
  ];
  const randomLoopInterval = 500;
  const field = (item, modern, legacy = modern.toLowerCase()) => item?.[modern] ?? item?.[legacy];
  const enabled = value => ![false, 0, "false", "0"].includes(value);
  function numberOr(value, fallback) {
    const number = Number(value);
    return value != null && value !== "" && Number.isFinite(number) ? number : fallback;
  }

  function createMotionTimers() {
    const idleTimers = new Map();
    let tickTimer, resetCubismIdle;

    function cancelIdle() {
      for (const timer of idleTimers.values()) clearTimeout(timer);
      idleTimers.clear();
      resetCubismIdle = undefined;
    }
    function cancelTicks() {
      clearTimeout(tickTimer);
      tickTimer = undefined;
    }

    return {
      cancelIdle, cancelTicks,
      resetIdleProgress() { resetCubismIdle?.(); },
      scheduleTicks(events, canPlay, fire) {
        cancelTicks();
        if (!events?.length) return;
        const start = performance.now();
        let minute = 0;
        function plan() {
          const next = Math.min(...events.map(({ minutes }) => (Math.floor(minute / minutes) + 1) * minutes));
          tickTimer = setTimeout(() => {
            minute = Math.floor((performance.now() - start) / 60000);
            plan();
            if (minute < next || !canPlay()) return;
            const groups = events.filter(({ minutes }) => minute % minutes === 0).map(({ group }) => group);
            if (groups.length) fire(groups);
          }, Math.max(1, start + next * 60000 - performance.now()));
        }
        plan();
      },
      scheduleIdle(events, canPlay, fire) {
        cancelIdle();
        for (const event of events) {
          if (event.intervalGate) {
            const second = 1000;
            const intervalSeconds = () => event.min / second +
              Math.floor(Math.random() * ((event.max - event.min) / second + 1));
            let quietSeconds = 0, repeatSeconds = 0, repeatAfter = intervalSeconds();
            let nextCheck = performance.now() + second;
            function resetProgress() { quietSeconds = repeatSeconds = 0; }
            resetCubismIdle = resetProgress;
            function check() {
              const now = performance.now();
              nextCheck += Math.max(1, Math.floor((now - nextCheck) / second) + 1) * second;
              idleTimers.set(event.group, setTimeout(check, Math.max(1, nextCheck - now)));
              if (!canPlay()) {
                resetProgress();
                return;
              }
              // Count only eligible one-second checks toward the selected repeat interval.
              if (++quietSeconds < event.after / second || ++repeatSeconds < repeatAfter) return;
              repeatSeconds = 0;
              repeatAfter = intervalSeconds();
              fire(event.group);
            }
            idleTimers.set(event.group, setTimeout(check, second));
            continue;
          }
          const interval = () => event.min + Math.random() * (event.max - event.min);
          function advance() {
            const idle = canPlay();
            const wait = idle ? interval() : Math.min(1000, event.min);
            idleTimers.set(event.group, setTimeout(advance, wait));
            if (idle) fire(event.group);
          }
          idleTimers.set(event.group, setTimeout(advance, event.after));
        }
      },
    };
  }

  function attach(model, playGroup, variables = new Map(), loopConfig, trackingConfig, blinkOptions, lipOptions, naturalMovement, valueControllers,
      parameterOperands = []) {
    const internal = model.internalModel;
    const core = internal.coreModel;
    const modern = typeof core.getParameterCount === "function";
    const legacyContext = modern ? undefined : core.getModelContext?.();
    const legacyParameters = new Map();
    // The bundled Cubism 2 model exposes parameter ranges through its context.
    legacyContext?._$pb?.forEach((parameter, index) => {
      if (parameter?.id) legacyParameters.set(parameter.id, index);
    });
    const overrides = new Map();
    const partOverrides = new Map();
    const dragging = new Map();
    const dragEnabled = new Map(), dragLocked = new Map();
    const armed = new Map();
    const hitEnabled = new Map();
    const physics = internal.physics, sdkEyeBlink = internal.eyeBlink;
    const timers = createMotionTimers();
    let held = [];
    let naturalMovementHook = false;

    model.internalModel.motionManager.on("destroy", () => {
      timers.cancelIdle();
      timers.cancelTicks();
    });

    function parameter(id) {
      if (!id) return;
      const index = modern ? core.getParameterIndex(id)
        : legacyContext ? legacyParameters.get(id) : core.getParamIndex(id);
      if (!Number.isInteger(index) || index < 0) return;
      if (modern && index >= core.getParameterCount()) return;
      if (!modern && !legacyContext && index >= core.getParamCount()) return;
      const min = modern ? core.getParameterMinimumValue(index) : (legacyContext || core).getParamMin(index);
      const max = modern ? core.getParameterMaximumValue(index) : (legacyContext || core).getParamMax(index);
      if (Number.isFinite(min) && Number.isFinite(max)) return { index, min, max };
    }

    const read = index => modern ? core.getParameterValueByIndex(index) : core.getParamFloat(index);
    const sampledIndexes = new Set();
    for (const operand of parameterOperands) {
      const param = parameter(operand);
      if (param) sampledIndexes.add(param.index);
    }
    const composedValues = new Map();
    const dragKey = value => String(value ?? "").trim().toLowerCase();
    const setting = (settings, item, fallback) =>
      settings.get(dragKey(item.name)) ?? settings.get(dragKey(item.id)) ?? settings.get("") ?? fallback;
    const canHit = area => !area || setting(hitEnabled, area, true);
    const canDrag = item => canHit(item.area) && setting(dragEnabled, item, item.enabled !== false);
    const isLocked = item => setting(dragLocked, item, item.lock);
    const write = (index, value) => {
      if (modern) core.setParameterValueByIndex(index, value);
      else core.setParamFloat(index, value);
    };
    const blinkConfig = blinkOptions?.config;
    const shortestBlinkInterval = Math.max(0, numberOr(field(blinkConfig, "MinInterval", "min_interval"), 500));
    const longestBlinkInterval = Math.max(shortestBlinkInterval,
      numberOr(field(blinkConfig, "MaxInterval", "max_interval"), 6000));
    function normalizedTracks(options, defaultBlend) {
      const rows = options?.items?.length ? options.items
        : (options?.ids ?? []).map(Id => ({ Id, Min: 0, Max: 1, BlendMode: defaultBlend }));
      return rows.flatMap(item => {
        const track = parameter(field(item, "Parameter") ?? field(item, "Id"));
        if (!track || !enabled(field(item, "Enabled"))) return [];
        const min = clamp(numberOr(field(item, "Min"), track.min), track.min, track.max);
        const max = clamp(numberOr(field(item, "Max"), track.max), min, track.max);
        return [{ ...track, min, max,
          inverted: enabled(field(item, "Inverted") ?? field(item, "Reverse") ?? false),
          blend: numberOr(field(item, "BlendMode", "blend_mode"), 0),
          weight: clamp(numberOr(field(item, "Weight"), 1), 0, 1) }];
      });
    }
    function applyNormalizedTracks(tracks, amount) {
      for (const { index, min, max, inverted, blend, weight } of tracks) {
        const target = min + (max - min) * (inverted ? 1 - amount : amount);
        const current = read(index);
        const value = blend === 2 ? current * (1 + (target - 1) * weight)
          : blend === 1 ? current + target * weight : current + (target - current) * weight;
        write(index, value);
      }
    }
    const blinkTracks = normalizedTracks(blinkOptions, 2);
    const lipTracks = normalizedTracks(lipOptions, 0);
    const lipGain = clamp(numberOr(field(lipOptions?.config, "Gain"), 5), 0, 100);
    const lipSmoothing = Math.max(0, numberOr(field(lipOptions?.config, "SmoothTime", "smooth_time"), 0));
    let lipLevel = 0, lipVelocity = 0, lipSampleTime;
    let blinkEnabled = blinkConfig == null || enabled(field(blinkConfig, "Enabled") ?? false);
    let forceBlink = false, nextBlink;
    const blinkInterval = () => shortestBlinkInterval + Math.random() * (longestBlinkInterval - shortestBlinkInterval);
    function updateBlink() {
      if (!blinkEnabled || (!forceBlink && blinkOptions.blocked?.())) {
        nextBlink = undefined;
        return;
      }
      const now = performance.now();
      nextBlink ??= now + blinkInterval();
      const duration = 160;
      if (now >= nextBlink + duration) nextBlink = now + blinkInterval();
      const progress = Math.max(0, (now - nextBlink) / duration);
      const open = 1 - Math.sin(Math.PI * progress) ** 2;
      applyNormalizedTracks(blinkTracks, open);
    }
    if (blinkOptions) internal.eyeBlink = undefined;
    const loopRows = Array.isArray(loopConfig) ? loopConfig : field(loopConfig, "Items");
    const loops = (Array.isArray(loopRows) ? loopRows : []).slice(0, 128).flatMap(item => {
      const duration = numberOr(field(item, "Duration"), 0);
      const type = numberOr(field(item, "Type"), 0);
      const weight = clamp(numberOr(field(item, "Weight"), 1), 0, 1);
      if (!weight || !Number.isInteger(type) || type < 0 || type >= loopCurves.length ||
          (type !== 2 && duration < 1)) return [];
      const source = field(item, "Ids") ?? field(item, "Id");
      const ids = (Array.isArray(source) ? source : typeof source === "string" ? source.split(",") : [])
        .slice(0, 64).filter(id => typeof id === "string").map(id => id.trim()).filter(Boolean);
      const tracks = [...new Set(ids)].flatMap(id => {
        const track = parameter(id);
        if (!track) return [];
        const min = numberOr(field(item, "MinValue", "min_value"), track.min);
        const max = numberOr(field(item, "MaxValue", "max_value"), track.max);
        return Number.isFinite(min) && Number.isFinite(max) ? [{ ...track, first: min, last: max }] : [];
      });
      if (!tracks.length) return [];
      const interval = type !== 1 && type !== 2;
      const low = interval ? Math.max(0, numberOr(field(item, "MinInterval", "min_interval"), 0)) : 0;
      const high = interval ? Math.max(low, numberOr(field(item, "MaxInterval", "max_interval"), low)) : 0;
      return [{ ids, tracks, name: field(item, "Name"), type, duration, low, high,
        blend: numberOr(field(item, "BlendMode", "blend_mode"), 0), weight,
        sync: enabled(field(item, "TimeSync", "time_sync") ?? false),
        enabled: enabled(field(loopConfig, "Enabled")) && enabled(field(item, "Enabled")) }];
    });

    let loopClockStart;
    const noiseSample = () => (Math.random() + Math.random()) / 2;
    function loopProgress(loop, now) {
      const { low, high, duration, type } = loop;
      const modelAge = now - loopClockStart;
      // Sine and random advance with the model clock even while their output is disabled.
      if (type === 1) return loopCurves[1]((modelAge % duration) / duration);
      if (type === 2) {
        const position = modelAge / randomLoopInterval;
        const segment = Math.floor(position);
        if (segment !== loop.randomSegment) {
          loop.randomFrom = loop.randomSegment === segment - 1 ? loop.randomTo : noiseSample();
          loop.randomTo = noiseSample();
          loop.randomSegment = segment;
        }
        const weight = curves[3](position - segment);
        return loop.randomFrom + (loop.randomTo - loop.randomFrom) * weight;
      }
      if (loop.started === undefined) {
        loop.period = duration + low + (high === low ? 0 : Math.random() * (high - low));
        loop.started = high === 0 ? loopClockStart : now;
        if (loop.sync) loop.started = now - Date.now() % loop.period;
      }
      let elapsed = now - loop.started;
      if (high !== low && elapsed >= loop.period) {
        loop.started += loop.period;
        loop.period = duration + low + Math.random() * (high - low);
        if (now - loop.started >= loop.period) loop.started = now;
        elapsed = now - loop.started;
      }
      return loopCurves[type](Math.min(1, (elapsed % loop.period) / duration));
    }

    function applyParameterLoops() {
      const now = performance.now();
      loopClockStart ??= now;
      for (const loop of loops) {
        if (!loop.enabled) {
          // Elapsed time carries fixed periods forward. Variable periods still choose each next interval.
          if (loop.started !== undefined && loop.high > loop.low) loopProgress(loop, now);
          continue;
        }
        const { blend, weight } = loop;
        const progress = loopProgress(loop, now);
        for (const track of loop.tracks) {
          const value = track.first * (1 - progress) + track.last * progress;
          const base = read(track.index);
          const target = blend === 1 ? base + value : blend === 2 ? base * value : value;
          write(track.index, clamp(base * (1 - weight) + target * weight, track.min, track.max));
        }
      }
    }
    function partIndex(id) {
      if (modern) {
        const count = core.getPartCount();
        const index = core.getPartIndex(id);
        return index >= 0 && index < count ? index : -1;
      }
      return core.getPartsDataIndex(globalThis.PartsDataID.getID(id));
    }
    const writePart = (index, value) => {
      if (modern) core.setPartOpacityByIndex(index, value);
      else core.setPartsOpacity(index, value);
    };
    const readPart = index => modern ? core.getPartOpacityByIndex(index) : core.getPartsOpacity(index);

    function authoredValues(configuration, target, hasPresets = false) {
      const items = field(configuration, "Items");
      const values = new Map(), controls = [];
      if (!enabled(field(configuration, "Enabled")) || !Array.isArray(items)) return { values, controls };
      for (const item of items) {
        const configured = numberOr(field(item, "Value"), undefined);
        const ids = field(item, "Ids");
        if (!Array.isArray(ids) || !enabled(field(item, "Enabled"))) continue;
        const tracks = ids.map(id => typeof id === "string" && id.trim() && target(id.trim())).filter(Boolean);
        if (!tracks.length) continue;
        const { min, max } = tracks[0];
        const presets = hasPresets && field(item, "KeyValues", "key_values");
        const choices = (Array.isArray(presets) ? presets : []).flatMap(preset => {
          const value = numberOr(field(preset, "Value"), undefined);
          return Number.isFinite(value) ? [{ value, label: String(field(preset, "Key") ?? "").trim() }] : [];
        });
        let chosen = Math.max(0, choices.findIndex(choice => choice.value === configured));
        const initial = choices[chosen]?.value ?? configured;
        if (!Number.isFinite(initial)) continue;
        let current;
        function assign(value) {
          current = clamp(value, min, max);
          for (const track of tracks) values.set(track.index, clamp(value, track.min, track.max));
        }
        assign(initial);
        const label = String(field(item, "Text") ?? "").trim() || String(field(item, "Name") ?? "").trim();
        if (!label || enabled(field(item, "Hidden") ?? false)) continue;
        controls.push({ label, min, max, choices, get value() { return current; }, get chosen() { return chosen; },
          select(index) {
            if (!Number.isInteger(index) || !choices[index]) return;
            chosen = index;
            assign(choices[index].value);
          },
          setValue(value) {
            if (!choices.length && Number.isFinite(value)) assign(clamp(value, min, max));
          },
        });
      }
      return { values, controls };
    }

    const { values: parameterDefaults, controls: parameterControls } = authoredValues(valueControllers?.parameter, parameter, true);
    const { values: partDefaults, controls: partControls } = authoredValues(valueControllers?.part, id => {
      const index = partIndex(id);
      if (Number.isInteger(index) && index >= 0) return {index, min: 0, max: 1};
    });
    function unlockPart(index) {
      const restore = partOverrides.get(index)?.restore;
      if (restore !== undefined) writePart(index, restore);
      partOverrides.delete(index);
    }
    function applyDefaults() {
      for (const [index, value] of parameterDefaults) write(index, value);
      for (const [index, value] of partDefaults) writePart(index, value);
    }
    applyDefaults();

    function startOverride(entries, index, { op, duration = 0 }, value, displayed) {
      entries.set(index, { value, once: op === "set", duration,
        from: displayed ?? entries.get(index)?.current, started: performance.now() });
    }

    function applyOverrides(entries, readValue, writeValue, now) {
      for (const [index, entry] of entries) {
        const progress = entry.duration ? clamp((now - entry.started) / entry.duration, 0, 1) : 1;
        if (progress < 1) {
          entry.from ??= readValue(index);
          const weight = (1 - Math.cos(progress * Math.PI)) / 2;
          entry.current = entry.from + (entry.value - entry.from) * weight;
        } else {
          entry.current = entry.value;
        }
        writeValue(index, entry.current);
        if (entry.once && progress === 1) entries.delete(index);
      }
    }

    const dragValue = (entry, base) => entry.fixedValue ??
      (entry.type === 2 ? base + (entry.value - base) * entry.weight : entry.value);

    function updateDrag(entry, amount) {
      if (!canDrag(entry)) return;
      entry.value = clamp(amount, entry.min, entry.max);
      const limit = entry.value === entry.min ? entry.minMotion : entry.value === entry.max ? entry.maxMotion : null;
      const triggered = limit && limit !== entry.limit;
      entry.limit = limit;
      if (triggered) return limit;
    }

    function applyDrags(lowPriority) {
      if (!dragging.size) return;
      const now = performance.now();
      const reached = new Set();
      for (const [index, entry] of dragging) {
        if (entry.lowPriority !== lowPriority) continue;
        if (entry.type === 2 && held.includes(entry)) {
          const group = updateDrag(entry, entry.origin + (now - entry.pressedAt) * entry.factor / 1000);
          if (group) reached.add(group);
        }
        const base = read(index);
        let value = dragValue(entry, base);
        if (entry.releasedAt !== undefined) {
          const progress = (now - entry.releasedAt) / entry.release;
          if (progress >= 1) {
            dragging.delete(index);
            continue;
          }
          value = entry.releaseValue + (base - entry.releaseValue) * (curves[entry.releaseType] ?? curves[0])(progress);
        }
        entry.displayedValue = value;
        entry.lastRenderedValue = entry.value;
        write(index, value);
      }
      for (const group of reached) queueMicrotask(() => playGroup(group));
    }

    const breath = naturalMovement && parameter(modern ? "ParamBreath" : "PARAM_BREATH");
    const extraTracks = !naturalMovement ? [] : [
      [modern ? "ParamAngleX" : "PARAM_ANGLE_X", 7.5, 6.5345],
      [modern ? "ParamAngleY" : "PARAM_ANGLE_Y", 4, 3.5345],
      [modern ? "ParamAngleZ" : "PARAM_ANGLE_Z", 5, 5.5345],
      [modern ? "ParamBodyAngleX" : "PARAM_BODY_ANGLE_X", 2, 15.5345],
    ].flatMap(([id, amplitude, cycle]) => {
      const param = parameter(id);
      return param ? [{ ...param, amplitude, cycle }] : [];
    });
    let breathing = naturalMovement?.breathing;
    let extraMotion = naturalMovement?.extraMotion;

    function writeBeforePhysics() {
      if (naturalMovementHook || typeof internal.updateNaturalMovements !== "function") return;
      naturalMovementHook = true;
      const updateNaturalMovements = internal.updateNaturalMovements;
      internal.updateNaturalMovements = function (delta, elapsed) {
        if (naturalMovement) {
          const phase = elapsed * Math.PI / 500;
          if (extraMotion) for (const { index, min, max, amplitude, cycle } of extraTracks) {
            write(index, clamp(read(index) + amplitude * Math.sin(phase / cycle), min, max));
          }
          if (breath && breathing) {
            write(breath.index, clamp(.5 + .5 * Math.sin(phase / 3.2345), breath.min, breath.max));
          }
        } else {
          updateNaturalMovements.call(this, delta, elapsed);
        }
        if (dragging.size) applyDrags(true);
      };
    }
    if (naturalMovement) writeBeforePhysics();

    model.internalModel.on("beforeModelUpdate", () => {
      if (blinkTracks.length) updateBlink();
      if (loops.length) applyParameterLoops();
      if (overrides.size || partOverrides.size) {
        const now = performance.now();
        applyOverrides(overrides, read, write, now);
        applyOverrides(partOverrides, readPart, writePart, now);
      }
      // ViewerEX applies authored fixed values after motion commands for the same IDs.
      if (parameterDefaults.size || partDefaults.size) applyDefaults();
      applyDrags(false);
      // The SDK restores saved base parameters after rendering. Preserve the composed pose for event operands.
      for (const index of sampledIndexes) composedValues.set(index, read(index));
    });

    function release(entry) {
      if (entry.release && (entry.fixedValue !== undefined || entry.value !== entry.origin)) {
        entry.releaseValue = entry.displayedValue ?? entry.value;
        entry.releasedAt = performance.now();
        entry.fixedValue = undefined;
      } else dragging.delete(entry.index);
    }

    function finishEntries(ending, canceled) {
      const groups = new Set();
      const now = performance.now();
      for (const entry of ending) {
        if (entry.type === 2) {
          const group = updateDrag(entry, entry.origin + (now - entry.pressedAt) * entry.factor / 1000);
          if (group && !canceled) groups.add(group);
        }
        if (entry.lastRenderedValue !== entry.value) entry.displayedValue = dragValue(entry, read(entry.index));
        if (!canceled && entry.value < entry.max && entry.end) groups.add(entry.end);
      }
      const finalValues = new Map(ending.map(entry => [entry.id, entry.displayedValue ?? entry.value]));
      for (const group of groups) playGroup(group, finalValues);
      for (const entry of ending) {
        if (!canceled && canDrag(entry) && isLocked(entry)) {
          entry.fixedValue = entry.displayedValue ?? entry.value;
        } else release(entry);
      }
    }

    function dragCommand({ op, name, parameter: id }, definitions = []) {
      const key = dragKey(name);
      if (op === "begin") {
        for (const item of definitions) armed.set(dragKey(item.id), item);
        return;
      }
      if (op === "end") {
        const matches = item => (!key || [item.name, item.id].some(value => dragKey(value) === key)) &&
          (!id || dragKey(item.id) === dragKey(id));
        for (const [entryId, item] of armed) if (matches(item)) armed.delete(entryId);
        const ending = held.filter(matches);
        held = held.filter(item => !matches(item));
        finishEntries(ending, false);
        return;
      }
      const availability = op === "enable" || op === "disable";
      const settings = availability ? dragEnabled : dragLocked;
      if (!key) settings.clear();
      settings.set(key, op === "enable" || op === "lock");
      for (const entry of dragging.values()) {
        if (key && key !== dragKey(entry.name) && key !== dragKey(entry.id)) continue;
        if (op === "lock" && entry.releasedAt !== undefined) {
          entry.fixedValue = entry.displayedValue ?? entry.value;
          entry.releasedAt = undefined;
        } else if (!held.includes(entry) && (op === "unlock" || op === "disable")) {
          release(entry);
        }
      }
    }

    const state = {
      variables,
      previous: new Map(),
      motionEnabled: new Map(),
      mouseTracking: trackingConfig == null || enabled(field(trackingConfig, "Enabled") ?? false),
      readParameter(id) {
        const param = parameter(id);
        if (!param) return undefined;
        const entry = dragging.get(param.index);
        const override = overrides.get(param.index);
        const locked = override?.duration ? override.current ?? override.from : override?.value;
        return entry?.displayedValue ?? entry?.value ?? parameterDefaults.get(param.index) ?? locked ??
          composedValues.get(param.index) ?? read(param.index);
      },
    };
    const trackingItems = field(trackingConfig, "Items");
    const trackingRows = Array.isArray(trackingItems) ? trackingItems : [];
    const tracking = trackingRows.flatMap(item => {
      const track = parameter(field(item, "Id"));
      if (!track || !enabled(field(item, "Enabled"))) return [];
      const input = Number(field(item, "Input") ?? 0);
      if (![0, 1, 2].includes(input)) return [];
      const min = clamp(numberOr(field(item, "Min"), track.min), track.min, track.max);
      const max = clamp(numberOr(field(item, "Max"), track.max), min, track.max);
      const defaultValue = modern ? core.getParameterDefaultValue?.(track.index)
        : legacyContext?._$pb?.[track.index]?.defaultValue;
      const neutral = clamp(numberOr(field(item, "DefaultValue", "default_value"),
        numberOr(defaultValue, read(track.index))), min, max);
      return [{ ...track, min, max, neutral,
        axis: input ? input - 1 : Number(field(item, "Axis") ?? 0),
        direct: input !== 0,
        inverted: enabled(field(item, "Inverted") ?? field(item, "Reverse") ?? false),
        additive: Number(field(item, "BlendMode", "blend_mode")) === 1,
        weight: clamp(numberOr(field(item, "Weight"), 1), 0, 1) }];
    });
    const usesDefaultGaze = !trackingRows.length;
    const usesSdkSmoothing = usesDefaultGaze && trackingConfig == null;
    const smoothTime = Math.max(0, numberOr(field(trackingConfig, "SmoothTime", "smooth_time"), .15));
    const smoothGaze = !usesSdkSmoothing && (usesDefaultGaze || tracking.some(item => !item.direct));
    const directGaze = tracking.some(item => item.direct);
    let gazeX = 0, gazeY = 0, previousTime;
    let lastTargetX = 0, lastTargetY = 0;
    if (typeof internal.updateFocus === "function") {
      const updateFocus = internal.updateFocus;
      internal.updateFocus = function () {
        if (!state.mouseTracking) {
          gazeX = gazeY = lastTargetX = lastTargetY = 0;
          previousTime = undefined;
          return;
        }
        if (usesSdkSmoothing) return updateFocus.call(this);
        const focus = this.focusController;
        const { targetX, targetY } = focus;
        lastTargetX = targetX;
        lastTargetY = targetY;
        if (smoothGaze) {
          const now = performance.now();
          const seconds = previousTime === undefined ? 1 / 60 : (now - previousTime) / 1000;
          previousTime = now;
          const step = smoothTime ? -Math.expm1(-seconds / smoothTime) : 1;
          gazeX += (targetX - gazeX) * step;
          gazeY += (targetY - gazeY) * step;
        }
        if (usesDefaultGaze) {
          // Reuse the runtime's default parameter mapping on both Cubism versions.
          const { x, y } = focus;
          focus.x = gazeX;
          focus.y = gazeY;
          try { return updateFocus.call(this); }
          finally { focus.x = x; focus.y = y; }
        }
        for (const item of tracking) {
          let value = item.axis === 0 ? (item.direct ? targetX : gazeX)
            : item.axis === 1 ? (item.direct ? targetY : gazeY) : 0;
          if (item.inverted) value = -value;
          const target = item.neutral + value *
            (value < 0 ? item.neutral - item.min : item.max - item.neutral);
          const current = read(item.index);
          write(item.index, item.additive ? current + target * item.weight
            : current + (target - current) * item.weight);
        }
      };
    }
    return {
      state, parameterControls, partControls,
      applyLipSync(samples) {
        if (!lipTracks.length || !lipGain || !samples?.length || state.lipSync === false ||
            (!state.forceLipSync && lipOptions.blocked?.())) {
          lipLevel = lipVelocity = 0;
          lipSampleTime = undefined;
          return 0;
        }
        let energy = 0;
        for (const sample of samples) energy += ((sample - 128) / 128) ** 2;
        const target = Math.min(1, Math.sqrt(energy / samples.length) * lipGain);
        if (lipSmoothing) {
          const now = performance.now();
          const elapsed = lipSampleTime === undefined ? 1 / 60 : (now - lipSampleTime) / 1000;
          lipSampleTime = now;
          const frequency = 2 / Math.max(.001, lipSmoothing);
          const decay = Math.exp(-frequency * elapsed);
          const offset = lipLevel - target;
          const carry = (lipVelocity + frequency * offset) * elapsed;
          const next = target + (offset + carry) * decay;
          lipVelocity = (lipVelocity - frequency * carry) * decay;
          lipLevel = clamp(next, Math.min(lipLevel, target), Math.max(lipLevel, target));
          if (lipLevel !== next) lipVelocity = 0;
        } else lipLevel = target;
        applyNormalizedTracks(lipTracks, lipLevel);
        return lipLevel;
      },
      gazePending() {
        const focus = internal.focusController;
        if (!focus || !state.mouseTracking) return false;
        const pending = (x, y) => Math.abs(focus.targetX - x) >= .01 || Math.abs(focus.targetY - y) >= .01;
        return (usesSdkSmoothing && pending(focus.x, focus.y)) ||
          (smoothGaze && pending(gazeX, gazeY)) ||
          (directGaze && pending(lastTargetX, lastTargetY));
      },
      canDrag,
      canHit,
      dragCommand,
      parameterLoopCommand({ name, enabled }) {
        const key = dragKey(name);
        for (const loop of loops) {
          if (key && dragKey(loop.name) !== key && !loop.ids.some(id => dragKey(id) === key)) continue;
          loop.enabled = enabled;
        }
      },
      takeArmed() {
        const items = [...armed.values()];
        armed.clear();
        return items;
      },
      hitCommand({ enabled, name }) {
        const key = dragKey(name);
        if (!key) hitEnabled.clear();
        hitEnabled.set(key, enabled);
      },
      controllerCommand({ name, enabled, enforce }) {
        if (name === "physics") internal.physics = enabled ? physics : undefined;
        else if (name === "auto_breath") breathing = enabled;
        else if (name === "extra_motion") extraMotion = enabled;
        else if (name === "eye_blink") {
          if (!blinkOptions) internal.eyeBlink = enabled ? sdkEyeBlink : undefined;
          blinkEnabled = enabled;
          forceBlink = enabled && enforce === true;
          blinkOptions?.override?.(forceBlink && blinkTracks.length > 0);
          nextBlink = undefined;
        } else if (name === "lip_sync") {
          state.lipSync = enabled;
          state.forceLipSync = enabled && enforce === true;
          lipOptions?.override?.(state.forceLipSync && lipTracks.length > 0);
        }
      },
      ...timers,
      partCommand({ op, id, value, duration }) {
        if (op === "unlock" && !id) {
          for (const index of partOverrides.keys()) unlockPart(index);
          return;
        }
        if (!id) return;
        const index = partIndex(id);
        if (index < 0) return;
        if (op === "unlock") unlockPart(index);
        else if (Number.isFinite(value)) {
          const restore = partOverrides.get(index)?.restore ?? readPart(index);
          startOverride(partOverrides, index, { op, duration }, clamp(value, 0, 1));
          if (op === "lock") partOverrides.get(index).restore = restore;
        }
      },
      prepareParameter(id, value) {
        const param = parameter(id);
        if (!param) return;
        const next = clamp(value, param.min, param.max);
        const override = overrides.get(param.index);
        if (override) {
          override.value = override.current = next;
          override.duration = 0;
        }
        if (!held.some(entry => entry.index === param.index)) dragging.delete(param.index);
        write(param.index, next);
      },
      command({ op, id, value, duration }) {
        if (op === "unlock" && !id) { overrides.clear(); return; }
        const param = parameter(id);
        if (!param) return;
        if (op === "unlock") overrides.delete(param.index);
        else if (Number.isFinite(value)) {
          // A direct parameter command takes ownership of the displayed value.
          const displayed = dragging.get(param.index)?.displayedValue;
          if (!held.some(entry => entry.index === param.index)) dragging.delete(param.index);
          startOverride(overrides, param.index, { op, duration }, clamp(value, param.min, param.max), displayed);
        }
      },
      start(items, extend = false) {
        if (!extend) held = [];
        const groups = new Set();
        for (const item of items) {
          if (!canDrag(item)) continue;
          const param = parameter(item.id);
          if (!param || !Number.isFinite(item.factor) || !Number.isFinite(item.weight) ||
              held.some(entry => entry.index === param.index)) continue;
          const min = Number.isFinite(item.min) ? Math.max(param.min, item.min) : param.min;
          const max = Number.isFinite(item.max) ? Math.min(param.max, item.max) : param.max;
          if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) continue;
          const previous = dragging.get(param.index);
          const current = item.type === 2 ? previous?.value : previous?.displayedValue ?? previous?.value;
          // Release motions can snap the prop with a parameter command. Start from that pose.
          const override = overrides.get(param.index);
          const origin = clamp(current ?? override?.current ?? override?.value ?? read(param.index), min, max);
          const lowPriority = Boolean(item.lowPriority && typeof internal.updateNaturalMovements === "function");
          if (lowPriority) writeBeforePhysics();
          const entry = { ...item, ...param, min, max, origin, value: origin, dragPosition: origin,
            pressedAt: performance.now(), lowPriority,
            weight: clamp(item.weight, 0, 1), release: clamp(Number.isFinite(item.release) ? item.release : 100, 0, 30000) };
          dragging.set(param.index, entry);
          held.push(entry);
          if (entry.begin) groups.add(entry.begin);
        }
        for (const group of groups) playGroup(group);
        return held.length > 0;
      },
      move(delta, strokeScale = 1) {
        const groups = new Set();
        for (const entry of held) {
          if (entry.type === 2 || !canDrag(entry)) continue;
          const movement = entry.type === 1 ? Math.abs(delta[entry.axis]) * strokeScale : delta[entry.axis];
          // Weight affects how fast the prop moves, not whether its endpoints can be reached.
          const change = movement * entry.factor * entry.weight;
          // Signed drags track displacement from the grab point, including travel past a limit.
          entry.dragPosition = (entry.type === 1 ? entry.value : entry.dragPosition) + change;
          const limit = updateDrag(entry, entry.dragPosition);
          if (limit) groups.add(limit);
        }
        for (const group of groups) playGroup(group);
      },
      finish(canceled) {
        const ending = held;
        held = [];
        finishEntries(ending, canceled);
      }
    };
  }

  window.viewerParameters = { attach, createMotionTimers };
})();
