"use strict";

(() => {
  function create(model, packed, viewer, ui) {
    const actors = new Map();
    const pendingChildren = new Map();
    const root = attach(model, packed);
    let page = null, pageActor, menuAnchor, captionTimer, disposed = false;
    let workbenchMotion, workbenchExpression, boot = Promise.resolve();
    const menu = document.getElementById("viewer-menu");
    const alive = actor => !disposed && ui.current() && !actor.model.destroyed;
    const report = error => { if (ui.current()) ui.error(error); };

    function attach(target, data) {
      const actor = { model: target, packed: data };
      ui.prepareTextureFiltering?.(target, data.textureAnisotropy);
      ui.prepareClippingMask?.(target, data.clippingMask);
      const play = (group, values) => {
        const base = actor.parameters.state;
        const state = values ? { ...base, readParameter: id => values.get(id) ?? base.readParameter(id) } : base;
        void run(data.dragMotion(group, state), actor, state, { manual: true, holdEnd: true }).catch(report);
      };
      actor.motion = window.viewerRuntime.motionLayers(target, target.internalModel.motionManager.definitions);
      actor.mesh = window.viewerRuntime.meshOverrides(target, data.meshControllers);
      const variables = target === model ? viewer.variables : viewer.variablesForChild(data.key);
      actor.parameters = window.viewerParameters.attach(target, play, variables, data.parameterLoop,
        data.mouseTracking, data.eyeBlink && { ...data.eyeBlink, blocked: actor.motion.authorsBlink,
          override: actor.motion.overrideMotionBlink },
        data.lipSyncProfile && { ...data.lipSyncProfile, blocked: actor.motion.authorsLipSync,
          override: actor.motion.overrideMotionLipSync },
        data.naturalMovement, data.valueControllers, data.parameterOperands);
      actor.parameters.state.lipSync = data.lipSyncEnabled;
      ui.followVoice?.(target, actor.parameters);
      data.syncCostumeState(actor.parameters.state);
      window.viewerRuntime.triggers(target, data, actor.parameters, data.controllers, () => alive(actor) && ui.playing(), play);
      return actor;
    }

    function position() {
      for (const { model: child, packed: data } of actors.values()) {
        window.viewerRuntime.positionWorkshopChild(model, packed.options, child, data.options);
      }
      if (!page) return;
      const stage = ui.stage();
      if (menuAnchor && !page.texture) {
        const left = Math.max(2, stage.left), top = Math.max(2, stage.top);
        const area = { x: left, y: top, width: Math.max(0, Math.min(innerWidth - 2, stage.right) - left),
          height: Math.max(0, Math.min(innerHeight - 2, stage.bottom) - top) };
        menu.style.maxWidth = Math.max(0, area.width - 8) + "px";
        menu.style.maxHeight = Math.max(0, Math.min(520, area.height - 8)) + "px";
        const { x, y } = window.viewerMenu.beside(menuAnchor, menu.offsetWidth, menu.offsetHeight, area);
        menu.style.left = x + "px";
        menu.style.top = y + "px";
        return;
      }
      menu.style.maxWidth = menu.style.maxHeight = "";
      const width = menu.offsetWidth, height = menu.offsetHeight;
      menu.style.left = Math.max(6, Math.min(innerWidth - width - 6, stage.left + (stage.width - width) / 2)) + "px";
      menu.style.top = Math.max(6, Math.min(innerHeight - height - 6, stage.top + (stage.height - height) / 2)) + "px";
    }

    function closeMenu() {
      page = null;
      pageActor = undefined;
      menuAnchor = undefined;
      menu.hidden = true;
      menu.replaceChildren();
      menu.style.width = menu.style.height = "";
      menu.style.maxWidth = menu.style.maxHeight = "";
    }

    function openMenu(next, actor, anchor = menuAnchor) {
      page = next;
      pageActor = actors.get(next.owner) ?? actor;
      menuAnchor = anchor;
      menu.hidden = false;
      const loops = ui.loops();
      const bounds = window.viewerMenu.render(menu, page, loops, entry => {
        if (page !== next || !alive(pageActor)) return;
        const selected = pageActor;
        const state = selected.parameters.state;
        const steps = selected.packed.menuChoice(next.owner, entry.group, state);
        if (!steps.length) { ui.error(new Error("这个菜单选项暂无法执行。")); return; }
        if (!steps.some(step => step.menuPage || step.toggle)) closeMenu();
        void run(steps, selected, state, { manual: true, holdEnd: true }).catch(report);
      }, closeMenu);
      if (bounds) {
        const [left, top, right, bottom] = bounds.box;
        const drawable = pageActor.model;
        const size = drawable.getBounds();
        const scale = bounds.normalized ? drawable.internalModel.pixelsPerUnit : 1;
        const width = Math.min(innerWidth * .86, Math.max(110, (right - left) * scale * Math.abs(drawable.scale.x)));
        const height = Math.min(innerHeight * .82, width * (bottom - top) / (right - left));
        menu.style.width = Math.min(width, Math.max(110, size.width)) + "px";
        menu.style.height = height + "px";
      }
      position();
    }

    async function updateChild({ key, position: layer, remove }, parent) {
      if (parent !== root) return;
      const id = viewer.resolveKey(key);
      if (!id) return;
      const previous = actors.get(id);
      if (remove) {
        pendingChildren.delete(id);
        actors.delete(id);
        if (previous) {
          if (pageActor === previous) closeMenu();
          previous.model.parent?.removeChild(previous.model);
          previous.model.destroy({ children: true });
        }
        return;
      }
      if (previous || pendingChildren.has(id) || actors.size + pendingChildren.size >= 6) return;
      const request = {};
      pendingChildren.set(id, request);
      let child;
      try {
        const data = await viewer.prepare(id);
        if (!alive(root) || pendingChildren.get(id) !== request) return;
        child = await PIXI.live2d.Live2DModel.from(data.metadata, { autoInteract: false, motionPreload: "NONE" });
        if (!alive(root) || pendingChildren.get(id) !== request) {
          child.destroy({ children: true });
          return;
        }
        const actor = attach(child, data);
        actor.layer = layer || 0;
        actors.set(id, actor);
        ui.addChild(child, [...actors.values()].sort((a, b) => a.layer - b.layer), root.model);
        position();
        pendingChildren.delete(id);
        startTicks(actor);
        startStandby(actor);
        ui.childAttached?.(id);
        await run(data.startMotion(actor.parameters.state), actor);
      } catch (error) {
        if (child && pageActor?.model === child) closeMenu();
        if (child && actors.get(id)?.model === child) actors.delete(id);
        if (child && !child.destroyed) {
          child.parent?.removeChild(child);
          child.destroy({ children: true });
        }
        throw error;
      } finally {
        if (pendingChildren.get(id) === request) pendingChildren.delete(id);
      }
    }

    async function run(steps, actor = root, state = actor.parameters.state, execution = {}, budget = { left: 128 }) {
      const { model: target, motion, parameters } = actor;
      const current = () => alive(actor);
      for (let index = 0; index < steps.length; index++) {
        if (!current() || --budget.left < 0) return false;
        const action = steps[index];
        if (action.event) {
          const gate = execution.forced && action.motionGate ? { ...action.motionGate, priority: 9 } : action.motionGate;
          if (gate && !motion.accepts(gate, execution)) return false;
          window.viewerInteraction.applyEvent(state, action.event, rule => parameters.command(rule));
        }
        if (action.invoke) {
          const targetActor = action.invoke.owner === root.packed.key ? root : actors.get(action.invoke.owner);
          if (!targetActor && action.invoke.requireActor) continue;
          const next = targetActor || actor;
          const nextState = next.parameters.state;
          const invocation = run(next.packed.menuChoice(action.invoke.owner, action.invoke.group, nextState),
            next, nextState, { ...execution, forced: action.invoke.forced }, budget);
          if (action.invoke.concurrent) invocation.catch(report);
          else if (!await invocation) return false;
        }
        if (action.sceneMotion) ui.sceneMotion?.({
          ...action.sceneMotion, left: budget.left, hops: (execution.sceneHops ?? 0) + 1,
        });
        if (action.delay) await new Promise(resolve => setTimeout(resolve, action.delay));
        if (!current()) return false;
        const value = rule => ({ ...rule, value: window.viewerInteraction.numericValue(rule.value, state) });
        if (action.parameter) parameters.command(window.viewerInteraction.resolveOverride(action.parameter, state));
        if (action.part) parameters.partCommand(window.viewerInteraction.resolveOverride(action.part, state));
        if (action.mesh) actor.mesh.command(window.viewerRuntime.resolveMesh(action.mesh, state));
        if (action.dragCommand) parameters.dragCommand(action.dragCommand, actor.packed.dragDefinitions(action.dragCommand.name, action.dragCommand.parameter));
        if (action.hitCommand) parameters.hitCommand(action.hitCommand);
        if (action.modelController) parameters.controllerCommand(action.modelController);
        if (action.parameterLoopCommand) parameters.parameterLoopCommand(action.parameterLoopCommand);
        if (action.motionProgress) motion.motionProgress(value(action.motionProgress));
        if (action.motionEnabled) {
          const { key, idleLayer, group, enabled } = action.motionEnabled;
          state.motionEnabled.set(key, enabled);
          motion.setIdleEnabled(idleLayer, group, enabled);
        }
        if (typeof action.mouseTracking === "boolean") {
          state.mouseTracking = action.mouseTracking;
          if (!state.mouseTracking) target.internalModel.focusController.focus(0, 0);
        }
        if (action.stopMotion !== undefined) motion.stop(action.stopMotion === true ? 0 : action.stopMotion);
        if (action.closeMenu) closeMenu();
        if (action.menuPage) openMenu(action.menuPage, actor, execution.menuAnchor);
        if (action.menuModel) ui.showControls();
        if (action.toggle) await ui.toggle(action.toggle);
        if (action.control) await ui.control(action.control);
        if (action.hideText) ui.caption("");
        if (action.caption) {
          clearTimeout(captionTimer);
          captionTimer = setTimeout(() => {
            if (current()) ui.caption(action.caption, action.duration);
          }, action.textDelay || 0);
        }
        if (action.texture) {
          const textures = [action];
          while (steps[index + 1]?.texture && --budget.left > 0) textures.push(steps[++index]);
          const changes = await Promise.all(textures.filter(step => step.slot >= 0 && step.slot < target.textures.length)
            .map(async step => [step.slot, await PIXI.Texture.fromURL(step.texture)]));
          if (!current()) return false;
          for (const [slot, texture] of changes) target.textures[slot] = texture;
          if (changes.length) ui.prepareTextureFiltering?.(target, actor.packed.textureAnisotropy);
        }
        if (action.submodel) await updateChild(action.submodel, actor);
        if (action.outfit) { await ui.outfit(action.outfit); return true; }
        if (action.clearExpression || action.nextExpression || action.expression) await motion.expression(action);
        if (action.stopSound) ui.stopSound(action.channel);
        if (action.muteSound !== undefined) ui.muteSound(action.channel, action.muteSound);
        const sound = action.sound && ui.playing() ? ui.sound(action, current, target) : undefined;
        const played = action.motion ? motion.play(execution.forced ? { ...action, priority: 9 } : action,
          { ...execution, current }, () => sound) : true;
        if (await played === false) return false;
        await sound;
      }
      return true;
    }

    function frontToBack() {
      return [root, ...actors.values()].filter(alive)
        .sort((left, right) => (left.layer ?? 0) - (right.layer ?? 0)).reverse();
    }

    function hitAt(x, y, nativeMenu) {
      for (const actor of frontToBack()) {
        const { model: drawable, packed: data, parameters } = actor;
        const region = data.hit(drawable, x, y, nativeMenu, parameters.canHit);
        const opaque = drawable.getBounds().contains(x, y);
        if (region || opaque) return { actor, region, opaque, name: data.hitName?.(region) ?? region };
      }
    }

    function dragAt(x, y) {
      for (const actor of frontToBack()) {
        const { model, packed, parameters } = actor;
        const items = [...parameters.takeArmed(), ...packed.dragAt(model, x, y, 5, parameters.canDrag)];
        const releaseArea = packed.releaseAt(model, x, y, parameters.canHit);
        if (items.length || releaseArea) return { model, parameters, items, releaseArea, actor };
      }
    }

    function releasePointer({ actor, releaseArea }) {
      if (!releaseArea || !alive(actor) || !actor.parameters.canHit(releaseArea)) return false;
      const { state } = actor.parameters;
      const steps = actor.packed.dragMotion(releaseArea.upMotion, state);
      if (!steps.length) return false;
      void run(steps, actor, state,
        { manual: true, holdEnd: true }).catch(report);
      return true;
    }

    function handlePointer(region, opaque, nativeMenu, actor = root, surface, screen) {
      if (page) { closeMenu(); return true; }
      if (!alive(actor)) return false;
      const state = actor.parameters.state;
      const data = actor.packed;
      const native = nativeMenu && (region?.startsWith("native-menu-") || !region && opaque) && data.nativeMenu(region);
      if (native) {
        if (native.texture) openMenu(native, actor);
        else {
          const anchor = surface && screen && window.viewerMenu.hitBounds(actor.model,
            data.nativeMenuArea(region), surface, screen, data.modern);
          void run(data.nativeMenuSteps(region, state), actor, state,
            { manual: true, holdEnd: true, menuAnchor: anchor }).catch(report);
        }
        return true;
      }
      if (region === "menu") { if (!nativeMenu) ui.showControls(); return true; }
      if (!region && !opaque) return false;
      const choice = data.choose(region, state);
      if (!choice) return false;
      void run(choice.steps || [choice], actor, state, { manual: true, holdEnd: true }).catch(report);
      return true;
    }

    function startIdle() {
      if (!packed.idleEvents?.length || !alive(root)) return;
      const state = root.parameters.state;
      root.motion.watchActionActivity(active => { if (active) root.parameters.resetIdleProgress(); });
      root.parameters.scheduleIdle(packed.idleEvents,
        () => alive(root) && ui.playing() && !root.motion.hasActiveAction(true),
        group => {
          const steps = packed.dragMotion(group, state);
          if (steps.length && root.motion.claimLeave()) void run(steps).catch(report);
        });
    }

    function startTicks(actor) {
      const { packed, parameters } = actor;
      const state = parameters.state;
      parameters.scheduleTicks(packed.tickEvents, () => alive(actor) && ui.playing(),
        groups => void run(packed.tickMotion(groups, state), actor, state).catch(report));
    }

    function startStandby(actor) {
      const state = actor.parameters.state;
      actor.motion.startStandby(actor.packed.layerIdles, () => alive(actor) && ui.playing(),
        group => run(actor.packed.dragMotion(group, state), actor, state).catch(report));
    }

    return {
      parameters: root.parameters, mesh: root.mesh, position, closeMenu, hitAt, dragAt, releasePointer, handlePointer,
      motionIds() {
        return [...new Set([root.packed.modelId, root.packed.carrierId,
          ...[...actors.values()].map(actor => actor.packed.modelId)].filter(Boolean))];
      },
      sceneMotion({ modelId, group, left, hops }) {
        const target = [root, ...actors.values()].find(actor =>
          alive(actor) && (actor.packed.modelId === modelId || (actor === root && packed.carrierId === modelId)));
        if (!target) return false;
        const owner = packed.carrierId === modelId ? viewer.resolveKey(modelId) : target.packed.key;
        const state = target.parameters.state;
        const steps = target.packed.menuChoice(owner, group, state);
        if (!steps.length) return false;
        void run(steps, target, state, { forced: true, sceneHops: hops }, { left }).catch(report);
        return true;
      },
      clearLayerExpressions() {
        root.motion.clearLayerExpressions();
        for (const actor of actors.values()) actor.motion.clearLayerExpressions();
      },
      workbench(item) {
        const play = () => {
          const actor = item.viewerActor ? actors.get(item.viewerActor) : root;
          if (!actor || !alive(actor)) return false;
          const state = actor.parameters.state;
          const steps = actor.packed.workbenchSteps(item, state);
          if (!steps.length) return false;
          const action = steps.find(step => step.motion);
          if (action) workbenchMotion = { actor, layer: action.layer ?? 0 };
          if (item.viewerExpression) workbenchExpression = actor;
          void run(steps, actor, state, { manual: true, holdEnd: true, forced: true }).catch(report);
          return true;
        };
        return item.viewerActor && !actors.has(item.viewerActor) ? boot.then(play) : play();
      },
      stopWorkbenchMotion() {
        if (!workbenchMotion) return;
        const { actor, layer } = workbenchMotion;
        if (alive(actor)) actor.motion.stop(layer);
        workbenchMotion = undefined;
      },
      clearWorkbenchExpression() {
        if (workbenchExpression && alive(workbenchExpression)) {
          window.viewerRuntime.clearExpression(workbenchExpression.model);
        }
        workbenchExpression = undefined;
      },
      trigger(group) {
        const state = root.parameters.state;
        const steps = packed.menuChoice(packed.key, group, state);
        if (!steps.length) return false;
        void run(steps, root, state, { manual: true, holdEnd: true, forced: true }).catch(report);
        return true;
      },
      stop() {
        disposed = true;
        root.parameters.cancelIdle();
        root.parameters.cancelTicks();
        for (const actor of actors.values()) actor.parameters.cancelTicks();
        pendingChildren.clear();
        clearTimeout(captionTimer);
        closeMenu();
      },
      start() {
        const state = root.parameters.state;
        startIdle();
        startTicks(root);
        startStandby(root);
        boot = run(packed.startMotion(state)).catch(report);
      },
    };
  }
  window.viewerPlayer = { create };
})();
