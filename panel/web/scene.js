"use strict";

(() => {
  if (view.petWindow || view.modelSlot) return;
  const { wallpaper } = view;
  const materialPlacement = { scale: 1, x: 0, y: 0, rotation: 0 };
  const characterPlacement = { ...materialPlacement, scale: .82, y: -.04, useModelPlacement: true };
  const base = () => ({ id: "background", kind: "background", name: "默认背景", color: "default", opacity: 1, visible: true, ...materialPlacement });
  const isBase = layer => layer.id === "background";
  const defaults = () => [
    base(),
    { id: "character", kind: "character", name: "Live2D 角色", opacity: 1, visible: true, ...characterPlacement },
    { id: "sparkles", kind: "effect", name: "星光", effect: "stars", opacity: .65, visible: true, ...materialPlacement },
  ];
  const palettes = {
    default: ["原色", "radial-gradient(ellipse at 50% 82%,#eee0eb,#fbf5f9 75%)"],
    dusk: ["暮色", "radial-gradient(ellipse at 16% 13%,#d3abce 0%,transparent 58%),linear-gradient(160deg,#4b456d,#916786 58%,#f1c5be)"],
    rose: ["樱色", "radial-gradient(ellipse at 70% 10%,#fff7e7,transparent 60%),linear-gradient(155deg,#f5d6e6,#f6e9f2 48%,#dcbbdb)"],
    night: ["夜空", "radial-gradient(ellipse at 85% 8%,#56517f,transparent 60%),linear-gradient(170deg,#171d3e,#3f355e 63%,#966683)"],
    morning: ["晨曦", "linear-gradient(155deg,#fdf1d7,#ffd2bb 55%,#e5adbc)"],
    peach: ["蜜桃", "radial-gradient(ellipse at 66% 13%,#ffeed5,transparent 65%),linear-gradient(145deg,#f4b4ae,#e99aaf)"],
    violet: ["藤紫", "linear-gradient(165deg,#f5eaff,#d5c4f0 52%,#a795d4)"],
    coast: ["海风", "linear-gradient(164deg,#ecf8ff,#a7d9ed 55%,#8baed8)"],
    mint: ["薄荷", "radial-gradient(ellipse at 80% 10%,#f6f9d8,transparent 70%),linear-gradient(150deg,#daf3df,#83c8bb)"],
    forest: ["青森", "linear-gradient(155deg,#152d29,#325a4a 60%,#86a37f)"],
    amber: ["琥珀", "radial-gradient(ellipse at 30% 15%,#fff0b8,transparent 65%),linear-gradient(160deg,#eab56d,#c27a5e)"],
    slate: ["月灰", "linear-gradient(150deg,#f3f1f3,#c6cad4 50%,#8792a5)"],
    stage: ["舞台", "radial-gradient(ellipse at 65% 18%,#bd54a9,transparent 48%),linear-gradient(160deg,#231e49,#583b81 63%,#384a82)"],
  };
  const effectNames = { stars: "星光", meteors: "流星", constellation: "星座", petals: "落樱", snow: "落雪", rain: "细雨", fireflies: "萤火", butterflies: "蝴蝶", bubbles: "泡泡", confetti: "彩纸", bokeh: "柔光", notes: "音符" };
  const filters = { mono: ["黑白", "grayscale(1)"], sepia: ["复古", "sepia(.8)"], blur: ["柔焦", "blur(5px)"],
    contrast: ["高对比", "contrast(1.35)"], vivid: ["鲜明", "saturate(1.55)"], dusk: ["冷色", "hue-rotate(24deg) saturate(.85)"] };
  effectNames.spectrum = "音频频谱";
  // Always restore the original, opaque bottom layer, including older saved scenes.
  function normalize(saved) {
    if (!Array.isArray(saved) || saved.length > 12 || saved.filter(layer => layer?.kind === "character").length !== 1) return defaults();
    const ids = new Set(["background"]);
    const content = saved.filter(layer => {
      if (!layer || ids.has(layer.id) || !["character", "background", "image", "video", "effect", "filter", "web", "widget"].includes(layer.kind)) return false;
      if (layer.kind === "effect" && !effectNames[layer.effect]) return false;
      if (layer.kind === "filter" && !filters[layer.filter]) return false;
      if (layer.kind === "widget" && !window.sceneWidgets.clocks[layer.widget]) return false;
      ids.add(layer.id); return true;
    });
    // Reserve room for the character if a scene from an older build omitted the base.
    if (content.length > 11) content.splice(content.findIndex(layer => layer.kind !== "character"), 1);
    return [base(), ...content.map(layer => ({ ...layer,
      rotation: Number.isFinite(layer.rotation) ? wrapRotation(layer.rotation) : 0,
    }))];
  }
  let layers = defaults();
  let selected = "character", visible = !wallpaper, engine;
  let saveTimer, saving = Promise.resolve(), firstFrameSent = false;
  const nodes = new Map(), effects = new Map(), panoramas = new Map(), widgets = new Map();
  const identifier = () => crypto.randomUUID();
  const host = $("#scene-layers");
  const loaded = api("scene").then(data => { layers = normalize(data); render(); });
  loaded.catch(error => toast(error.message));
  function restore(scene) {
    const previous = layers;
    layers = normalize(scene);
    if (!save()) { layers = previous; throw new Error("无法保存当前壁纸配置。"); }
    selected = "character";
    render();
    drawStack();
  }
  function message(text = "") {
    $("#scene-message").textContent = text;
    $("#scene-message").hidden = !text;
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => commit().catch(error => message(error.message)), 180);
    return true;
  }
  function commit() {
    clearTimeout(saveTimer);
    const snapshot = JSON.parse(JSON.stringify(layers));
    saving = saving.catch(() => {}).then(() => api("scene", { layers: snapshot }));
    return saving;
  }
  function applyNode(layer, node, index) {
    node.style.zIndex = index + 1;
    node.style.opacity = layer.visible ? layer.opacity : 0;
    if (layer.kind === "character") {
      node.style.pointerEvents = layer.visible && layer.opacity > 0 ? "auto" : "none";
      $("#model-slots-layer").style.zIndex = index + 1;
      setSceneCharacterTransform(layer);
      return;
    }
    node.style.transform = layer.panorama || layer.kind === "filter" ? "none" :
      "translate(" + layer.x * 100 + "%," + layer.y * 100 + "%) rotate(" + layer.rotation + "deg) scale(" + layer.scale + ")";
  }
  function particleOptions(type) {
    const particles = {
      number: { value: 28, density: { enable: false } }, color: { value: "#d38bb0" },
      shape: { type: "circle" }, opacity: { value: { min: .25, max: .85 }, animation: { enable: true, speed: .5, sync: false } },
      size: { value: { min: 1, max: 3 } }, move: { enable: true, speed: .5, direction: "none", outModes: { default: "out" } },
      links: { enable: false }, collisions: { enable: false },
    };
    if (type === "stars") {
      particles.shape = { type: "star", options: { star: { sides: 4 } } };
      particles.color.value = ["#ce82a7", "#bd9a55", "#ffffff"];
      particles.size.value = { min: 2, max: 5 };
      particles.move.speed = .18;
    } else if (type === "petals") {
      particles.shape = { type: "image", options: { image: { src: "/petal.svg", width: 20, height: 14 } } };
      particles.size.value = { min: 4, max: 8 };
      particles.move = { enable: true, speed: .8, direction: "bottom-left", outModes: { default: "out" } };
      particles.rotate = { value: { min: 0, max: 360 }, animation: { enable: true, speed: 3, sync: false } };
    } else if (type === "snow") {
      particles.number.value = 42; particles.color.value = ["#ffffff", "#d2dbe9"];
      particles.move = { enable: true, speed: .6, direction: "bottom", outModes: { default: "out" } };
    } else if (type === "rain") {
      particles.number.value = 48; particles.color.value = "#8faac7";
      particles.shape.type = "line"; particles.size.value = { min: 6, max: 12 };
      particles.stroke = { width: 1, color: { value: "#8faac7" } };
      particles.rotate = { value: 105 };
      particles.opacity = { value: .5 };
      particles.move = { enable: true, speed: 7, direction: "bottom-left", straight: true, outModes: { default: "out" } };
    } else if (type === "bubbles") {
      particles.number.value = 18; particles.color.value = ["#b9a3d6", "#96bdce", "#dc9bb9"];
      particles.stroke = { width: 1, color: { value: ["#b9a3d6", "#96bdce", "#dc9bb9"] } };
      particles.size.value = { min: 7, max: 19 };
      particles.move = { enable: true, speed: .5, direction: "top", outModes: { default: "out" } };
    } else if (type === "fireflies") {
      particles.number.value = 22; particles.color.value = ["#b4cf77", "#e0c05c"];
      particles.move.speed = .35;
    } else if (type === "confetti") {
      particles.number.value = 34; particles.shape.type = "square";
      particles.color.value = ["#e28aaf", "#a38bc5", "#86bfc7", "#e7c566"];
      particles.size.value = { min: 2, max: 5 };
      particles.rotate = { value: { min: 0, max: 360 }, animation: { enable: true, speed: 5, sync: false } };
      particles.move = { enable: true, speed: 1, direction: "bottom", outModes: { default: "out" } };
    } else if (type === "meteors") {
      particles.number.value = 9;
      particles.shape.type = "line"; particles.size.value = { min: 12, max: 25 };
      particles.stroke = { width: 1.5, color: { value: ["#bda7df", "#d797b8", "#ffffff"] } };
      particles.rotate = { value: 135 };
      particles.move = { enable: true, speed: 5, direction: "bottom-left", straight: true, outModes: { default: "out" } };
    } else if (type === "constellation") {
      particles.number.value = 30;
      particles.color.value = ["#b294c9", "#d19cb5"];
      particles.size.value = { min: 1, max: 2 };
      particles.move.speed = .2;
      particles.links = { enable: true, distance: 110, color: "#b29bc5", opacity: .35, width: .7 };
    } else if (type === "bokeh") {
      particles.number.value = 13;
      particles.shape = { type: "image", options: { image: { src: "/bokeh.svg", width: 64, height: 64 } } };
      particles.size.value = { min: 14, max: 35 };
      particles.move.speed = .2;
    } else if (type === "butterflies" || type === "notes") {
      particles.number.value = type === "butterflies" ? 12 : 18;
      particles.shape = { type: "image", options: { image: { src: type === "butterflies" ? "/butterfly.svg" : "/note.svg", width: 32, height: 32 } } };
      particles.size.value = { min: 5, max: type === "butterflies" ? 11 : 9 };
      particles.rotate = { value: { min: -25, max: 25 }, animation: { enable: true, speed: .8, sync: false } };
      particles.move = { enable: true, speed: .45, direction: "top", outModes: { default: "out" } };
    }
    particles.shape.fill = !["bubbles", "rain", "meteors"].includes(type);
    return { autoPlay: false, fullScreen: { enable: false }, detectRetina: false, fpsLimit: 30,
      pauseOnBlur: false, pauseOnOutsideViewport: false,
      interactivity: { events: { onClick: { enable: false }, onHover: { enable: false }, resize: { enable: true } } }, particles };
  }
  function syncEffect(layer) {
    const effect = effects.get(layer.id);
    if (!effect) return;
    if (visible && !document.hidden && layer.visible && layer.opacity > 0) effect.play();
    else effect.pause();
  }
  async function makeParticles(node, layer) {
    if (layer.effect === "spectrum") {
      const canvas = document.createElement("canvas");
      node.append(canvas);
      const context = canvas.getContext("2d");
      let timer, bins = new Uint8Array(0);
      const draw = () => {
        const width = canvas.clientWidth, height = canvas.clientHeight;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        context.clearRect(0, 0, width, height);
        const input = window.sceneWidgets.analyser || analyser;
        if (!input) return;
        if (bins.length !== input.frequencyBinCount) bins = new Uint8Array(input.frequencyBinCount);
        input.getByteFrequencyData(bins);
        const count = Math.min(42, bins.length), bar = width / (count + 4);
        context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#a55375";
        for (let index = 0; index < count; index++) {
          const size = bins[index] * height / 900;
          context.fillRect((index + 2) * bar, height * .94 - size, bar * .62, size);
        }
      };
      const pause = () => { clearInterval(timer); timer = undefined; context.clearRect(0, 0, canvas.width, canvas.height); };
      effects.set(layer.id, { play() { timer ??= setInterval(draw, 40); }, pause, destroy: pause });
      return;
    }
    try {
      // Lazy-load once; no CDN or network access is needed on the phone.
      engine ||= (async () => {
        for (const src of ["/tsparticles.engine.min.js", "/tsparticles.slim.bundle.min.js"]) {
          await new Promise((resolve, reject) => {
            const script = document.createElement("script"); script.src = src;
            script.onload = resolve; script.onerror = reject; document.head.append(script);
          });
        }
        await loadSlim(tsParticles);
        return tsParticles;
      })();
      const particles = await engine;
      if (nodes.get(layer.id) !== node) return;
      const effect = await particles.load({ id: node.id, element: node, options: particleOptions(layer.effect) });
      if (nodes.get(layer.id) !== node) { effect?.destroy(); return; }
      effects.set(layer.id, effect);
      syncEffect(layers.find(item => item.id === layer.id));
    } catch (error) { console.error("Particle layer failed", error); message("特效加载失败，请重新打开应用。"); }
  }
  function render() {
    const alive = new Map(layers.map(layer => [layer.id, `${layer.kind}:${layer.media ?? ""}:${Boolean(layer.panorama)}:${layer.widget ?? ""}`]));
    for (const [id, node] of nodes) {
      if (alive.get(id) === node.dataset.source) continue;
      if (node instanceof HTMLVideoElement) { node.pause(); node.removeAttribute("src"); node.load(); }
      panoramas.get(id)?.dispose(); panoramas.delete(id);
      widgets.get(id)?.dispose(); widgets.delete(id);
      effects.get(id)?.destroy(); effects.delete(id);
      node.remove(); nodes.delete(id);
    }
    layers.forEach((layer, index) => {
      if (layer.kind === "character") { applyNode(layer, $("#canvas-host"), index); return; }
      let node = nodes.get(layer.id);
      if (!node) {
        const element = layer.panorama ? "div" : layer.kind === "video" ? "video" : layer.kind === "image" ? "img" : layer.kind === "web" ? "iframe" : "div";
        node = document.createElement(element);
        node.dataset.source = alive.get(layer.id);
        node.className = "scene-layer";
        nodes.set(layer.id, node);
        host.append(node);
        if (layer.kind === "effect") { node.id = "particles-" + layer.id; makeParticles(node, layer); }
        if (layer.kind === "widget") widgets.set(layer.id, window.sceneWidgets.create(node, layer));
        if (layer.kind === "web") { node.sandbox = "allow-scripts"; node.title = "网页背景"; }
        if (layer.panorama) {
          const panorama = window.createPanoramaLayer(node, layer.kind === "video", () => message("全景素材加载失败"));
          panorama.src = "/api/scene-media/" + encodeURIComponent(layer.media);
          panoramas.set(layer.id, panorama);
        } else if (layer.kind === "video") {
          node.muted = true; node.loop = true; node.playsInline = true;
        }
        if (layer.media && !layer.panorama && layer.kind !== "widget") {
          node.src = "/api/scene-media/" + encodeURIComponent(layer.media);
          node.addEventListener("error", () => message("壁纸素材已失效，请重新添加。"));
        }
      }
      if (layer.kind === "background") node.style.background = palettes[layer.color]?.[1] || palettes.default[1];
      if (layer.kind === "filter") node.style.backdropFilter = filters[layer.filter][1];
      applyNode(layer, node, index);
      panoramas.get(layer.id)?.update(layer, visible && layer.visible);
      widgets.get(layer.id)?.update(layer, visible && layer.visible);
      if (layer.kind === "effect") syncEffect(layer);
      if (layer.kind === "video" && !layer.panorama) {
        if (visible && layer.visible) node.play().catch(() => {});
        else node.pause();
      }
    });
  }
  function setVisible(show) {
    visible = show;
    render();
  }
  function current() { return layers.find(layer => layer.id === selected) || layers[0]; }
  function editSelected() {
    const layer = current();
    $("#scene-selected").textContent = layer.name;
    for (const [name, value] of [["opacity", layer.opacity * 100], ["scale", layer.scale * 100], ["x", layer.x * 100], ["y", layer.y * 100]]) {
      $("#scene-" + name).value = Math.round(value);
    }
    $("#scene-opacity-value").textContent = Math.round(layer.opacity * 100) + "%";
    $("#scene-scale-value").textContent = Math.round(layer.scale * 100) + "%";
    $("#scene-rotation").value = Math.round(layer.rotation);
    $("#scene-rotation-value").textContent = Math.round(layer.rotation) + "°";
    $("#scene-rotation-row").hidden = $("#scene-scale-row").hidden = $(".scene-position").hidden = layer.kind === "background";
    $("#scene-opacity-row").hidden = isBase(layer);
    $("#scene-base-note").hidden = !isBase(layer);
    $("#scene-widget-text-row").hidden = layer.widget !== "reminder";
    if (layer.widget === "reminder" && document.activeElement !== $("#scene-widget-text")) $("#scene-widget-text").value = layer.text ?? "";
  }
  function drawStack() {
    const fragment = document.createDocumentFragment();
    [...layers].reverse().forEach(layer => {
      const row = document.createElement("li");
      row.className = layer.id === selected ? "selected" : "";
      const visibility = button("", "layer-eye", () => {
        layer.visible = !layer.visible; update();
      });
      setControlIcon(visibility, layer.visible ? "eye" : "eye-off");
      visibility.setAttribute("aria-label", (layer.visible ? "隐藏" : "显示") + layer.name);
      visibility.setAttribute("aria-pressed", String(layer.visible));
      visibility.disabled = isBase(layer);
      if (isBase(layer)) visibility.setAttribute("aria-label", "默认背景固定保留");
      const choose = button(layer.name, "layer-select", () => { selected = layer.id; $("#scene-adjust-section").open = true; drawStack(); });
      choose.setAttribute("aria-pressed", String(layer.id === selected));
      row.append(visibility, choose);
      for (const [icon, direction] of [["up", 1], ["down", -1]]) {
        const index = layers.indexOf(layer);
        const move = button("", "layer-order", () => {
          [layers[index], layers[index + direction]] = [layers[index + direction], layers[index]];
          update();
        });
        setControlIcon(move, icon);
        move.disabled = isBase(layer) || index + direction < 1 || index + direction >= layers.length;
        move.setAttribute("aria-label", (direction === 1 ? "上移" : "下移") + layer.name);
        row.append(move);
      }
      if (layer.kind !== "character" && !isBase(layer)) {
        const remove = button("", "layer-remove", () => {
          layers = layers.filter(item => item.id !== layer.id);
          if (selected === layer.id) selected = "character";
          update();
        });
        setControlIcon(remove, "trash");
        remove.setAttribute("aria-label", "删除" + layer.name); row.append(remove);
      }
      fragment.append(row);
    });
    $("#scene-stack").textContent = "";
    $("#scene-stack").append(fragment);
    editSelected();
  }
  function update() { save(); render(); drawStack(); }
  const displaySelect = $("#scene-display");
  async function refreshDisplays(id) {
    const result = await window.desktopPet?.wallpaperDisplay?.(id);
    if (!result) return;
    displaySelect.replaceChildren(new Option("跟随主显示器", "primary"), ...result.displays.map(display =>
      new Option(`${display.label} · ${display.width} × ${display.height}${display.primary ? " · 主屏" : ""}`, String(display.id))));
    displaySelect.value = String(result.selected);
    view.wallpaperDisplayId = result.displayId;
    $("#scene-display-section").hidden = result.displays.length < 2;
    renderState();
  }
  displaySelect.onchange = safely(async () => {
    const selected = displaySelect.value;
    await refreshDisplays(selected === "primary" ? selected : Number(selected));
  });

  async function openEditor() {
    void refreshDisplays().catch(error => message(error.message));
    if (!view.model) return;
    await loaded;
    $("#settings").close();
    document.documentElement.classList.add("scene-edit");
    $("#scene-editor").hidden = false;
    window.dispatchEvent(new Event("scene-editor-change"));
    drawStack();
  }
  $("#edit-scene").onclick = openEditor;
  $("#scene-back").onclick = () => {
    $("#scene-choices").hidden = true;
    document.documentElement.classList.remove("scene-edit", "scene-preview");
    $("#scene-editor").hidden = true;
    $("#scene-preview").setAttribute("aria-pressed", "false");
    $("#scene-preview .control-label").textContent = "预览";
    window.dispatchEvent(new Event("scene-editor-change"));
  };
  $("#scene-preview").onclick = () => {
    const on = document.documentElement.classList.toggle("scene-preview");
    $("#scene-preview .control-label").textContent = on ? "编辑" : "预览";
    $("#scene-preview").setAttribute("aria-pressed", String(on));
    if (!on) showPetMenu(false);
  };
  for (const name of ["opacity", "scale", "x", "y", "rotation"]) {
    $("#scene-" + name).oninput = (event) => {
      if (isBase(current())) return;
      current()[name] = Number(event.target.value) / (name === "rotation" ? 1 : 100);
      render(); editSelected();
    };
    $("#scene-" + name).onchange = save;
  }
  function addEffect(effect, name, kind = "effect") {
    if (layers.length >= 12) return message("最多可放置 12 个图层。");
    if (layers.filter(layer => layer.kind === "effect").length >= 3) return message("最多同时使用 3 层特效，减少发热与耗电。");
    const layer = { id: identifier(), kind, [kind]: effect, name, opacity: .8, visible: true, ...materialPlacement };
    layers.push(layer);
    selected = layer.id; $("#scene-choices").hidden = true; update(); message();
  }
  $("#scene-add-effect").onclick = () => {
    const choices = $("#scene-choices");
    choices.hidden = !choices.hidden;
    if (choices.hidden) return;
    $("#scene-choices-title").textContent = "选择特效";
    const grid = $("#scene-choice-grid");
    const content = document.createElement("div");
    content.className = "scene-choice-grid";
    for (const [effect, name] of Object.entries(effectNames)) {
      const choice = button(name, "scene-choice", () => addEffect(effect, name));
      choice.dataset.type = effect;
      content.append(choice);
    }
    for (const [filter, [name]] of Object.entries(filters)) {
      content.append(button(name, "scene-choice", () => addEffect(filter, name, "filter")));
    }
    grid.replaceChildren(content);
    choices.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  $("#scene-add-widget").onclick = () => {
    const choices = $("#scene-choices");
    choices.hidden = false;
    $("#scene-choices-title").textContent = "添加小部件";
    $("#scene-choice-grid").replaceChildren(...Object.entries(window.sceneWidgets.clocks).map(([widget, name]) =>
      button(name, "scene-choice", () => {
        if (layers.length >= 12) return message("最多可放置 12 个图层。");
        if (widget === "music") $("#scene-music-file").click();
        else addWidget(widget);
      })));
  };
  function addWidget(widget, media) {
    const id = identifier();
    layers.push({ id, kind: "widget", widget, name: window.sceneWidgets.clocks[widget], opacity: 1, visible: true,
      ...materialPlacement, y: -.28, ...(media ? { media } : {}) });
    selected = id;
    $("#scene-choices").hidden = true;
    update(); message();
  }
  $("#scene-widget-text").oninput = event => {
    if (current().widget !== "reminder") return;
    current().text = event.target.value;
    render(); save();
  };
  // Keep the framebuffer size steady during gestures.
  const stage = $("#stage"), fingers = new Map();
  let gesture, dragged = false, changed = false;
  const editing = () => document.documentElement.matches(".scene-edit:not(.scene-preview)");
  function gestureLayer(event) {
    if (wallpaper || !view.model || !document.documentElement.matches(".scene-edit, .immersive-preview") ||
        event.target.closest("button, #subtitle, #pet-menu")) return;
    const layer = document.documentElement.classList.contains("scene-edit") ? current() : layers.find(item => item.kind === "character");
    if (!isBase(layer)) return layer;
  }
  function paintLayer(layer) {
    const node = layer.kind === "character" ? $("#canvas-host") : nodes.get(layer.id);
    if (node) applyNode(layer, node, layers.indexOf(layer));
    panoramas.get(layer.id)?.update(layer, visible && layer.visible);
    if (!$("#scene-editor").hidden && layer === current()) editSelected();
  }
  const cancelRotation = bindRotationGestures(stage, {
    target: gestureLayer,
    readAngle: layer => layer.rotation,
    rotate: (layer, angle) => { layer.rotation = angle; paintLayer(layer); },
    reset: layer => {
      Object.assign(layer, layer.kind === "character" ? characterPlacement : materialPlacement);
      paintLayer(layer);
      save();
    },
    start: () => {
      fingers.clear();
      gesture = null;
      if (changed) save();
      changed = false;
    },
    finish: rotated => { if (rotated) save(); },
  });
  function beginGesture(layer) {
    const points = [...fingers.values()];
    if (!points.length) { gesture = null; return; }
    gesture = { id: layer.id, x: layer.x, y: layer.y, scale: layer.scale,
      center: points.length === 2 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : points[0],
      distance: points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0 };
  }
  stage.addEventListener("pointerdown", event => {
    const layer = layers.find(item => item.id === gesture?.id) || gestureLayer(event);
    if (!layer || event.altKey || event.button !== 0) return;
    if (!fingers.size) dragged = changed = false;
    if (fingers.size >= 2) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    beginGesture(layer);
    if (editing() || fingers.size === 2) {
      for (const id of fingers.keys()) stage.setPointerCapture(id);
      event.preventDefault();
      event.stopPropagation();
    }
  });
  stage.addEventListener("pointermove", event => {
    if (!fingers.has(event.pointerId) || !gesture) return;
    event.preventDefault();
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const layer = layers.find(item => item.id === gesture.id);
    if (!layer || isBase(layer)) return;
    const points = [...fingers.values()].slice(0, 2), bounds = stage.getBoundingClientRect();
    const center = points.length === 2 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : points[0];
    if (!dragged && points.length === 1 && !editing() && Math.hypot(center.x - gesture.center.x, center.y - gesture.center.y) < 5) return;
    if (!dragged) {
      dragged = true;
      for (const id of fingers.keys()) stage.setPointerCapture(id);
    }
    const distance = points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    layer.scale = clamp(gesture.scale * (gesture.distance > 0 ? distance / gesture.distance : 1), .3, 3);
    const ratio = layer.scale / gesture.scale;
    layer.x = clamp((center.x - bounds.left - bounds.width / 2 - (gesture.center.x - bounds.left - bounds.width / 2 - gesture.x * bounds.width) * ratio) / bounds.width, -.8, .8);
    layer.y = clamp((center.y - bounds.top - bounds.height / 2 - (gesture.center.y - bounds.top - bounds.height / 2 - gesture.y * bounds.height) * ratio) / bounds.height, -.8, .8);
    changed = true;
    paintLayer(layer);
  });
  function endGesture(event) {
    if (event.type === "lostpointercapture" && event.target !== stage) return;
    if (!fingers.delete(event.pointerId)) return;
    const layer = layers.find(item => item.id === gesture?.id);
    if (layer) beginGesture(layer);
    if (!fingers.size && changed) save();
  }
  window.addEventListener("pointerup", endGesture, true);
  window.addEventListener("pointercancel", endGesture, true);
  stage.addEventListener("lostpointercapture", endGesture);
  stage.addEventListener("click", (event) => {
    if (!dragged) return;
    dragged = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  stage.addEventListener("wheel", event => {
    const layer = gestureLayer(event);
    if (!layer || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    layer.scale = Math.min(3, Math.max(.3, layer.scale * Math.exp(-event.deltaY / 700)));
    paintLayer(layer); save();
  }, { passive: false });
  for (const type of ["image", "video", "panorama", "web"]) {
    const picker = $("#scene-" + type + "-file");
    $("#scene-add-" + type).onclick = () => picker.click();
    picker.onchange = (event) => importMedia(event, type);
  }
  $("#scene-music-file").onchange = event => importMedia(event, "music");
  async function importMedia(event, type) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (layers.length >= 12) return message("最多可放置 12 个图层。");
    const video = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", avi: "video/x-msvideo", wmv: "video/x-ms-wmv" };
    const extension = file.name.split(".").at(-1).toLowerCase();
    const isImage = ["image/png", "image/jpeg", "image/webp"].includes(file.type);
    const html = ["html", "htm", "xhtml"].includes(extension);
    const audioType = { mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav" };
    const mime = type === "music" ? audioType[extension] : type === "web" ? html && "text/html" : type === "image" ? isImage && file.type :
      type === "panorama" && isImage ? file.type : video[extension];
    if (!mime) return message("请选择受支持的背景素材。");
    if (file.size > 64 * 1024 * 1024) return message("单个素材请控制在 64 MB 以内。");
    const id = identifier();
    try {
      const result = await fetch("/api/scene-media", { method: "POST", headers: {
        "X-Studio-Request": "1", "Content-Type": mime,
      }, body: file });
      const upload = await result.json();
      if (!result.ok) throw new Error(upload.error);
      if (type === "music") { addWidget("music", upload.media); return; }
      const layer = { id, media: upload.media, kind: type === "web" ? "web" : mime.startsWith("video/") ? "video" : "image",
        panorama: type === "panorama",
        name: file.name, opacity: 1, visible: true, ...materialPlacement };
      layers.splice(Math.max(1, layers.findIndex(item => item.kind === "character")), 0, layer);
      selected = id; update(); message();
    } catch (error) { message(error.message || "素材读取或保存失败，请重新添加。"); }
  }
  $("#apply-wallpaper").onclick = safely(async () => {
    const control = $("#apply-wallpaper");
    control.disabled = true;
    try {
      await loaded;
      const output = await window.desktopPet.wallpaperDisplay();
      if (output.active) await window.desktopPet.toggleWallpaper(output.displayId);
      else await window.desktopPet.applyWallpaper(layers, output.displayId);
      await refreshDisplays();
      view.state = await api("state");
      renderState();
    } finally { control.disabled = false; }
  });

  $("#scene-apply").onclick = safely(async () => {
    if (!window.desktopPet) {
      await commit();
      $("#scene-back").click();
      setImmersive(true);
      return;
    }
    const control = $("#scene-apply");
    control.disabled = true;
    try {
      const output = await window.desktopPet.wallpaperDisplay();
      await commit();
      await window.desktopPet.applyWallpaper(layers, output.displayId);
      $("#scene-back").click();
      view.state = await api("state");
      renderState();
    } finally { control.disabled = false; }
  });
  document.addEventListener("visibilitychange", () => setVisible(wallpaper || !document.hidden));
  window.sceneLayers = {
    setVisible, get layers() { return JSON.parse(JSON.stringify(layers)); }, open: openEditor, restore, commit,
    async selectCharacterModel(model, currentModel, switched) {
      await loaded.catch(() => {});
      if (wallpaper || !currentModel()) return;
      try {
        const owner = localStorage.getItem("luvpet-scene-character-model");
        switched ||= Boolean(owner && owner !== model);
        localStorage.setItem("luvpet-scene-character-model", model);
      } catch { /* The live renderer still tracks model changes. */ }
      if (!switched) return;
      cancelRotation();
      for (const id of [...fingers.keys()]) {
        fingers.delete(id);
        if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
      }
      gesture = null;
      dragged = changed = false;
      const layer = layers.find(item => item.kind === "character");
      Object.assign(layer, characterPlacement);
      paintLayer(layer);
      commit().catch(error => message(error.message));
    },
    receive(value, external = false) {
      if (wallpaper || external) {
        clearTimeout(saveTimer);
        layers = normalize(value);
        render();
        if (external) drawStack();
      }
    },
    async firstFrame() {
      if (!wallpaper || firstFrameSent) return;
      firstFrameSent = true;
      await loaded.catch(() => {});
      setVisible(true);
      const deadline = performance.now() + 2100;
      while (performance.now() < deadline && (!window.modelSlots?.ready || layers.some(layer => {
        const node = nodes.get(layer.id);
        return layer.visible && layer.media && (layer.panorama ? !panoramas.get(layer.id)?.ready :
          layer.kind === "video" ? node?.readyState < 2 : layer.kind === "image" && !node?.complete);
      }))) await new Promise(resolve => setTimeout(resolve, 40));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.desktopPet.wallpaperFirstFrame();
    },
  };
  render();
})();
