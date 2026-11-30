"use strict";

(() => {
  const bubble = $("#exapi-bubble");
  const toggle = $("#exapi-enabled");
  const status = $("#exapi-status");
  let timer, pendingChoice;

  function updateStatus(result) {
    if (!result) return;
    toggle.checked = Boolean(result.port);
    status.hidden = !result.port;
    status.textContent = result.port ? `ws://127.0.0.1:${result.port}/api` : "";
  }

  if (!view.petWindow && !view.wallpaper && window.desktopPet?.exapi) {
    $("#settings").addEventListener("close", () => { status.hidden = !toggle.checked; });
    $("#open-settings").addEventListener("click", () => {
      void window.desktopPet.exapi().then(updateStatus).catch(error => toast(error.message));
    });
    toggle.addEventListener("change", safely(async () => {
      toggle.disabled = true;
      try {
        updateStatus(await window.desktopPet.exapi(toggle.checked));
      } catch (error) {
        toggle.checked = !toggle.checked;
        throw error;
      } finally {
        toggle.disabled = false;
      }
    }));
  } else {
    toggle.closest("label").hidden = true;
  }

  function close(choice = -1) {
    clearTimeout(timer);
    bubble.hidden = true;
    bubble.replaceChildren();
    if (pendingChoice) void api("exapi-choice", { token: pendingChoice, choice }).catch(() => {});
    pendingChoice = undefined;
  }

  function position() {
    if (bubble.hidden || !view.model) return;
    const host = $("#canvas-host").getBoundingClientRect();
    const bounds = view.model.getBounds();
    const left = host.left + bounds.x + bounds.width / 2 - bubble.offsetWidth / 2;
    const above = host.top + bounds.y - bubble.offsetHeight - 8;
    bubble.style.left = Math.max(6, Math.min(innerWidth - bubble.offsetWidth - 6, left)) + "px";
    bubble.style.top = Math.max(6, Math.min(innerHeight - bubble.offsetHeight - 6,
      above < 6 ? host.top + bounds.y + 12 : above)) + "px";
  }

  function say(message) {
    close();
    const rgb = value => "#" + value.toString(16).padStart(6, "0");
    const text = document.createElement("p");
    richText(text, message.text);
    bubble.style.color = rgb(message.fg);
    bubble.style.backgroundColor = rgb(message.bg);
    bubble.append(text);
    const choices = document.createElement("div");
    choices.className = "exapi-choices";
    for (const [index, choice] of message.choices.entries()) choices.append(button(choice, "", () => close(index)));
    if (message.duration === -1) choices.append(button("关闭", "", () => close()));
    if (choices.childElementCount) bubble.append(choices);
    pendingChoice = message.token;
    bubble.hidden = false;
    position();
    if (message.duration !== -1) timer = setTimeout(close, message.duration || 3500);
  }

  function richText(node, content) {
    const stack = [{ node }];
    const tags = /<(\/?)(b|i|color|size)(?:=([^<>]{1,22}))?>/gi;
    let offset = 0;
    for (const match of content.matchAll(tags)) {
      const [literal, closing, group, argument] = match;
      const tag = group.toLowerCase();
      const current = stack.at(-1);
      current.node.append(content.slice(offset, match.index));
      offset = match.index + literal.length;
      if (closing && !argument && current.tag === tag) { stack.pop(); continue; }
      const style = argument?.replace(/^(["'])(.*)\1$/, "$2");
      const allowed = !closing && ((tag === "b" || tag === "i") && !argument ||
        tag === "color" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(style ?? "") ||
        tag === "size" && /^\d{1,3}$/.test(style ?? ""));
      if (!allowed) { current.node.append(literal); continue; }
      const span = document.createElement(tag === "b" || tag === "i" ? tag : "span");
      if (tag === "color") span.style.color = style;
      if (tag === "size") span.style.fontSize = `${Math.max(8, Math.min(72, Number(style)))}px`;
      current.node.append(span);
      stack.push({ tag, node: span });
    }
    stack.at(-1).node.append(content.slice(offset));
  }

  async function motion(message) {
    const model = view.model;
    if (message.url) {
      const modern = typeof model.internalModel.coreModel.getParameterCount === "function";
      if (modern !== message.modern) throw new Error("动作文件与模型的 Cubism 版本不匹配。");
      const manager = model.internalModel.motionManager;
      const name = "__luvpet_exapi_motion";
      manager.definitions[name] = [{ [modern ? "File" : "file"]: new URL(message.url, location.href).href }];
      manager.motionGroups[name] = [];
      return model.motion(name, 0, 3);
    }
    if (view.viewerPlayer?.trigger(message.motion)) return;
    const [group, name] = message.motion.split(":", 2);
    const definitions = model.internalModel.motionManager.definitions[group];
    if (Array.isArray(definitions) && definitions.length) {
      if (!name) return model.motion(group, undefined, 3);
      const index = definitions.findIndex((item, index) => {
        const file = (item.File || item.file || "").split(/[\\/]/).at(-1).replace(/\.(motion3\.json|mtn)$/i, "");
        return name === item.Name || name === item.name || name === file || name === String(index);
      });
      if (index >= 0) return model.motion(group, index, 3);
    }
    const track = (currentCostume()?.actions || []).find(action => action.name === message.motion || String(action.id) === message.motion);
    if (!track) throw new Error("未找到指定动作。");
    return applyPlay({ kind: "action", item: track });
  }

  async function receive(message) {
    const surface = view.modelSlot ? "slot" : view.petWindow ? "pet" : view.wallpaper ? "wallpaper" : "manager";
    if (surface !== message.surface) return;
    await view.modelReady;
    const model = view.model;
    if (!model) return;
    switch (message.command) {
      case 11000: say(message); break;
      case 13200: await motion(message); break;
      case 13300: await model.expression(message.index); break;
      case 13301: {
        const expressions = model.internalModel.motionManager.expressionManager;
        if (expressions?.definitions.length) {
          await model.expression((expressions.expressions.indexOf(expressions.currentExpression) + 1) % expressions.definitions.length);
        }
        break;
      }
      case 13302: resetExpression(); break;
      case 13400:
        if (view.petWindow) await window.desktopPet.exapiPosition(message.x, message.y);
        else { view.exapiPosition = message; resetModelView(); }
        break;
      case 13500:
        void playViewerAudio({ sound: message.sound, soundVolume: message.volume, soundDelay: message.delay,
          soundLoop: message.loop, channel: message.channel }, () => view.model === model).catch(error => toast(error.message));
        break;
      case 13501: stopViewerAudio(message.channel); break;
    }
  }

  function clicked(hitArea) {
    if (!view.state?.exapi || !view.model) return;
    void api("exapi-click", { modelId: view.viewerCostume?.modelId || view.catalog.id, hitArea: hitArea || "" }).catch(() => {});
  }
  window.exapiRenderer = { receive, clicked, position, close };
})();
