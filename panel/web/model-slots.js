"use strict";

(() => {
  if (view.petWindow) return;
  const menuSelector = "#viewer-menu:not([hidden]), #pet-menu:not([hidden]), #exapi-bubble:not([hidden]), #subtitle:not([hidden])";
  const contains = (rect, point) => point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  const motionPlayer = () => $("#model-loading").hidden ? view.viewerPlayer ?? view.model?.spineWorkshop : undefined;
  function validMotion(call) {
    return typeof call?.modelId === "string" && call.modelId.length > 0 && call.modelId.length <= 256 &&
      typeof call.group === "string" && call.group.length > 0 && call.group.length <= 256 &&
      Number.isInteger(call.left) && call.left > 0 && call.left <= 128 &&
      Number.isInteger(call.hops) && call.hops > 0 && call.hops <= 8;
  }

  if (view.modelSlot) {
    if (!document.referrer) return;
    const parent = window.parent;
    const origin = new URL(document.referrer).origin;
    let press, dragged;

    function reportBounds() {
      if (!view.model || document.hidden) return;
      const host = $("#canvas-host").getBoundingClientRect();
      const bounds = view.model.getBounds();
      const regions = [{ left: host.left + bounds.x, top: host.top + bounds.y,
        right: host.left + bounds.right, bottom: host.top + bounds.bottom }];
      for (const menu of document.querySelectorAll(menuSelector)) regions.push(menu.getBoundingClientRect().toJSON());
      parent.postMessage({ type: "luvpet-slot-bounds", regions, ready: $("#model-loading").hidden,
        modelIds: motionPlayer()?.motionIds() ?? [] }, origin);
    }

    addEventListener("message", event => {
      if (event.source !== parent || event.origin !== origin) return;
      const message = event.data;
      if (message?.type === "luvpet-slot-placement") {
        view.sceneCharacter = message.placement;
        resetModelView();
        reportBounds();
      } else if (message?.type === "luvpet-slot-motion" && validMotion(message.call)) {
        motionPlayer()?.sceneMotion(message.call);
      } else if (message?.type === "luvpet-slot-gaze") {
        followModelPointer(message.point);
      } else if (message?.type === "luvpet-slot-pointer") {
        const { action, point } = message;
        if (action !== "move") forwardSpinePointer(action, point, "slot");
        if (action === "down") {
          press = point;
          dragged = beginViewerDrag(point, "slot");
        } else if (action === "move" && press) {
          if (dragged) moveViewerDrag(point, "slot");
          else if (Math.hypot(point.x - press.x, point.y - press.y) > 8) press = null;
        } else if (action === "up" || action === "cancel") {
          const consumed = dragged && endViewerDrag("slot", action === "cancel");
          if (action === "up" && !consumed && press) {
            const button = document.elementFromPoint(point.x, point.y)?.closest("#viewer-menu button, #exapi-bubble button");
            if (button) button.click();
            else view.interactAt?.({ clientX: point.x, clientY: point.y });
          }
          press = null;
          dragged = false;
          viewerDragClick = false;
          reportBounds();
        }
      }
    });
    setInterval(reportBounds, 125);
    window.modelSlots = {
      invokeMotion(call) {
        if (validMotion(call)) parent.postMessage({ type: "luvpet-slot-motion", call }, origin);
      },
    };
    parent.postMessage({ type: "luvpet-slot-ready" }, origin);
    return;
  }

  const host = $("#model-slots-layer");
  const dialog = $("#model-slots-dialog");
  const picker = $("#model-slot-picker");
  const models = $("#model-slot-model");
  const placementInputs = [...dialog.querySelectorAll("[data-slot-position]")];
  const frames = new Map();
  let entries = [], history = [], tracked, hovered, loaded = false;
  let dispatchWindow = 0, dispatches = 0;

  function option(value, title) {
    return new Option(title, value);
  }

  function showEditor() {
    const selected = picker.value || "1";
    picker.replaceChildren(...Array.from({ length: 7 }, (_, index) => {
      const slot = index + 1;
      const role = entries.find(item => item.slot === slot);
      return option(slot, `${slot + 1} · ${role?.name ?? "空槽"}`);
    }));
    picker.value = selected;
    const role = entries.find(item => item.slot === Number(selected));
    const candidates = history.filter(item => item.available || item.id === role?.model);
    models.replaceChildren(option("", "空槽"), ...candidates.map(item => option(item.id, item.name)));
    models.value = role?.model ?? "";
    $("#model-slot-placement").hidden = !role;
    if (role) for (const field of placementInputs) field.value = role.placement[field.dataset.slotPosition];
  }

  function message(frame, data) {
    frame.node.contentWindow?.postMessage(data, frame.origin);
  }

  function position(frame, placement) {
    message(frame, { type: "luvpet-slot-placement", placement });
  }

  function wallpaperGaze(point) {
    if (point) {
      const rect = host.getBoundingClientRect();
      point = { x: point.x - rect.left, y: point.y - rect.top };
    }
    for (const frame of frames.values()) message(frame, { type: "luvpet-slot-gaze", point });
  }

  function render(value) {
    entries = value;
    for (const [slot, frame] of frames) {
      if (entries.some(item => item.slot === slot && item.port === frame.port)) continue;
      if (tracked === frame) tracked = null;
      if (hovered === frame) hovered = null;
      frame.node.remove();
      frames.delete(slot);
    }
    for (const item of entries) {
      let frame = frames.get(item.slot);
      if (!frame) {
        const origin = `http://127.0.0.1:${item.port}`;
        const node = document.createElement("iframe");
        node.title = item.name;
        node.setAttribute("allow", "autoplay");
        node.tabIndex = -1;
        frame = { node, origin, port: item.port, regions: [] };
        frames.set(item.slot, frame);
        node.src = `${origin}/?slot=1`;
        host.append(node);
      }
      frame.placement = item.placement;
      position(frame, frame.placement);
    }
    if (dialog.open) showEditor();
    if (!view.state?.role) updateRoleVisibility();
    return value;
  }

  function slotPoint(point) {
    const rect = host.getBoundingClientRect();
    return { x: point.x - rect.left, y: point.y - rect.top };
  }

  function topSlot(point) {
    return [...frames.values()].reverse().find(frame => frame.ready && frame.regions.some(region => contains(region, point)));
  }

  function hoverAt(point) {
    const local = point && frames.size ? slotPoint(point) : null;
    const target = local ? topSlot(local) : undefined;
    if (target !== hovered) {
      if (hovered) message(hovered, { type: "luvpet-slot-pointer", action: "leave" });
      if (target && !hovered) forwardSpinePointer("leave", null, "scene");
      hovered = target;
    }
    if (hovered) message(hovered, { type: "luvpet-slot-pointer", action: "hover", point: local });
    return Boolean(hovered);
  }

  function forward(action, point) {
    if (!frames.size) return false;
    point = slotPoint(point);
    if (action === "down") tracked = topSlot(point);
    if (!tracked) return false;
    message(tracked, { type: "luvpet-slot-pointer", action, point });
    if (action === "up" || action === "cancel") tracked = null;
    return true;
  }

  function invokeMotion(call, sender) {
    if (!validMotion(call)) return;
    const now = performance.now();
    if (now - dispatchWindow >= 1000) {
      dispatchWindow = now;
      dispatches = 0;
    }
    if (dispatches >= 128) return;
    dispatches++;
    if (sender && motionPlayer()?.sceneMotion(call)) return;
    for (let slot = 1; slot <= 7; slot++) {
      const frame = frames.get(slot);
      if (!frame?.ready || frame === sender || !frame.modelIds?.includes(call.modelId)) continue;
      message(frame, { type: "luvpet-slot-motion", call });
      break;
    }
  }

  addEventListener("message", event => {
    for (const frame of frames.values()) {
      if (event.source !== frame.node.contentWindow || event.origin !== frame.origin) continue;
      if (event.data?.type === "luvpet-slot-bounds" && Array.isArray(event.data.regions)) {
        frame.regions = event.data.regions;
        frame.ready = event.data.ready;
        frame.modelIds = Array.isArray(event.data.modelIds) ? event.data.modelIds.slice(0, 8) : [];
      }
      if (event.data?.type === "luvpet-slot-ready") position(frame, frame.placement);
      if (event.data?.type === "luvpet-slot-motion") invokeMotion(event.data.call, frame);
      break;
    }
  });

  let pointer;
  const stage = $("#stage");
  const editing = () => document.documentElement.classList.contains("scene-edit") &&
    !document.documentElement.classList.contains("scene-preview");
  stage.addEventListener("pointerdown", event => {
    if (pointer != null || !event.isPrimary || event.button !== 0 || view.wallpaper
      || editing() || event.target.closest(menuSelector)) return;
    if (!forward("down", { x: event.clientX, y: event.clientY })) return;
    pointer = event.pointerId;
    stage.setPointerCapture(pointer);
    event.stopImmediatePropagation();
  }, true);
  for (const [name, action] of [["pointermove", "move"], ["pointerup", "up"], ["pointercancel", "cancel"], ["lostpointercapture", "cancel"]]) {
    stage.addEventListener(name, event => {
      if (action === "move" && !view.wallpaper && event.isPrimary && event.pointerType === "mouse") {
        const blocked = editing() || event.target.closest(menuSelector);
        hoverAt(blocked ? null : { x: event.clientX, y: event.clientY });
      }
      if (pointer !== event.pointerId) return;
      forward(action, { x: event.clientX, y: event.clientY });
      if (action !== "move") pointer = null;
      event.stopImmediatePropagation();
    }, true);
  }
  stage.addEventListener("pointerleave", () => hoverAt(null));

  $("#open-model-slots").onclick = safely(async () => {
    history = await api("models");
    showEditor();
    dialog.showModal();
  });
  picker.onchange = showEditor;
  models.onchange = safely(async () => {
    models.disabled = picker.disabled = true;
    try { render(await api("slots", { slot: Number(picker.value), model: models.value || null })); }
    finally { models.disabled = picker.disabled = false; showEditor(); }
  });
  for (const field of placementInputs) {
    const getPlacement = () => Object.fromEntries(placementInputs.map(input => [input.dataset.slotPosition, Number(input.value)]));
    field.oninput = () => {
      const frame = frames.get(Number(picker.value));
      if (frame) position(frame, getPlacement());
    };
    field.onchange = safely(async () => render(await api("slots", { slot: Number(picker.value), placement: getPlacement() })));
  }
  window.modelSlots = { render, forward, hoverAt, wallpaperGaze, invokeMotion, get ownsHover() { return Boolean(hovered); }, get count() { return frames.size; },
    get ready() { return loaded && [...frames.values()].every(frame => frame.ready); } };
  api("slots").then(render).catch(error => toast(error.message)).finally(() => { loaded = true; });
})();
