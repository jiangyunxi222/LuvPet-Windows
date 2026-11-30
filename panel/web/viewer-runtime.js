(() => {
  "use strict";

  const bounded = (value, min, max) => Math.max(min, Math.min(max, value));
  const retimedMotions = new WeakSet();
  const modelVisibility = new WeakMap();

  function drawableVisible(model, index) {
    return modelVisibility.get(model)?.(index) ?? true;
  }

  function setMotionSpeed(motion, speed) {
    const data = motion._motionData;
    if (!data || speed === undefined || retimedMotions.has(motion)) return;
    const duration = data.duration / speed;
    if (!(duration > 0) || !Number.isFinite(duration)) return;
    // The Cubism queue keeps running on wall time, including fades. Retime
    // the curve keys and user events together in the decoded motion.
    for (const point of data.points) point.time /= speed;
    for (const event of data.events) event.fireTime /= speed;
    data.duration = duration;
    motion._loopDurationSeconds = duration;
    retimedMotions.add(motion);
  }

  function motionPose(core, motion, end) {
    const modern = motion._motionData;
    const parameters = [], parts = [];
    if (modern) {
      const parameterCount = core.getParameterCount(), partCount = core.getPartCount();
      const partOpacity = PIXI.live2d.CubismConfig?.setOpacityFromMotion;
      for (let i = 0; i < modern.curveCount; i++) {
        const curve = modern.curves.at(i);
        if (!curve.segmentCount || (curve.type !== 1 && curve.type !== 2)) continue;
        const segment = modern.segments.at(curve.baseSegmentIndex + (end ? curve.segmentCount - 1 : 0));
        const offset = end ? (segment.segmentType === 1 ? 3 : 1) : 0;
        const value = modern.points.at(segment.basePointIndex + offset).value;
        if (!Number.isFinite(value)) continue;
        if (curve.type === 2 && partOpacity) {
          const index = core.getPartIndex(curve.id);
          if (index >= 0 && index < partCount) parts.push([index, value]);
        } else {
          const index = core.getParameterIndex(curve.id);
          if (index >= 0 && index < parameterCount) parameters.push([index, value]);
        }
      }
      return () => {
        for (const [index, value] of parameters) core.setParameterValueByIndex(index, value);
        for (const [index, value] of parts) core.setPartOpacityByIndex(index, value);
      };
    }

    // Cubism 2's bundled motion reader exposes parameter and visibility tracks here.
    for (const track of motion.motions ?? []) {
      if (track._$RP !== 0 && track._$RP !== 1) continue;
      const index = core.getParamIndex(track._$4P);
      const value = track._$I0?.at(end ? -1 : 0);
      if (index >= 0 && Number.isFinite(value)) parameters.push([index, value]);
    }
    return () => {
      for (const [index, value] of parameters) core.setParamFloat(index, value);
    };
  }

  function keepEndVisible(motion) {
    if (motion._motionData) {
      const seconds = motion.getFadeOutTime();
      const curves = motion._motionData.curves;
      const fades = [];
      for (let i = 0; i < motion._motionData.curveCount; i++) {
        const curve = curves.at(i);
        if (curve.fadeOutTime > 0) {
          fades.push([curve, curve.fadeOutTime]);
          curve.fadeOutTime = 0;
        }
      }
      motion.setFadeOutTime(0);
      return () => {
        motion.setFadeOutTime(seconds);
        for (const [curve, fade] of fades) curve.fadeOutTime = fade;
      };
    }
    if (typeof motion.getFadeOut === "function") {
      const duration = motion.getFadeOut();
      motion.setFadeOut(0);
      return () => motion.setFadeOut(duration);
    }
  }

  // Rebase the running SDK queue entry so its own curve, event and blend handlers
  // continue to see the selected position. The Cubism 2 bundle uses milliseconds.
  function updateMotionProgress(manager, progress, now) {
    const queue = manager.queueManager;
    const modern = Array.isArray(queue?._motions);
    const entry = (modern ? queue._motions : queue?.motions)?.at(-1);
    if (!entry || entry.isFinished()) return;
    const motion = modern ? entry._motion : entry._$w0;
    const duration = modern ? motion?.getLoopDuration?.()
      : motion?.getLoopDurationMSec?.() ?? motion?.getDurationMSec?.();
    const start = modern ? entry.getStartTime() : entry._$z2;
    if (!(duration > 0) || !(modern ? entry.isStarted() : start >= 0)) return;
    const wallTime = performance.now();
    if (progress.entry !== entry) {
      progress.entry = entry;
      progress.from = progress.previousEntry === entry ? progress.previousPosition
        : bounded((now - start) / duration, 0, 1);
      progress.started = wallTime;
      const looping = modern ? motion.isLoop?.() : motion._$r0?.();
      progress.resume = () => {
        const end = looping ? -1 : (modern ? entry.getStartTime() : entry._$z2) + duration;
        if (modern) entry.setEndTime(end);
        else entry._$Do = end;
      };
    }
    const elapsed = progress.fade ? bounded((wallTime - progress.started) / progress.fade, 0, 1) : 1;
    const weight = (1 - Math.cos(Math.PI * elapsed)) / 2;
    const target = progress.from + (progress.target - progress.from) * weight;
    progress.position = target;
    // The final sample sits just before the SDK's completion or wrap boundary.
    const remaining = modern ? 1e-6 : .001;
    const timestamp = now - Math.min(duration * target, Math.max(0, duration - remaining));
    if (modern) {
      entry.setLastCheckEventSeconds(entry.getLastCheckEventSeconds() - start + timestamp);
      entry.setStartTime(timestamp);
      entry.setEndTime(-1);
    } else {
      entry._$z2 = timestamp;
      entry._$Do = -1;
    }
    return elapsed === 1;
  }

  function motionLayers(model, definitions) {
    const internal = model.internalModel;
    const base = internal.motionManager;
    const modern = typeof internal.coreModel.getParameterCount === "function";
    const clockScale = modern ? 1000 : 1;
    const legacyClock = modern ? undefined : window.UtSystem;
    const managers = new Map([[0, base]]);
    const expressionManagers = new Map();
    const expressionFades = new Map();
    const playing = new Map();
    const pendingFollowUps = new Map();
    const poses = new Map();
    const progressByLayer = new Map();
    const startPoses = new WeakMap();
    const endPoses = new WeakMap();
    const idleGroup = base.groups.idle;
    const effectCurves = new WeakMap();
    const modelEffects = {
      EyeBlink: { ids: "_eyeBlinkParameterIds", override: false, rebase: false },
      LipSync: { ids: "_lipSyncParameterIds", override: false, rebase: false },
    };
    let overlays = [];
    let actionActive = false, actionActivityListener, authoredBaseIdle = false;

    function hasActiveAction(includeLeave = false) {
      for (const { group } of playing.values()) {
        if (/^idle(?:#\d+)?$/i.test(group)) continue;
        if (includeLeave || !/^leave_?\d+_\d+_\d+$/i.test(group)) return true;
      }
      return false;
    }

    function updateActionActivity() {
      const active = hasActiveAction();
      if (active === actionActive) return;
      actionActive = active;
      const standby = playing.get(0);
      if (active && standby?.group === "idle") standby.leavePlayed = false;
      actionActivityListener?.(active);
    }

    function claimLeave() {
      const standby = playing.get(0);
      if (standby?.group !== "idle" || !standby.started) return true;
      if (standby.leavePlayed) return false;
      standby.leavePlayed = true;
      return true;
    }

    function hasEffectCurve(motion, name) {
      if (!motion?._motionData) return false;
      let effects = effectCurves.get(motion);
      if (!effects) {
        const { curveCount, curves } = motion._motionData;
        effects = new Set();
        for (let index = 0; index < curveCount; index++) {
          const curve = curves.at(index);
          if (curve.type === 0) effects.add(curve.id);
        }
        effectCurves.set(motion, effects);
      }
      return effects.has(name);
    }

    function authorsEffect(name) {
      if (!modern && name !== "EyeBlink") return false;
      for (const manager of managers.values()) {
        const queue = manager.queueManager;
        const entries = modern ? queue?._motions : queue?.motions;
        if (entries?.some(entry => !entry.isFinished() && (!modern || hasEffectCurve(entry._motion, name)))) return true;
      }
      return false;
    }

    function overrideMotionEffect(name, enabled) {
      const effect = modelEffects[name];
      if (enabled !== effect.override) effect.rebase = enabled;
      effect.override = enabled;
    }

    function updateOverlayOrder() {
      const layers = new Set([...managers.keys(), ...expressionManagers.keys()]);
      layers.delete(0);
      overlays = [...layers].sort((a, b) => a - b);
    }

    function stop(layer) {
      poses.delete(layer);
      playing.get(layer)?.settle(false);
      managers.get(layer)?.stopAllMotions();
    }

    function accepts(action, execution) {
      const priority = action.priority ?? 2;
      const layer = action.layer ?? 0;
      const previous = playing.get(layer);
      if (priority === 9) return true;
      if (!execution?.manual && (poses.has(layer) || previous?.execution?.holdEnd)) return false;
      return !previous || (execution && execution === previous.execution) ||
        priority > previous.priority ||
        (priority === previous.priority && previous.interruptible);
    }

    function setIdleEnabled(layer, group, enabled) {
      if (layer === 0) {
        // Disabling the authored group stops future selections. stop_mtn stops the current clip.
        if (authoredBaseIdle) return;
        base.groups.idle = enabled ? idleGroup : "";
        if (!enabled && idleGroup && base.state.currentGroup === idleGroup) stop(0);
      } else if (layer !== undefined && !enabled && playing.get(layer)?.group === group) {
        stop(layer);
      }
    }

    function startStandby(layers, canPlay, play) {
      if (!layers?.length) return;
      authoredBaseIdle = layers.some(({ layer }) => layer === 0);
      if (authoredBaseIdle) base.groups.idle = "";
      const schedule = layers.map(item => ({ ...item, next: 0 }));
      const layerAvailable = layer => !playing.has(layer) && !pendingFollowUps.has(layer) && !poses.has(layer);
      internal.on("beforeModelUpdate", () => {
        if (!canPlay()) return;
        const now = performance.now();
        for (const entry of schedule) {
          if (entry.pending || now < entry.next || !layerAvailable(entry.layer)) continue;
          entry.next = now + 500;
          entry.pending = true;
          queueMicrotask(async () => {
            try {
              if (canPlay() && layerAvailable(entry.layer)) await play(entry.group);
            } finally {
              entry.pending = false;
            }
          });
        }
      });
    }

    function attachMotionClock(manager, layer) {
      const applyOptions = (group, index, motion) => {
        const definition = definitions[group]?.[index];
        if (!definition || !motion) return;
        if (definition.viewerLoop) {
          if (modern) motion.setIsLoop?.(true);
          else motion._$aL?.(true); // Cubism 2's bundled loop setter
        }
        if (modern) setMotionSpeed(motion, definition.viewerSpeed);
        const fadeIn = modern ? definition.FadeInTime : definition.fade_in;
        const fadeOut = modern ? definition.FadeOutTime : definition.fade_out;
        if (Number.isFinite(fadeIn) && fadeIn >= 0) {
          if (modern) motion.setFadeInTime(fadeIn);
          else motion.setFadeIn(fadeIn);
        }
        if (Number.isFinite(fadeOut) && fadeOut >= 0) {
          if (modern) motion.setFadeOutTime(fadeOut);
          else motion.setFadeOut(fadeOut);
        }
      };
      manager.on("motionLoaded", applyOptions);
      for (const [group, loaded] of Object.entries(manager.motionGroups ?? {})) {
        loaded.forEach((motion, index) => applyOptions(group, index, motion));
      }
      const update = manager.updateParameters;
      function updateParameters(core, time) {
        if (!modern || (!modelEffects.EyeBlink.override && !modelEffects.LipSync.override)) {
          return update.call(manager, core, time);
        }
        const muted = [];
        try {
          for (const [name, effect] of Object.entries(modelEffects)) {
            if (!effect.override) continue;
            const rebase = new Set();
            for (const entry of manager.queueManager?._motions ?? []) {
              const motion = entry._motion;
              if (entry.isFinished() || !hasEffectCurve(motion, name)) continue;
              const ids = motion[effect.ids];
              if (!ids?.length) continue;
              muted.push({ motion, property: effect.ids, ids });
              motion[effect.ids] = [];
              if (effect.rebase) for (const id of ids) rebase.add(id);
            }
            if (rebase.size) {
              effect.rebase = false;
              // The SDK stores effect values with the previous motion parameters.
              for (const id of rebase) {
                const index = core.getParameterIndex(id);
                if (index >= 0 && index < core.getParameterCount()) {
                  core.setParameterValueByIndex(index, core.getParameterDefaultValue(index));
                }
              }
            }
          }
          return update.call(manager, core, time);
        }
        finally {
          for (const { motion, property, ids } of muted) motion[property] = ids;
        }
      }
      manager.updateParameters = function(core, time) {
        const progress = progressByLayer.get(layer);
        if (!progress) return updateParameters(core, time);
        // Sample and update on exactly the same SDK 2 clock tick. A millisecond
        // rollover between the two can complete a locked final frame.
        const previousTime = legacyClock?._$CS;
        const now = legacyClock?.getUserTimeMSec() ?? time;
        legacyClock?.setUserTimeMSec(now);
        try {
          const settled = updateMotionProgress(this, progress, now);
          const result = updateParameters(core, time);
          if (settled && progress.op === "set" && progressByLayer.get(layer) === progress) {
            progress.resume?.();
            progressByLayer.delete(layer);
          }
          return result;
        } finally {
          legacyClock?.setUserTimeMSec(previousTime);
        }
      };
    }

    function motionProgress({ op, layer, value, duration }) {
      if (op === "unlock") {
        if (layer !== undefined) {
          progressByLayer.get(layer)?.resume?.();
          progressByLayer.delete(layer);
        } else {
          for (const progress of progressByLayer.values()) progress.resume?.();
          progressByLayer.clear();
        }
      } else if (Number.isFinite(value)) {
        const previous = progressByLayer.get(layer);
        previous?.resume?.();
        progressByLayer.set(layer, { op, target: bounded(value, 0, 1), fade: duration,
          previousEntry: previous?.entry ?? previous?.previousEntry,
          previousPosition: previous?.position ?? previous?.previousPosition });
      }
    }

    function managerFor(layer) {
      if (managers.has(layer)) return managers.get(layer);
      const manager = new base.constructor(base.settings, { motionPreload: "NONE" });
      attachMotionClock(manager, layer);
      manager.groups = { ...manager.groups, idle: "" };
      managers.set(layer, manager);
      updateOverlayOrder();
      return manager;
    }

    function clearWorkshopExpression(manager) {
      if (!modern) {
        resetExpressionManager(manager, true);
        return;
      }
      const outgoing = manager?.currentExpression;
      if (!outgoing?.doUpdateParameters || !manager.stopAllExpressions ||
          outgoing === manager.defaultExpression) {
        resetExpressionManager(manager);
        return;
      }
      const duration = outgoing.getFadeOutTime?.() * 1000;
      resetExpressionManager(manager, true);
      if (Number.isFinite(duration) && duration > 0) {
        expressionFades.set(manager, { outgoing, end: performance.now() + duration, duration });
      }
    }

    const core = internal.coreModel;
    const workshopExpressionTarget = modern && {
      addParameterValueById: core.addParameterValueById?.bind(core),
      multiplyParameterValueById: core.multiplyParameterValueById?.bind(core),
      // ViewerEX scales the authored overwrite value before writing it.
      setParameterValueById: (id, value, weight) => core.setParameterValueById(id, value * weight),
    };
    const preparedExpressions = modern && new WeakSet();
    function prepareExpressionManager(manager) {
      if (!manager.loadExpression) return;
      if (modern && typeof manager._setExpression === "function" && Array.isArray(manager.queueManager?._motions)) {
        const enqueue = manager._setExpression;
        manager._setExpression = function(expression) {
          const queue = this.queueManager._motions;
          const current = queue.at(-1);
          if (current?._motion === expression && !current.isTriggeredFadeOut()) return current._motionQueueEntryHandle;
          if (expression !== this.defaultExpression) expressionFades.delete(this);
          while (queue.length > 1) queue.shift().release();
          const outgoing = queue[0];
          const handle = enqueue.call(this, expression);
          // Replacement uses the incoming duration and only keeps the previous expression.
          if (outgoing) outgoing.setFadeOut(Math.max(0, expression.getFadeInTime()));
          return handle;
        };
      }
      const load = manager.loadExpression;
      manager.loadExpression = async function(index) {
        const expression = await load.call(this, index);
        if (modern && typeof expression?.doUpdateParameters === "function" && !preparedExpressions.has(expression)) {
          const apply = expression.doUpdateParameters;
          expression.doUpdateParameters = function(target, time, weight, entry) {
            if (!entry) return apply.call(this, target, time, weight);
            const end = entry.getEndTime();
            if (end >= 0 || entry.isTriggeredFadeOut()) {
              const duration = entry.getFadeOutSeconds();
              if (duration <= 0 || (end >= 0 && time >= end)) return;
              // Replacement begins the outgoing fade at full weight, even during fade-in.
              weight = end < 0 ? 1 : bounded((end - time) / duration, 0, 1);
            } else {
              const duration = this.getFadeInTime();
              weight = duration > 0 ? bounded((time - entry.getFadeInStartTime()) / duration, 0, 1) : 1;
            }
            apply.call(this, workshopExpressionTarget, time, weight * this.getWeight(), entry);
          };
          preparedExpressions.add(expression);
        } else if (!modern && Array.isArray(expression?.params) && typeof expression.updateParamExe === "function") {
          expression.updateParamExe = applyLegacyWorkshopExpression;
        }
        return expression;
      };
    }

    function applyExpressionFade(manager) {
      const fade = expressionFades.get(manager);
      if (!fade) return false;
      const now = performance.now();
      if (now >= fade.end) {
        expressionFades.delete(manager);
        return false;
      }
      fade.outgoing.doUpdateParameters(workshopExpressionTarget, now / 1000, (fade.end - now) / fade.duration);
      return true;
    }

    function expression(action) {
      const layer = modern ? (action.expressionLayer ?? 0) : 0;
      const baseExpression = base.expressionManager;
      if (!baseExpression || base.destroyed) return;
      let manager = layer === 0 ? baseExpression : expressionManagers.get(layer);
      if (action.clearExpression) {
        clearWorkshopExpression(manager);
        return;
      }
      if (!manager && action.expression) {
        manager = new baseExpression.constructor(baseExpression.settings);
        prepareExpressionManager(manager);
        expressionManagers.set(layer, manager);
        updateOverlayOrder();
      }
      const count = manager?.definitions.length;
      if (!count) return;
      const active = manager.expressions.indexOf(manager.currentExpression);
      const pending = manager.reserveExpressionIndex;
      const index = action.nextExpression
        ? ((pending >= 0 ? pending : active) + 1) % count
        : manager.getExpressionIndex(action.expression);
      if (index < 0 || index >= count) return;
      if (index === active) {
        // The SDK treats reselecting the active expression as a no-op, leaving
        // any older expression load free to overwrite it when that load finishes.
        manager.reserveExpressionIndex = -1;
        return;
      }
      const fade = expressionFades.get(manager);
      return manager.setExpression(index).then(accepted => {
        if (accepted && expressionFades.get(manager) === fade) expressionFades.delete(manager);
        return accepted;
      });
    }

    const startRandom = base.startRandomMotion;
    attachMotionClock(base, 0);
    const baseExpressions = base.expressionManager;
    function updateLayerMotion(layer, core, time) {
      poses.get(layer)?.();
      if (playing.has(layer)) managers.get(layer).update(core, time);
    }
    function updateLayerExpression(layer, core, time) {
      const manager = expressionManagers.get(layer);
      if (manager && !applyExpressionFade(manager)) manager.update(core, time);
    }
    if (baseExpressions) {
      prepareExpressionManager(baseExpressions);
      const update = baseExpressions.update;
      baseExpressions.update = function(core, time) {
        const motionTime = performance.now() / clockScale;
        const expressionTime = modern ? motionTime : time;
        // ViewerEX composes the motion tracks first, then the expression tracks.
        for (const layer of overlays) updateLayerMotion(layer, core, motionTime);
        if (!applyExpressionFade(this)) update.call(this, core, expressionTime);
        for (const layer of overlays) updateLayerExpression(layer, core, expressionTime);
      };
    }
    base.startRandomMotion = function(group, priority) {
      if ((authoredBaseIdle || poses.has(0)) && priority === PIXI.live2d.MotionPriority.IDLE) return Promise.resolve(false);
      return startRandom.call(this, group, priority);
    };
    internal.on("afterMotionUpdate", () => poses.get(0)?.());
    internal.on("beforeModelUpdate", () => {
      if (baseExpressions || !overlays.length) return;
      const core = internal.coreModel;
      const time = performance.now() / clockScale;
      const expressionTime = Number.isFinite(model.elapsedTime) ? model.elapsedTime / clockScale : time;
      for (const layer of overlays) {
        updateLayerMotion(layer, core, time);
        updateLayerExpression(layer, core, expressionTime);
      }
    });
    base.once("destroy", () => {
      for (const cancel of pendingFollowUps.values()) cancel();
      for (const [layer, manager] of managers) {
        playing.get(layer)?.settle(false);
        if (layer !== 0) manager.destroy();
      }
      for (const manager of expressionManagers.values()) manager.destroy();
      expressionManagers.clear();
      expressionFades.clear();
      managers.clear();
      poses.clear();
      progressByLayer.clear();
      overlays = [];
    });

    function load(action) {
      return managerFor(action.layer ?? 0).loadMotion(action.motion, 0);
    }

    function play(action, execution, soundStarted) {
      const layer = action.layer ?? 0, priority = action.priority ?? 2;
      if (!accepts(action, execution) || execution?.current?.() === false) return false;
      const previous = playing.get(layer);
      previous?.settle(false);
      const manager = managerFor(layer);
      let complete;
      let restoreFade, retained, finishAtBoundary;
      const finished = new Promise(resolve => { complete = resolve; });
      let finishFollowUp, followUpTimer;
      const followUp = action.followUpDelay && new Promise(resolve => { finishFollowUp = resolve; });
      function cancelFollowUp() {
        clearTimeout(followUpTimer);
        if (pendingFollowUps.get(layer) === cancelFollowUp) pendingFollowUps.delete(layer);
        finishFollowUp(false);
      }
      const onStart = group => {
        if (group === action.motion) {
          // Explicit stop ends playback only. A new event on this layer takes over the delayed commands.
          const pending = pendingFollowUps.get(layer);
          if (pending && pending !== cancelFollowUp) pending();
          if (followUp) pendingFollowUps.set(layer, cancelFollowUp);
          job.started = true;
          poses.delete(layer);
          if (action.motionDuration) {
            clearTimeout(timeout);
            timeout = setTimeout(() => {
              if (playing.get(layer) !== job) return;
              finishAtBoundary?.();
              settle(execution?.current?.() !== false);
              manager.stopAllMotions();
            }, action.motionDuration);
          }
          execution?.onMotionStart?.(action);
        }
        else if (job.started || group !== manager.groups.idle) settle(false);
      };
      const onFinish = () => {
        if (!job.started) return;
        if (action.motionDuration && action.priority === 1) return;
        if (retained) poses.set(layer, retained);
        settle(true);
      };
      let timeout;
      function expire() {
        if (progressByLayer.get(layer)?.op === "lock" && job.started) timeout = setTimeout(expire, 120000);
        else settle(false);
      }
      if (!action.motionLoop) timeout = setTimeout(expire, 120000);
      const job = { priority, interruptible: action.interruptible, group: action.viewerGroup, execution, settle };
      function settle(result) {
        clearTimeout(timeout);
        restoreFade?.();
        restoreFade = undefined;
        manager.off("motionStart", onStart);
        manager.off("motionFinish", onFinish);
        if (playing.get(layer) === job) {
          playing.delete(layer);
          updateActionActivity();
        }
        complete(result);
      }
      playing.set(layer, job);
      updateActionActivity();
      manager.on("motionStart", onStart);
      manager.on("motionFinish", onFinish);
      const accepted = manager.loadMotion(action.motion, 0).then(motion => {
        if (!motion || playing.get(layer) !== job || execution?.current?.() === false) return false;
        const sdkLoop = modern ? motion.isLoop?.() : motion._$r0?.();
        const clipMs = motion._motionData?.duration * 1000;
        const deadline = action.motionDuration || action.followUpDelay;
        if (modern && layer === 0 && execution?.holdEnd && deadline > 0 && Math.abs(clipMs - deadline) <= 1) {
          finishAtBoundary = () => {
            if (playing.get(layer) !== job || execution.current?.() === false) return;
            // The wall-clock deadline can fall between rendered frames. Preserve the authored
            // terminal sample before a follow-up stops this layer or replaces its motion.
            const core = internal.coreModel;
            if (!endPoses.has(motion)) endPoses.set(motion, motionPose(core, motion, true));
            endPoses.get(motion)();
            core.saveParameters();
          };
        }
        if (execution?.holdEnd && !action.motionLoop && !sdkLoop) {
          if (!endPoses.has(motion)) endPoses.set(motion, motionPose(internal.coreModel, motion, true));
          retained = endPoses.get(motion);
          restoreFade = keepEndVisible(motion);
        }
        // A repeat click takes ownership of the running clip without restarting its frames.
        if (manager.playing && manager.state.currentGroup === action.motion) {
          onStart(action.motion);
          return true;
        }
        const startingState = execution?.startingState?.(action);
        if (startingState) {
          const core = internal.coreModel;
          if (startingState.pose) {
            manager.stopAllMotions();
            poses.delete(layer);
            if (!startPoses.has(startingState.pose)) startPoses.set(startingState.pose, motionPose(core, startingState.pose, false));
            startPoses.get(startingState.pose)();
          }
          startingState.apply();
          (core.saveParameters ?? core.saveParam).call(core);
        }
        return manager.startMotion(action.motion, 0, PIXI.live2d.MotionPriority.FORCE);
      }).then(ok => {
        if (!ok) settle(false);
        return ok;
      }, error => { settle(false); throw error; });
      if (followUp) return accepted.then(ok => {
        if (!ok || !job.started) return false;
        const afterSound = Promise.resolve(soundStarted?.()).then(() => {
          if (pendingFollowUps.get(layer) !== cancelFollowUp) return false;
          followUpTimer = setTimeout(() => {
            pendingFollowUps.delete(layer);
            finishAtBoundary?.();
            finishFollowUp(execution?.current?.() !== false);
          }, action.followUpDelay);
          return followUp;
        });
        return Promise.race([followUp, afterSound]).catch(error => {
          cancelFollowUp();
          throw error;
        });
      });
      return action.waitForCompletion ? accepted.then(ok => ok && finished) : accepted;
    }
    function clearLayerExpressions() {
      for (const manager of expressionManagers.values()) clearWorkshopExpression(manager);
    }

    return { accepts, expression, clearLayerExpressions, motionProgress, load, play, stop, setIdleEnabled, startStandby, clearPoses: () => poses.clear(),
      hasActiveAction, claimLeave,
      watchActionActivity(listener) {
        actionActive = hasActiveAction();
        actionActivityListener = listener;
      },
      group: layer => playing.get(layer)?.group,
      authorsBlink: () => authorsEffect("EyeBlink"),
      authorsLipSync: () => authorsEffect("LipSync"),
      overrideMotionBlink: enabled => overrideMotionEffect("EyeBlink", enabled),
      overrideMotionLipSync: enabled => overrideMotionEffect("LipSync", enabled),
      isPlaying: layer => layer === undefined ? playing.size + poses.size > 0 : playing.has(layer) || poses.has(layer) };
  }

  function meshOverrides(model, controllers) {
    const { coreModel: core, renderer } = model.internalModel;
    const opacity = new Map(), colors = new Map();
    const baseOpacity = new Map(), baseColors = new Map();
    const meshOpacityAt = index => opacity.get(index) ?? baseOpacity.get(index);
    const meshColorAt = index => colors.get(index) ?? baseColors.get(index);
    const wrapped = new Set();
    const modern = Boolean(renderer?.getModelColor && core.getDrawableIndex);
    const readOpacity = core.getDrawableOpacity?.bind(core);
    const readVisibility = core.getDrawableDynamicFlagIsVisible?.bind(core);
    const data = modern ? core._model ?? core.getModel?.() : undefined;
    const partIndices = data?.drawables?.parentPartIndices;
    const partValues = data?.parts?.opacities;
    const parents = data?.parts?.parentIndices;
    function partFactor(index) {
      if (!modern) {
        const draw = core.getModelContext?.()?._$8b?.[index];
        return draw ? (core.getPartsOpacity?.(draw._$IP) ?? draw._$VS ?? 1) * (draw.baseOpacity ?? 1) : 1;
      }
      let factor = 1, part = partIndices?.[index];
      if (!partValues) return factor;
      for (let remaining = partValues.length; remaining > 0 && part >= 0 && part < partValues.length; remaining--) {
        factor *= partValues[part];
        if (!factor) break;
        part = parents?.[part];
      }
      return factor;
    }
    function displayOpacity(index) {
      const value = meshOpacityAt(index);
      return value === undefined ? undefined : value * partFactor(index);
    }
    modelVisibility.set(model, index => {
      if (meshColorAt(index)?.[3] === 0) return false;
      const override = displayOpacity(index);
      if (override !== undefined) return override > 0;
      if (readOpacity) return (readVisibility?.(index) ?? true) && readOpacity(index) > 0;
      const context = core.getModelContext?.();
      const draw = context?._$8b?.[index];
      if (!draw) return true;
      const meshOpacity = core.getDrawData(index)?.getOpacity?.(context, draw) ?? 1;
      return !draw._$IS?.[0] && meshOpacity > 0 && partFactor(index) > 0;
    });
    let hooked = false;
    let drawn = -1, coloring = -1;
    function hook() {
      if (hooked) return;
      hooked = true;
      const getColor = renderer.getModelColor.bind(renderer);
      const drawMesh = renderer.drawMesh.bind(renderer);
      core.getDrawableOpacity = index => {
        drawn = index;
        return displayOpacity(index) ?? readOpacity(index);
      };
      core.getDrawableDynamicFlagIsVisible = index => {
        const value = displayOpacity(index);
        return value === undefined ? readVisibility(index) : value > 0;
      };
      renderer.getModelColor = () => {
        const base = getColor();
        const value = meshColorAt(coloring);
        if (!value) return base;
        const [r, g, b, a] = value;
        base.R *= r;
        base.G *= g;
        base.B *= b;
        base.A *= a;
        return base;
      };
      renderer.drawMesh = (...args) => {
        coloring = renderer.getClippingContextBufferForMask() ? -1 : drawn;
        try { return drawMesh(...args); }
        finally { coloring = -1; }
      };
    }

    function hookLegacy(index) {
      if (wrapped.has(index)) return;
      const data = core.getDrawData(index);
      if (!data?.draw || !data.getOpacity) return;
      wrapped.add(index);
      const originalDraw = data.draw;
      data.draw = function (drawParameters, modelContext, drawContext) {
        const alpha = meshOpacityAt(index), color = meshColorAt(index);
        if (alpha === undefined && !color) return originalDraw.call(this, drawParameters, modelContext, drawContext);
        const originalOpacity = this.getOpacity;
        // The bundled Cubism 2 runtime exposes per-mesh draw data, but keeps
        // its shader color and part opacity in these private fields.
        const base = [drawParameters._$lT, drawParameters._$C0, drawParameters._$tT, drawParameters._$WL];
        if (alpha !== undefined) this.getOpacity = () => alpha;
        if (color) drawParameters.setBaseColor(...base.map((component, i) => component * color[i]));
        try { return originalDraw.call(this, drawParameters, modelContext, drawContext); }
        finally {
          if (alpha !== undefined) this.getOpacity = originalOpacity;
          if (color) drawParameters.setBaseColor(...base);
        }
      };
    }

    function drawableIndex(id) {
      const index = id ? (modern ? core.getDrawableIndex(id) : core.getDrawDataIndex?.(id)) : -1;
      const count = modern ? core.getDrawableCount() : model.internalModel.drawDataCount;
      return Number.isInteger(index) && index >= 0 && index < count ? index : -1;
    }

    function write(entries, index, value) {
      if (modern) hook();
      else hookLegacy(index);
      entries.set(index, value);
    }

    const opacityValue = value => (typeof value === "number" || typeof value === "string" && value.trim()) &&
      Number.isFinite(Number(value)) ? bounded(Number(value), 0, 1) : undefined;
    const disabled = value => [false, 0, "false", "0"].includes(value);
    function fixedValues(config, entries, isColor) {
      const items = field(config, "Items");
      const controls = [];
      if (disabled(field(config, "Enabled")) || !Array.isArray(items)) return controls;
      for (const item of items) {
        const ids = field(item, "Ids");
        if (disabled(field(item, "Enabled")) || !Array.isArray(ids)) continue;
        const value = (isColor ? color : opacityValue)(field(item, "Value"));
        if (value === undefined) continue;
        const indices = ids.map(id => typeof id === "string" ? drawableIndex(id.trim()) : -1).filter(index => index >= 0);
        if (!indices.length) continue;
        const assign = value => { for (const index of indices) write(entries, index, value); };
        assign(value);
        const label = String(field(item, "Text") ?? "").trim() || String(field(item, "Name") ?? "").trim();
        if (!label || !disabled(field(item, "Hidden") ?? false)) continue;
        const current = () => entries.get(indices[0]);
        controls.push(isColor ? {
          label, choices: [],
          get value() { return current().slice(0, 3).reduce((rgb, channel) => rgb * 256 + Math.round(channel * 255), 0); },
          setColor(value) {
            if (Number.isInteger(value) && value >= 0 && value <= 0xffffff) {
              const rgb = color(value).slice(0, 3);
              for (const index of indices) write(entries, index, [...rgb, entries.get(index)[3]]);
            }
          },
        } : {
          label, min: 0, max: 1, get value() { return current(); },
          setValue(value) { if (Number.isFinite(value)) assign(bounded(value, 0, 1)); },
        });
      }
      return controls;
    }
    const opacityControls = fixedValues(controllers?.opacity, baseOpacity, false);
    const colorControls = fixedValues(controllers?.color, baseColors, true);

    function command({ kind, op, id, value }) {
      const isOpacity = kind === "opacity";
      const entries = isOpacity ? opacity : colors;
      const base = isOpacity ? baseOpacity : baseColors;
      function unlock(index) {
        if (entries.has(index)) base.set(index, entries.get(index));
        entries.delete(index);
      }
      // ViewerEX releases the lock but keeps the value last written to a mesh.
      if (op === "unlock" && !id) {
        for (const index of entries.keys()) unlock(index);
        return;
      }
      const index = drawableIndex(id);
      if (index < 0) return;
      if (op === "unlock") { unlock(index); return; }
      if (isOpacity ? !Number.isFinite(value) : !value) return;
      const normalized = isOpacity ? bounded(value, 0, 1) : value;
      if (op === "set") entries.delete(index);
      write(op === "set" ? base : entries, index, normalized);
    }
    return { command, opacityControls, colorControls };
  }
  function color(value) {
    const text = String(value ?? "").trim();
    const hex = /^(?:#|0x)([\da-f]{6}|[\da-f]{8})$/i.exec(text)?.[1];
    if (hex) return [...hex.matchAll(/../g)].map(([byte]) => parseInt(byte, 16) / 255).concat(1).slice(0, 4);
    if (/^-?\d+$/.test(text)) {
      const packed = Number(text);
      if (packed >= -0x80000000 && packed <= 0x7fffffff) {
        return [((packed >>> 16) & 255) / 255, ((packed >>> 8) & 255) / 255, (packed & 255) / 255, 1];
      }
      return;
    }
    const values = text.split(",").map(Number);
    if (![3, 4].includes(values.length) || values.some(value => !Number.isFinite(value))) return;
    const limit = values.some(value => value > 1) ? 255 : 1;
    return values.map(value => bounded(value / limit, 0, 1)).concat(1).slice(0, 4);
  }

  function resolveMesh(action, state) {
    const token = String(action.value ?? "").trim();
    const number = token.startsWith("$") ? state?.variables.get(token.slice(1))
      : window.viewerInteraction.numericValue(token, state);
    const value = action.kind === "color"
      ? color(token) ?? (Number.isFinite(number) ? color(Math.trunc(number)) : undefined)
      : number;
    return { ...action, value };
  }

  const field = (record, key, legacy = key.toLowerCase()) => record?.[key] ?? record?.[legacy];
  function triggerItems(controllers, name) {
    const value = field(controllers, name, name.replace("Trigger", "_trigger").toLowerCase());
    if (field(value, "Enabled") === false) return [];
    const items = Array.isArray(value) ? value : field(value, "Items");
    return Array.isArray(items) ? items.slice(0, 64).filter(item => field(item, "Enabled") !== false) : [];
  }

  function triggers(model, packed, controller, controllers, active, play) {
    const internal = model.internalModel;
    const parameters = triggerItems(controllers, "ParamTrigger").flatMap(item => {
      const id = field(item, "Id") ?? field(item, "Parameter");
      const nativeItems = field(item, "Items");
      const values = nativeItems ?? field(item, "TriggerValues", "trigger_values");
      if (typeof id !== "string" || !id || !Array.isArray(values)) return [];
      return [{ id, previous: controller.state.readParameter(id), values: values.slice(0, 64).flatMap(rule => {
        const value = Number(field(rule, "Value") ?? 0);
        const group = field(rule, "Motion");
        if (!Number.isFinite(value) || typeof group !== "string" || !group.trim()) return [];
        const direction = Number(field(rule, "Direction") ?? 0);
        // Retain the direction mapping used by earlier TriggerValues configurations.
        return [{ value, direction: nativeItems ? direction : ([2, 0, 1][direction] ?? 2), group }];
      }) }];
    });
    const areas = triggerItems(controllers, "AreaTrigger").flatMap(item => {
      const target = packed.area(field(item, "TargetArea", "target_area"));
      const sources = field(item, "TriggerAreas", "trigger_areas");
      if (!target || !Array.isArray(sources)) return [];
      return [{ target, sources: sources.flatMap(source => {
        const area = packed.area(typeof source === "string" ? source : field(source, "Name"));
        return area ? [{ area, overlapping: false }] : [];
      }), enter: field(item, "EnterMtn", "enter_mtn"), exit: field(item, "ExitMtn", "exit_mtn") }];
    });
    function bounds(area, cache) {
      if (cache.has(area)) return cache.get(area);
      let box;
      if (area.box && packed.modern) {
        const [x, y, right, bottom] = area.box, unit = internal.pixelsPerUnit;
        box = { x: x * unit + internal.originalWidth / 2, y: y * unit + internal.originalHeight / 2,
          width: (right - x) * unit, height: (bottom - y) * unit };
      } else if (area.box) {
        const [x, y, right, bottom] = area.box;
        box = { x, y, width: right - x, height: bottom - y };
      } else {
        const core = internal.coreModel;
        const index = internal.hitAreas[area.name]?.index ?? (packed.modern
          ? core.getDrawableIndex?.(area.id) : core.getDrawDataIndex?.(area.id));
        if (Number.isInteger(index) && index >= 0 &&
            index < (core.getDrawableCount?.() ?? internal.drawDataCount ?? Infinity)) box = internal.getDrawableBounds(index);
      }
      cache.set(area, box);
      return box;
    }

    const enqueue = group => queueMicrotask(() => { if (active()) play(group); });
    if (parameters.length || areas.length) internal.on("beforeModelUpdate", () => {
      if (!active()) return;
      const groups = new Set();
      for (const trigger of parameters) {
        const current = controller.state.readParameter(trigger.id);
        const previous = trigger.previous;
        trigger.previous = current;
        if (!Number.isFinite(previous) || !Number.isFinite(current)) continue;
        for (const rule of trigger.values) {
          const rises = previous < rule.value && current >= rule.value;
          const falls = previous > rule.value && current <= rule.value;
          // EX Studio encodes forward as 0, reverse as 1, and both directions as 2.
          if ((rule.direction !== 1 && rises) || ((rule.direction === 1 || rule.direction === 2) && falls)) {
            groups.add(rule.group);
          }
        }
      }
      for (const group of groups) enqueue(group);
      if (areas.length) {
        const cache = new Map();
        for (const item of areas) {
          if (!controller.canHit(item.target)) continue;
          const target = bounds(item.target, cache);
          // Disabling a region suspends its checks while retaining its last overlap.
          for (const source of item.sources) {
            if (!controller.canHit(source.area)) continue;
            const box = target && bounds(source.area, cache);
            const overlapping = Boolean(box && box.x < target.x + target.width && target.x < box.x + box.width &&
              box.y < target.y + target.height && target.y < box.y + box.height);
            if (overlapping === source.overlapping) continue;
            source.overlapping = overlapping;
            const group = overlapping ? item.enter : item.exit;
            if (group) enqueue(group);
          }
        }
      }
    });
  }

  function resetExpressionManager(manager, immediate = false) {
    if (!manager) return;
    manager.reserveExpressionIndex = -1;
    manager.currentExpression = manager.defaultExpression;
    if (immediate && manager.stopAllExpressions) manager.stopAllExpressions();
    else manager.resetExpression();
  }

  function applyLegacyWorkshopExpression(core, _time, weight) {
    for (const { id, calc, val } of this.params) {
      if (calc === "add") core.addToParamFloat(id, val, weight);
      else if (calc === "mult") core.multParamFloat(id, val, weight);
      else core.setParamFloat(id, val, weight);
    }
  }

  function clearExpression(model) {
    resetExpressionManager(model?.internalModel?.motionManager.expressionManager);
  }

  function applyMouth(core, ids, level, force) {
    const write = force ? core.setParameterValueById ?? core.setParamFloat
      : core.addParameterValueById ?? core.addToParamFloat;
    for (const id of ids) write?.call(core, id, level);
  }

  function setModelTextureFiltering(model, renderer, requested, fallback) {
    const preferred = requested ?? fallback;
    if (preferred === undefined) return;
    const extension = renderer.context.extensions.anisotropicFiltering;
    const level = extension ? Math.min(preferred,
      renderer.gl.getParameter(extension.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;
    const legacyDraw = model.internalModel?.coreModel?.drawParamWebGL;
    if (requested !== undefined && level > 0 && Number.isFinite(legacyDraw?.maxAnisotropy) &&
        legacyDraw.maxAnisotropy !== level) {
      // Cubism 2 writes the hardware maximum on its first draw and reapplies it to each mesh.
      Object.defineProperty(legacyDraw, "maxAnisotropy", {
        configurable: true,
        get: () => level,
        set() {},
      });
    }
    const mipmap = renderer.context.webGLVersion > 1 ? PIXI.MIPMAP_MODES.ON : PIXI.MIPMAP_MODES.POW2;
    for (const { baseTexture } of model.textures) {
      baseTexture.setStyle(PIXI.SCALE_MODES.LINEAR, mipmap);
      if (baseTexture.anisotropicLevel !== level) {
        baseTexture.anisotropicLevel = level;
        baseTexture.dirtyStyleId++;
      }
    }
  }

  const pointMaskManagers = new WeakSet();
  function setModelClippingMask(model, gl, defaultSize, maxSize, settings) {
    const internal = model?.internalModel;
    if (!internal?.coreModel.isUsingMasking?.()) return false;
    const renderer = internal.renderer;
    const size = Math.min(settings?.size ?? defaultSize, maxSize, 4096);
    const resized = renderer.getClippingMaskBufferSize() !== size;
    if (resized) {
      const initialized = Boolean(renderer.gl);
      renderer.setClippingMaskBufferSize(size);
      if (initialized) renderer.startUp(gl);
    }
    const manager = renderer._clippingManager;
    if (settings?.point && !pointMaskManagers.has(manager)) {
      pointMaskManagers.add(manager);
      const getMask = manager.getMaskRenderTexture;
      let configuredTexture;
      // Cubism's WebGL clipping manager creates the mask texture lazily with linear sampling.
      manager.getMaskRenderTexture = function () {
        const buffer = getMask.call(this);
        const texture = this.getColorBuffer();
        if (texture && texture !== configuredTexture) {
          const context = this.gl;
          const previous = context.getParameter(context.TEXTURE_BINDING_2D);
          context.bindTexture(context.TEXTURE_2D, texture);
          context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.NEAREST);
          context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.NEAREST);
          context.bindTexture(context.TEXTURE_2D, previous);
          configuredTexture = texture;
        }
        return buffer;
      };
    }
    return resized;
  }

  function placementReference(model) {
    const { pixelsPerUnit, originalWidth, originalHeight } = model.internalModel;
    // Cubism 2 uses a normalized canvas on a 20-unit plane.
    return pixelsPerUnit > 0 ? 2 * pixelsPerUnit :
      Math.max(originalWidth, originalHeight) * (18 / 20);
  }

  function placementOptions(options) {
    const factor = Number(options?.ScaleFactor ?? options?.scale_factor);
    const x = Number(options?.PositionX ?? options?.position_x);
    const y = Number(options?.PositionY ?? options?.position_y);
    return {
      factor: Number.isFinite(factor) && factor > 0 ? factor : undefined,
      x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? -y : 0,
    };
  }

  function workshopPlacement(packed, model, height) {
    if (!packed?.options) return;
    const { factor, x, y } = placementOptions(packed.options);
    // ViewerEX's orthographic camera covers 18 world units vertically.
    const scale = height / placementReference(model) * factor;
    const validScale = Number.isFinite(scale) && scale > 0;
    const offsetX = x * (height / 18), offsetY = y * (height / 18);
    const screenX = Number.isFinite(offsetX) ? offsetX : 0;
    const screenY = Number.isFinite(offsetY) ? offsetY : 0;
    if (validScale || screenX || screenY) {
      return { scale: validScale ? scale : undefined, x: screenX, y: screenY };
    }
  }

  function positionWorkshopChild(parent, parentOptions, child, childOptions) {
    const parentPose = placementOptions(parentOptions);
    const childPose = placementOptions(childOptions);
    const parentReference = placementReference(parent) / (parentPose.factor ?? 1);
    const childScale = (childPose.factor ?? 1) / placementReference(child);
    const legacyScale = Number(childOptions?.Scale ?? childOptions?.scale);
    const scaleRatio = !childPose.factor && Number.isFinite(legacyScale) && legacyScale > 0
      ? Math.max(.05, Math.min(20, legacyScale)) : parentReference * childScale;
    if (!Number.isFinite(scaleRatio) || scaleRatio <= 0) return;
    // Model-specific offsets are measured from the shared center, before the parent's rotation.
    const { width, height } = parent.internalModel;
    const offsetX = (childPose.x - parentPose.x) * (parentReference / 18) * parent.scale.x;
    const offsetY = (childPose.y - parentPose.y) * (parentReference / 18) * parent.scale.y;
    const x = (.5 - parent.anchor.x) * width * parent.scale.x + (Number.isFinite(offsetX) ? offsetX : 0);
    const y = (.5 - parent.anchor.y) * height * parent.scale.y + (Number.isFinite(offsetY) ? offsetY : 0);
    child.anchor.set(.5);
    child.scale.set(parent.scale.x * scaleRatio, parent.scale.y * scaleRatio);
    child.rotation = parent.rotation;
    const cos = Math.cos(parent.rotation), sin = Math.sin(parent.rotation);
    child.position.set(parent.x + x * cos - y * sin, parent.y + x * sin + y * cos);
  }

  window.viewerRuntime = { motionLayers, meshOverrides, resolveMesh, drawableVisible, triggers, color, clearExpression, applyMouth,
    workshopPlacement, positionWorkshopChild, setModelTextureFiltering, setModelClippingMask };
})();
