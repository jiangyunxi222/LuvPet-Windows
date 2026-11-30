"use strict";

const $ = (selector) => document.querySelector(selector);
const labels = { action: "动作", expression: "表情", costume: "衣装", voice: "语音", favorites: "收藏" };
const loopKinds = ["action", "expression", "voice", "costume"];
const directions = { body: "正面动作", left: "左向动作", right: "右向动作", other: "其他动作" };
const actionTriggers = {
  tap: "点击", swipe: "滑动", drag: "拖动", hold: "按住", menu: "菜单",
  parameter: "参数触发", area: "区域触发", manual: "手动播放",
};
const view = {
  catalog: null, state: null, tab: "action", importRevision: 0,
  onlyFavorites: false, favoriteCategory: "all", request: 0, model: null,
  petWindow: document.documentElement.hasAttribute("data-desktop-pet"), modelSize: null,
  wallpaper: document.documentElement.hasAttribute("data-wallpaper"),
  modelSlot: document.documentElement.hasAttribute("data-model-slot"),
  app: null, mouthIds: [], mouth: 0, thumbnails: new Map(), visibleVoice: null,
  currentAction: null, currentExpression: null, modelKey: null, volume: null,
  switchingCostume: false, desiredCostume: null, modelReady: Promise.resolve(),
  itemsSignature: "", listContext: "", scrollPositions: new Map(),
};
const subtitle = $("#subtitle");
const subtitleDrag = enableCaptionDrag(subtitle, () => view.sizePreview ?? {
  x: 0, y: 0, width: subtitle.parentElement.clientWidth, height: subtitle.parentElement.clientHeight,
});
const audio = new Audio();
audio.preload = "metadata";
let audioContext;
let analyser;
let audioData;
let toastTimer;
let actionTimer;
let audioGeneration = 0;
let thumbnailBusy = false;
let closeSpineMenu;
let preferenceQueue = Promise.resolve();
const pendingPreferences = new Map();
window.viewerInteraction.setBirthdaySource(() => view.state?.workshopBirthday);

function preferenceValue(key) {
  return pendingPreferences.has(key) ? pendingPreferences.get(key).value : view.state.settings[key];
}

async function savePreference(key, value) {
  const change = { value };
  pendingPreferences.set(key, change);
  renderState();
  const request = preferenceQueue.then(() => api("preference", { key, value }));
  preferenceQueue = request.catch(() => {});
  try {
    const state = await request;
    if (state.sequence >= view.state.sequence) view.state = state;
  } finally {
    if (pendingPreferences.get(key) === change) pendingPreferences.delete(key);
    renderState();
  }
}

function toast(message) {
  clearTimeout(toastTimer);
  $("#toast").textContent = message;
  $("#toast").classList.add("visible");
  toastTimer = setTimeout(() => $("#toast").classList.remove("visible"), 3300);
}

function showWallpaperResult(applied) {
  $("#wallpaper-result-title").textContent = applied ? "壁纸已应用" : "壁纸已退出";
  $("#wallpaper-result-message").textContent = applied ? "已设为动态壁纸。" : "已恢复桌面的原壁纸。";
  if (!$("#wallpaper-result").open) $("#wallpaper-result").showModal();
}

async function api(path, data, keepalive = false) {
  const response = await fetch(`/api/${path}`, data === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Studio-Request": "1" },
    body: JSON.stringify(data),
    keepalive,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "操作未能完成，请重试");
  return result;
}

const pendingVariableSaves = new Map();
async function loadViewerVariables(record) {
  if (!record) return undefined;
  const path = "workshop-variables/" + encodeURIComponent(record);
  await pendingVariableSaves.get(record);
  return {
    saved: await api(path).catch(error => { console.warn(error); return {}; }),
    update(scope, changes) {
      const save = () => api(path, {scope, changes}, true).catch(console.warn);
      const previous = pendingVariableSaves.get(record);
      const pending = previous ? previous.then(save) : save();
      pendingVariableSaves.set(record, pending);
      pending.finally(() => {
        if (pendingVariableSaves.get(record) === pending) pendingVariableSaves.delete(record);
      });
    },
  };
}

function safely(callback) {
  return (...arguments_) => Promise.resolve(callback(...arguments_)).catch((error) => toast(error.message));
}

function currentCostume() {
  return view.catalog?.costumes.find((costume) => costume.id === view.state?.settings.costume);
}

function setControlIcon(holder, name) {
  const namespace = "http://www.w3.org/2000/svg";
  let glyph = holder.firstElementChild;
  if (!glyph?.classList.contains("control-icon")) {
    glyph = document.createElementNS(namespace, "svg");
    glyph.classList.add("control-icon");
    glyph.setAttribute("viewBox", "0 0 24 24");
    glyph.setAttribute("aria-hidden", "true");
    glyph.append(document.createElementNS(namespace, "use"));
    holder.prepend(glyph);
  }
  const symbol = "control-icons.svg#" + name;
  const use = glyph.firstElementChild;
  if (use.getAttribute("href") !== symbol) use.setAttribute("href", symbol);
}

for (const holder of document.querySelectorAll("[data-icon]")) setControlIcon(holder, holder.dataset.icon);

function actionTypes(item) {
  const triggers = Array.isArray(item.triggerTypes) ? item.triggerTypes.filter(type => Object.hasOwn(actionTriggers, type)) : [];
  return triggers.length ? triggers : ["manual"];
}

function favoriteSet() {
  return new Set(view.state?.settings.favorites || []);
}

function itemList(kind) {
  if (!view.catalog) return [];
  if (kind === "voice") return view.catalog.voices.filter(voice => !voice.costumeIds || voice.costumeIds.includes(currentCostume()?.id));
  if (kind === "costume") return view.catalog.costumes;
  return currentCostume()?.[kind === "action" ? "actions" : "expressions"] || [];
}

function asset(path) {
  return `/assets/${view.catalog.id}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function makeItem(item, kind, favorites) {
  const card = document.createElement("article");
  card.className = "item-card";
  card.dataset.kind = kind;
  card.dataset.item = String(item.id);
  const playing = kind === "voice" ? view.visibleVoice?.id === item.id : kind === "action" ? view.currentAction?.id === item.id : kind === "expression" ? view.currentExpression === item.id : false;
  card.classList.toggle("playing", playing);
  const wearing = kind === "costume" && item.id === currentCostume().id;
  card.classList.toggle("wearing", wearing);
  const main = document.createElement("button");
  main.className = "item-main";
  main.disabled = Boolean(view.switchingCostume && kind !== "costume");
  main.title = item.name;
  main.setAttribute("aria-label", (kind === "costume" ? "换上" : kind === "expression" ? "应用" : "播放") + item.name);
  main.addEventListener("click", safely(() => playItem(kind, item)));
  const title = document.createElement("strong");
  title.textContent = item.name || `语音 ${item.id + 1}`;
  if (kind === "voice") {
    const play = document.createElement("span");
    play.className = "voice-play";
    setControlIcon(play, playing ? "pause" : "play");
    const copy = document.createElement("span");
    copy.className = "voice-copy";
    const detail = document.createElement("small");
    detail.textContent = `${Math.round(item.duration)} 秒`;
    copy.append(title, detail);
    main.append(play, copy);
  } else if (kind === "costume") {
    const picture = document.createElement("span");
    picture.className = "costume-picture";
    picture.dataset.costume = String(item.id);
    const thumbnail = view.thumbnails.get(`${view.catalog.id}:${item.id}`) || item.thumbnail;
    if (thumbnail) {
      const image = document.createElement("img");
      image.src = thumbnail;
      image.alt = item.name;
      image.loading = "lazy";
      image.addEventListener("error", () => {
        item.thumbnail = null;
        view.thumbnails.delete(`${view.catalog.id}:${item.id}`);
        picture.replaceChildren();
        queueVisibleThumbnails();
      }, { once: true });
      picture.append(image);
    } else {
      const symbol = document.createElement("span");
      symbol.className = "item-symbol";
      setControlIcon(symbol, "wardrobe");
      picture.append(symbol);
    }
    main.append(picture, title);
    if (wearing) {
      const tag = document.createElement("span");
      tag.className = "wearing-tag";
      tag.textContent = "当前";
      card.append(tag);
    }
  } else {
    const symbol = document.createElement("span");
    symbol.className = "item-symbol";
    if (kind === "expression") {
      const type = item.fileType ?? item.file?.match(/\.exp3?\.json$/i)?.[0].toLowerCase();
      const icon = { ".exp3.json": "expression-modern", ".exp.json": "expression-legacy" }[type];
      setControlIcon(symbol, icon ?? "file");
      if (icon) main.title = `${item.name} · ${type}`;
    } else if (kind === "action") {
      symbol.classList.add("action-symbols");
      for (const type of actionTypes(item)) {
        const holder = document.createElement("span");
        holder.title = actionTriggers[type];
        setControlIcon(holder, "action-" + type);
        symbol.append(holder);
      }
    } else setControlIcon(symbol, "action-manual");
    main.append(symbol, title);
    if (kind === "action") {
      const typeLabel = document.createElement("small");
      typeLabel.textContent = actionTypes(item).map(type => actionTriggers[type]).join(" · ");
      main.append(typeLabel);
    }
  }
  const heart = document.createElement("button");
  const enabled = favorites.has(item.flag);
  heart.className = "heart-button" + (enabled ? " favorited" : "");
  setControlIcon(heart, "heart");
  heart.title = enabled ? "取消收藏" : "添加收藏";
  heart.setAttribute("aria-label", heart.title + " " + item.name);
  heart.setAttribute("aria-pressed", String(enabled));
  heart.addEventListener("click", safely(async () => {
    heart.disabled = true;
    try {
      view.state = await api("favorite", { flag: item.flag, enabled: !favoriteSet().has(item.flag) });
      renderItems();
    } finally { heart.disabled = false; }
  }));
  if (view.tab === "favorites") {
    const type = document.createElement("span");
    type.className = "item-kind";
    type.textContent = labels[kind];
    card.append(type);
  }
  card.append(main, heart);

  return card;
}

function refreshCards(entries, favorites) {
  const cards = $("#items").children;
  entries.forEach(({ item, kind }, index) => {
    const card = cards[index];
    const playing = kind === "voice" ? view.visibleVoice?.id === item.id : kind === "action" ? view.currentAction?.id === item.id : kind === "expression" && view.currentExpression === item.id;
    card.classList.toggle("playing", Boolean(playing));
    const wearing = kind === "costume" && item.id === currentCostume().id;
    card.classList.toggle("wearing", wearing);
    const main = card.querySelector(".item-main");
    main.disabled = Boolean(view.switchingCostume && kind !== "costume");
    let tag = card.querySelector(".wearing-tag");
    if (wearing && !tag) {
      tag = document.createElement("span");
      tag.className = "wearing-tag";
      tag.textContent = "当前";
      card.append(tag);
    } else if (!wearing) tag?.remove();
    const heart = card.querySelector(".heart-button");
    const enabled = favorites.has(item.flag);
    heart.classList.toggle("favorited", enabled);
    heart.title = enabled ? "取消收藏" : "添加收藏";
    heart.setAttribute("aria-label", heart.title + " " + item.name);
    heart.setAttribute("aria-pressed", String(enabled));
    const voice = card.querySelector(".voice-play");
    if (voice) setControlIcon(voice, playing ? "pause" : "play");
  });
}

function renderItems() {
  if (!view.catalog || !view.state) return;
  const hasLoop = loopKinds.includes(view.tab);
  if (hasLoop) view.onlyFavorites = Boolean(preferenceValue(view.tab + "Scope"));
  const favorites = favoriteSet();
  let entries;
  if (view.tab === "favorites") {
    entries = ["action", "expression", "costume", "voice"].flatMap((kind) => itemList(kind).map((item) => ({ item, kind })))
      .filter(({ item, kind }) => favorites.has(item.flag) && (view.favoriteCategory === "all" || kind === view.favoriteCategory));
  } else entries = itemList(view.tab).map((item) => ({ item, kind: view.tab }));
  if (view.onlyFavorites) entries = entries.filter(({ item }) => favorites.has(item.flag));
  const query = $("#item-search").value.trim().toLocaleLowerCase();
  if (query) entries = entries.filter(({ item, kind }) => {
    const triggers = kind === "action" ? actionTypes(item).map(type => actionTriggers[type]).join(" ") : "";
    return `${item.name} ${item.caption || ""} ${directions[item.category] || ""} ${triggers}`.toLocaleLowerCase().includes(query);
  });
  const list = $("#items");
  const costumeKey = ["action", "expression", "favorites"].includes(view.tab) ? currentCostume().id : "";
  const context = [view.catalog.id, view.tab, costumeKey, query, view.onlyFavorites, view.favoriteCategory].join("|");
  const signature = context + "|" + entries.map(({ item, kind }) => kind + ":" + item.id + ":" + item.flag).join(",");
  if (view.itemsSignature !== signature) {
    if (view.listContext) view.scrollPositions.set(view.listContext, list.scrollTop);
    list.className = "items " + ({ action: "action-grid", expression: "expression-grid", costume: "costume-grid", voice: "voice-list", favorites: "action-grid" }[view.tab]);
    list.setAttribute("aria-labelledby", "tab-" + view.tab);
    list.replaceChildren(...entries.map(({ item, kind }) => makeItem(item, kind, favorites)));
    list.scrollTop = view.scrollPositions.get(context) || 0;
    view.itemsSignature = signature;
    view.listContext = context;
  } else refreshCards(entries, favorites);
  if (view.tab === "costume") requestAnimationFrame(queueVisibleThumbnails);
  $("#empty").hidden = entries.length > 0;
  $("#items").hidden = entries.length === 0;
  const searching = Boolean(query);
  const favoritesEmpty = view.tab === "favorites" || view.onlyFavorites;
  setControlIcon($("#empty-icon"), searching ? "search" : favoritesEmpty ? "heart" : "file");
  $("#empty-title").textContent = searching ? "无结果" : favoritesEmpty ? "暂无收藏" : `暂无${labels[view.tab]}`;
  $("#empty-reset").hidden = !searching;
  $("#item-search").placeholder = `搜索${labels[view.tab]}`;
  $("#favorites-filter").hidden = view.tab === "favorites";
  $("#favorite-categories").hidden = view.tab !== "favorites";
  $("#clear-expression").hidden = view.tab !== "expression";
  $("#favorites-filter").classList.toggle("selected", view.onlyFavorites);
  $("#favorites-filter").setAttribute("aria-pressed", String(view.onlyFavorites));
  $("#favorites-filter").title = hasLoop ? "收藏列表与循环范围" : "收藏表情";
  $("#playback-bar").hidden = !hasLoop;
  const scope = hasLoop && view.onlyFavorites;
  const looping = Boolean(view.state.looping[view.tab]);
  $("#loop").classList.toggle("active", looping);
  $("#loop").setAttribute("aria-pressed", String(looping));
  const performanceLoop = view.tab === "action" && Boolean(preferenceValue("performanceEnabled"));
  $("#loop-label").textContent = looping ? "停止循环" : performanceLoop ? "循环演出" : view.tab === "costume" ? "循环换装" : "循环播放";
  const order = preferenceValue(view.tab + "Order") || "random";
  document.querySelectorAll("[data-order]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.order === order);
    button.setAttribute("aria-pressed", String(button.dataset.order === order));
  });
  if (document.activeElement !== $("#loop-interval")) $("#loop-interval").value = preferenceValue(view.tab + "Interval") ?? 0;
  $("#loop-interval").min = ["costume", "expression"].includes(view.tab) ? "1" : "0";
  $("#interval-label").textContent = view.tab === "costume" ? "每套停留" : view.tab === "expression" ? "每个表情停留" : "结束后等待";
  const playable = performanceLoop ? outfitPerformances(view.state.settings.performanceGroups[currentCostume().flag]).length > 0
    : itemList(view.tab).some((item) => !scope || favorites.has(item.flag));
  $("#loop").disabled = !playable && !looping;
}

function renderState() {
  if (!view.state || !view.catalog) return;
  const renderOnly = view.catalog.renderOnly === true;
  const viewerPackage = view.catalog.viewerPackage === true;
  document.documentElement.toggleAttribute("data-render-only", renderOnly);
  $("#open-performance").hidden = renderOnly || view.petWindow || view.wallpaper;
  $("#performance-toggle").hidden = renderOnly || view.petWindow || view.wallpaper;
  $("#performance-toggle").setAttribute("aria-pressed", String(Boolean(view.state.settings.performanceEnabled)));
  $("#pet-visibility").setAttribute("aria-pressed", String(view.state.petShowing));
  $("#pet-visibility").title = view.state.petShowing ? "退出桌宠" : "显示桌宠";
  const outputActive = view.wallpaperDisplayId === undefined ? view.state.wallpaperShowing
    : view.state.wallpaperDisplays?.includes(view.wallpaperDisplayId);
  $("#apply-wallpaper").setAttribute("aria-pressed", String(Boolean(outputActive)));
  $("#apply-wallpaper").title = outputActive ? "退出壁纸" : "应用壁纸";
  const menuEnabled = viewerPackage ? view.state.thirdPartyMenuEnabled : view.state.touchMenuEnabled !== false;
  $("#touch-menu").checked = menuEnabled;
  $("#touch-menu").closest("label").title = viewerPackage ? "从右下角三点打开菜单" : "点击角色腿部打开菜单";
  if (!menuEnabled && !$("#pet-menu").hidden) showPetMenu(false);
  updateThirdPartyMenuButton();
  document.title = view.catalog.name.replace(/（Garupa）/g, "") + " · LuvPet";
  const settings = view.state.settings;
  $("#captions-toggle").checked = Boolean(settings.captions);
  if (renderOnly) { updateSubtitle(); return; }
  $("#body-toggle").checked = Boolean(settings.bodyOnly);
  $("#click-through-toggle").checked = settings.preventClickThrough !== false;
  syncVoiceVolume();
  $("#game-name").textContent = view.catalog.game;
  $("#band-name").textContent = view.catalog.group.replace(/（Garupa）/g, "");
  renderItems();
  updatePlaying();
  updateSubtitle();
}

function setTab(tab) {
  view.tab = tab;
  view.onlyFavorites = false;
  $("#item-search").value = "";
  document.querySelectorAll("[data-tab]").forEach((button) => {
    const selected = button.dataset.tab === tab;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.setAttribute("aria-controls", "items");
  });
  renderItems();
  updateTabIndicator();
}

function updateTabIndicator() {
  const tab = document.querySelector("[data-tab].selected");
  const indicator = $("#tab-indicator");
  if (!tab || !indicator) return;
  indicator.style.width = tab.offsetWidth + "px";
  indicator.style.transform = `translateX(${tab.offsetLeft}px)`;
}

async function applySelection(state, imported = false) {
  const previousModel = view.placementModel ?? view.modelRecord ?? view.catalog?.id;
  const selectedModel = state.modelRecord ?? state.role;
  const switchedModel = Boolean(previousModel && selectedModel !== previousModel);
  imported ||= view.modelRecord !== undefined && view.modelRecord !== state.modelRecord;
  view.modelRecord = state.modelRecord;
  view.state = state;
  if (!state.role) {
    if (view.model || view.catalog) {
      ++view.request;
      view.viewerPlayer?.stop();
      view.viewerPlayer = view.viewer = view.viewerCostume = null;
      view.model = view.catalog = view.exapiPosition = null;
      window.exapiRenderer?.close();
      stopViewerAudio();
      if (view.app) disposeModels(view.app.stage.removeChildren());
      updateRoleVisibility();
    }
    return;
  }
  const roleChanged = view.catalog?.id !== state.role;
  if (!view.wallpaper && !view.modelSlot) {
    const currentModel = () => (view.state.modelRecord ?? view.state.role) === selectedModel;
    if ((switchedModel || !view.placementModel) && view.placementReset?.model !== selectedModel) {
      const reset = async () => {
        if (view.petWindow) {
          view.cancelPetRotation?.();
          const frame = await window.desktopPet.setPlacementModel(selectedModel);
          if (!currentModel()) return;
          view.petRotation = frame?.rotation ?? 0;
          if (frame) view.sizePreview = frame;
        } else await window.sceneLayers?.selectCharacterModel(selectedModel, currentModel, switchedModel);
        if (currentModel()) view.exapiPosition = null;
      };
      view.placementReset = { model: selectedModel, promise: reset() };
    }
    const pending = view.placementReset;
    if (pending?.model === selectedModel) {
      await pending.promise;
      if (view.placementReset === pending) view.placementReset = null;
    }
    if (!currentModel()) return;
    view.placementModel = selectedModel;
  }
  if (imported || roleChanged || (view.catalog.voiceLibraryRevision || 0) !== (state.voiceLibraryRevision || 0)) {
    const revision = view.importRevision;
    const catalog = await api("catalog/" + state.role);
    if (revision !== view.importRevision || view.state.role !== state.role) return;
    view.catalog = catalog;
    view.viewer = null;
    view.viewerOutfit = null;
    view.viewerCostume = null;
    if (roleChanged) { view.exapiPosition = null; updateRoleVisibility(); }
    if (roleChanged) view.currentExpression = null;
    view.itemsSignature = "";
    if (roleChanged) $("#item-search").value = "";
  }
  if (imported) setTab("action");
  renderState();
  const key = view.catalog.id + ":" + currentCostume().id;
  if (imported || view.modelKey !== key) view.modelReady = loadModel(key, imported);
  await view.modelReady;
}

function resetModelView() {
  if (!view.model) return;
  const { model, modelSize } = view;
  const host = $("#canvas-host");
  const { x, y, width, height } = view.sizePreview ?? { x: 0, y: 0, width: host.clientWidth, height: host.clientHeight };
  if (!width || !height) return;
  if (!view.petWindow) {
    // Reusing the preview renderer can change its host size without a window resize.
    syncRendererSize(width, height);
  }
  const scene = view.wallpaper || view.modelSlot || document.documentElement.matches(".scene-edit, .immersive-preview");
  const layer = scene ? view.sceneCharacter : null;
  const angle = view.petWindow ? view.petRotation ?? 0 : layer?.rotation ?? 0;
  const radians = angle * Math.PI / 180;
  const sin = Math.sin(radians), cos = Math.cos(radians);
  const zoom = layer?.scale ?? 1;
  const authored = !view.petWindow && (!layer || layer.useModelPlacement)
    ? window.viewerRuntime.workshopPlacement(view.viewerCostume, model, height) : undefined;
  const fitScale = Math.min(width * .9 / modelSize.width, height * .94 / modelSize.height);
  const authoredScale = authored?.scale ?? fitScale;
  // Keep the authored scene reachable in the embedded preview. Full scenes use their own placement.
  const previewScale = scene || view.petWindow ? authoredScale : Math.min(authoredScale, fitScale);
  let scale = previewScale * zoom;
  const offsetX = (authored?.x ?? 0) * zoom;
  let offsetY = (authored?.y ?? height * .48) * zoom;
  if (view.petWindow && angle) {
    const modelWidth = scale * modelSize.width, modelHeight = scale * modelSize.height;
    const fit = Math.min(1, width * .98 / (Math.abs(cos) * modelWidth + Math.abs(sin) * modelHeight),
      height * .98 / (Math.abs(sin) * modelWidth + Math.abs(cos) * modelHeight));
    scale *= fit;
    offsetY *= fit;
  }
  model.scale.set(scale);
  model.anchor.set(.5, authored ? .5 : 1);
  model.angle = angle;
  model.position.set(x + width * (.5 + (layer?.x ?? 0)) + cos * offsetX - sin * offsetY,
    y + height * (.5 + (layer?.y ?? 0)) + sin * offsetX + cos * offsetY);
  if (view.exapiPosition) {
    const scaleX = width / Math.max(1, screen.width);
    const scaleY = height / Math.max(1, screen.height);
    model.position.set(x + view.exapiPosition.x * scaleX, y + height - view.exapiPosition.y * scaleY);
  }
  for (const plane of view.roleLayers?.planes || []) {
    plane.position.copyFrom(model.position);
    plane.scale.copyFrom(model.scale);
    plane.pivot.copyFrom(model.pivot);
    plane.rotation = model.rotation;
  }
  if (view.petWindow) {
    const style = host.parentElement.style;
    style.setProperty("--pet-left", `${x}px`);
    style.setProperty("--pet-width", `${width}px`);
    style.setProperty("--pet-bottom", `${y + height}px`);
  }
  subtitleDrag.layout();
  placePetMenu();
  view.viewerPlayer?.position();
  positionSpineMenu();
  window.exapiRenderer?.position();
}

function setSceneCharacterTransform(layer) {
  view.sceneCharacter = layer;
  resetModelView();
}

function button(text, className, action) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = text;
  node.className = className;
  node.onclick = action;
  return node;
}

function rectContains(rect, point) {
  return point && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}

function placePetMenu() {
  if (!view.model || (!view.petWindow && !view.wallpaper)) return;
  const bounds = view.model.getBounds();
  const stage = $("#canvas-host").getBoundingClientRect();
  const frame = view.sizePreview;
  const hint = $("#pet-menu-button");
  const right = frame ? frame.x + frame.width : stage.right;
  const bottom = frame ? frame.y + frame.height : stage.bottom;
  const anchorX = Math.max(22, Math.min(innerWidth - 22, right - 22));
  const anchorY = Math.max(22, Math.min(innerHeight - 22, bottom - 22));
  hint.style.left = anchorX + "px";
  hint.style.top = anchorY + "px";
  const menu = $("#pet-menu");
  const thirdParty = view.catalog?.viewerPackage;
  const x = thirdParty ? anchorX + 16 - menu.offsetWidth : stage.left + bounds.x + bounds.width * .73;
  const y = thirdParty ? anchorY - menu.offsetHeight - 12 : stage.top + bounds.y + bounds.height * .36;
  menu.style.left = Math.max(6, Math.min(innerWidth - menu.offsetWidth - 6, x)) + "px";
  menu.style.top = Math.max(6, Math.min(innerHeight - menu.offsetHeight - 6, y)) + "px";
}

function updateThirdPartyMenuButton() {
  const visible = (view.petWindow || view.wallpaper) && view.model && view.catalog?.viewerPackage &&
    view.state?.thirdPartyMenuEnabled && $("#pet-menu").hidden;
  $("#pet-menu-button").hidden = !visible;
  if (visible) placePetMenu();
}

function showPetMenu(show = $("#pet-menu").hidden) {
  if (show) closeSpineMenu?.();
  const menu = $("#pet-menu");
  menu.hidden = !show;
  $("#pet-menu-button").hidden = true;
  for (const button of menu.querySelectorAll("[data-menu]")) {
    const action = button.dataset.menu;
    const loop = loopKinds.includes(action);
    button.hidden = view.catalog?.renderOnly && (loop || action === "reset");
    if (loop) {
      const enabled = Boolean(view.state.looping[action]);
      button.disabled = view.catalog.viewerWorkbench && !enabled && !itemList(action).length;
      button.setAttribute("aria-pressed", String(enabled));
      button.querySelector(".control-label").textContent = (enabled ? "停止循环" : "循环") +
        (action === "action" && view.state.settings.performanceEnabled ? "演出" : action === "costume" ? "换装" : labels[action]);
    }
    if (action === "stop") button.querySelector(".control-label").textContent = view.wallpaper ? "退出壁纸" : "退出桌宠";
  }
  if (show) placePetMenu();
  else updateThirdPartyMenuButton();
}

$("#pet-menu-button").onclick = () => showPetMenu(true);
$("#pet-menu").onclick = safely(async (event) => {
  const action = event.target.closest("button")?.dataset.menu;
  if (!action) return;
  showPetMenu(false);
  if (action === "panel") window.desktopPet.showPanel();
  else if (action === "stop") window.desktopPet.stopDisplay();
  else if (action === "reset") await stopAll();
  else if (loopKinds.includes(action)) {
    if (view.state.looping[action]) await api("stop", { kind: action });
    else await api("operate", { kind: action, loop: true, random: true });
  }
});

function followModelPointer(point) {
  const model = view.model;
  const internal = model?.internalModel;
  if (!internal) return;
  if (!point) { internal.focusController.focus(0, 0); return; }
  if (view.viewerPlayer?.parameters.state.mouseTracking === false) return;
  const stage = $("#canvas-host").getBoundingClientRect();
  const target = model.toModelPosition(new PIXI.Point(point.x - stage.left, point.y - stage.top));
  internal.focusController.focus(target.x / internal.originalWidth * 2 - 1, 1 - target.y / internal.originalHeight * 2);
}

if (view.wallpaper) {
  let press;
  window.desktopPet.watchWallpaperPointer(({ action, x, y }) => {
    const point = { x: x * innerWidth, y: y * innerHeight };
    if (action !== "cancel") {
      const gazePoint = action === "leave" ? null : point;
      followModelPointer(gazePoint);
      window.modelSlots?.wallpaperGaze(gazePoint);
    }
    const hovering = action === "hover" || action === "leave";
    if (hovering || action === "move") {
      const pointInSlot = window.modelSlots?.hoverAt(action === "leave" ? null : point);
      if (!pointInSlot) forwardSpinePointer(action, point, "wallpaper");
    }
    if (hovering) return;
    if (window.modelSlots?.forward(action, point)) return;
    if (action !== "move") forwardSpinePointer(action, point, "wallpaper");
    if (action === "down") {
      if (beginViewerDrag(point, "wallpaper")) return;
      press = point;
    } else if (action === "move" && press) {
      if (Math.hypot(point.x - press.x, point.y - press.y) > 8) press = null;
    } else if (action === "up" || action === "cancel") {
      const consumed = endViewerDrag("wallpaper", action === "cancel");
      if (!consumed && (press || viewerDragClick) && action === "up") {
        const target = document.elementFromPoint(point.x, point.y)?.closest("#pet-menu button, #pet-menu-button, #viewer-menu button, #exapi-bubble button, .scene-widget button");
        if (target) target.click();
        else view.interactAt?.({ clientX: point.x, clientY: point.y });
      }
      press = null;
      viewerDragClick = false;
    } else if (action === "move") {
      moveViewerDrag(point, "wallpaper");
    }
  });
}

function setImmersive(active) {
  document.documentElement.classList.toggle("immersive-preview", active);
  $("#immersive-preview .control-label").textContent = active ? "退出纯享" : "纯享";
  $("#immersive-preview").setAttribute("aria-pressed", String(active));
  window.desktopPet?.fullscreen?.(active);
  resetModelView();
}

function renderResolution(width, height) {
  const limits = view.drawableLimit;
  return limits ? Math.min(devicePixelRatio || 1, limits.width / width, limits.height / height) : devicePixelRatio || 1;
}

function syncRendererSize(width, height) {
  const renderer = view.app?.renderer;
  if (!renderer || !width || !height) return false;
  const resolution = renderResolution(width, height);
  const previous = view.rendererSize;
  if (previous?.width === width && previous.height === height && previous.resolution === resolution) return false;
  if (renderer.resolution !== resolution) renderer.resolution = resolution;
  renderer.resize(width, height);
  view.rendererSize = { width, height, resolution };
  return true;
}

function watchScreenDensity(update) {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
    update();
    watchScreenDensity(update);
  }, { once: true });
}

function disposeModels(models) {
  for (const model of models) {
    const textures = model.roleLayerTextures;
    model.internalModel?.off("beforeModelUpdate", updateMouth);
    model.destroy({ children: true });
    for (const texture of textures || []) texture.destroy(true);
  }
}

const viewerAudio = [audio, new Audio(), new Audio()];
const viewerAudioMuted = new Set();
const viewerAudioTokens = [0, 0, 0];
let viewerVoiceOwner;
let viewerCaption, viewerCaptionEnd, viewerCaptionRevision = 0;
let viewerDrag, viewerDragClick = false;

function beginViewerDrag(point, id) {
  if (viewerDrag || !view.viewerPlayer || !view.model || !$("#model-loading").hidden || !$("#viewer-menu").hidden
      || document.documentElement.matches(".scene-edit:not(.scene-preview)")) return false;
  const player = view.viewerPlayer;
  const rect = $("#canvas-host").getBoundingClientRect();
  const position = new PIXI.Point(point.x - rect.left, point.y - rect.top);
  const target = player.dragAt(position.x, position.y);
  if (!target) return false;
  const { model, parameters, items } = target;
  const pressed = items.filter(item => item.type === 2);
  viewerDrag = { ...target, id, player, rect, origin: point, last: model.toModelPosition(position),
    active: pressed.length > 0 && parameters.start(pressed) };
  return true;
}

function moveViewerDrag(point, id) {
  const drag = viewerDrag;
  if (drag?.id !== id || view.viewerPlayer !== drag.player || drag.model.destroyed) return;
  if (!drag.moved) {
    if (Math.hypot(point.x - drag.origin.x, point.y - drag.origin.y) < 3) return;
    drag.moved = true;
    drag.active = drag.parameters.start(drag.items, drag.active);
  }
  if (!drag.active) return;
  const next = drag.model.toModelPosition(new PIXI.Point(point.x - drag.rect.left, point.y - drag.rect.top));
  drag.parameters.move({ x: next.x - drag.last.x, y: next.y - drag.last.y });
  drag.last = next;
}

function endViewerDrag(id, canceled) {
  viewerDragClick = false;
  if (viewerDrag?.id !== id) return false;
  const completed = viewerDrag;
  viewerDrag = null;
  if (completed.active && !completed.model.destroyed) completed.parameters.finish(canceled);
  const released = !canceled && completed.player.releasePointer(completed);
  viewerDragClick = !canceled && !released && !completed.active && !completed.moved;
  return released || completed.active || completed.moved;
}

const viewerDragHost = $("#canvas-host");
const spinePointer = window.spineWorkshop.bindPointerSurface(viewerDragHost, () => {
  const root = document.documentElement.classList;
  if (!$("#model-loading").hidden || (root.contains("scene-edit") && !root.contains("scene-preview"))) return;
  return view.model?.spineWorkshop;
}, event => {
  if (event.target !== view.app?.view || (event.type !== "pointerdown" && window.modelSlots?.ownsHover)) return;
  const rect = viewerDragHost.getBoundingClientRect();
  return {x: event.clientX - rect.left, y: event.clientY - rect.top};
});
function forwardSpinePointer(action, point, pointerId) {
  if (!view.model?.spineWorkshop) return;
  const {x, y} = point ?? {};
  const event = {pointerId, clientX: x, clientY: y, isPrimary: true, button: 0, pointerType: "mouse",
    target: Number.isFinite(x) && Number.isFinite(y) ? document.elementFromPoint(x, y) : null,
    type: action === "hover" ? "pointermove" : `pointer${action}`};
  if (action === "hover" || action === "leave" || action === "move") spinePointer.hover(event);
  else spinePointer[action]?.(event);
}
viewerDragHost.addEventListener("pointerdown", event => {
  if (!event.isPrimary) {
    if (viewerDrag) endViewerDrag(viewerDrag.id, true);
    return;
  }
  viewerDragClick = false;
  if (event.button !== 0 || event.altKey || !beginViewerDrag({ x: event.clientX, y: event.clientY }, event.pointerId)) return;
  viewerDragHost.setPointerCapture(event.pointerId);
  event.stopImmediatePropagation();
}, true);
viewerDragHost.addEventListener("pointermove", event => {
  if (viewerDrag?.id !== event.pointerId) return;
  moveViewerDrag({ x: event.clientX, y: event.clientY }, event.pointerId);
  event.stopImmediatePropagation();
}, true);
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
  viewerDragHost.addEventListener(name, event => {
    if (viewerDrag?.id !== event.pointerId) return;
    endViewerDrag(event.pointerId, name !== "pointerup");
    event.stopImmediatePropagation();
  }, true);
}

function stopViewerAudio(channel) {
  for (const [index, player] of viewerAudio.entries()) {
    if (channel !== undefined && index !== channel) continue;
    viewerAudioTokens[index]++;
    player.pause();
    player.loop = false;
    if (index === 0) stopLocal("voice");
  }
}

function muteViewerAudio(channel = 0, muted) {
  if (muted) viewerAudioMuted.add(channel);
  else viewerAudioMuted.delete(channel);
  if (viewerAudio[channel]) viewerAudio[channel].muted = muted;
}

function hideViewerCaption() {
  viewerCaptionRevision++;
  setViewerCaption("");
}

function setViewerCaption(text, duration) {
  clearTimeout(viewerCaptionEnd);
  viewerCaption = text || "";
  updateSubtitle();
  if (viewerCaption) {
    viewerCaptionEnd = setTimeout(() => { viewerCaption = ""; updateSubtitle(); },
      Number.isFinite(duration) && duration > 0 ? Math.min(duration, 120000) : Math.min(10000, 1300 + text.length * 130));
  }
}

function positionSpineMenu() {
  if (!closeSpineMenu) return;
  const menu = $("#viewer-menu");
  const stage = $("#canvas-host").getBoundingClientRect();
  const width = menu.offsetWidth, height = menu.offsetHeight;
  menu.style.left = Math.max(6, Math.min(innerWidth - width - 6, stage.left + (stage.width - width) / 2)) + "px";
  menu.style.top = Math.max(6, Math.min(innerHeight - height - 6, stage.top + (stage.height - height) / 2)) + "px";
}

function showSpineMenu(page, choose) {
  closeSpineMenu?.();
  if (!$("#pet-menu").hidden) showPetMenu(false);
  const menu = $("#viewer-menu");
  function close() {
    if (closeSpineMenu !== close) return;
    closeSpineMenu = undefined;
    menu.hidden = true;
    menu.replaceChildren();
  }
  closeSpineMenu = close;
  menu.hidden = false;
  window.viewerMenu.render(menu, page, new Set(), entry => choose(entry.group), close);
  positionSpineMenu();
  return close;
}

async function playViewerAudio(action, current, owner) {
  const index = action.channel ?? 0;
  const player = viewerAudio[index];
  if (!player) return;
  const token = ++viewerAudioTokens[index];
  const captionRevision = viewerCaptionRevision;
  if (action.text) {
    setTimeout(() => {
      if (token === viewerAudioTokens[index] && current() && captionRevision === viewerCaptionRevision) {
        setViewerCaption(action.text, action.textDuration);
      }
    }, action.textDelay ?? action.soundDelay ?? 0);
  }
  if (action.soundDelay) await new Promise(resolve => setTimeout(resolve, action.soundDelay));
  if (token !== viewerAudioTokens[index] || !current()) return;
  player.pause();
  player.loop = Boolean(action.soundLoop);
  player.muted = viewerAudioMuted.has(index);
  player.volume = action.soundVolume ?? 1;
  player.src = action.sound;
  if (index === 0) await enableAudio();
  if (token !== viewerAudioTokens[index] || !current()) return;
  if (index === 0) viewerVoiceOwner = owner;
  await player.play();
  const duration = Number.isFinite(player.duration) ? Math.min(player.duration * 1000, 120000) : 0;
  if (action.waitForCompletion && !action.motion && !player.loop && duration) {
    await new Promise(resolve => setTimeout(resolve, duration));
  }
  return player.loop ? 0 : duration + (action.soundDelay ?? 0);
}

function prepareModelClippingMask(model, settings) {
  const { gl } = view.app.renderer;
  const maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  window.viewerRuntime.setModelClippingMask(model, gl, 1024, maxSize, settings);
}

function attachViewerPlayer(model, packed, host) {
  return window.viewerPlayer.create(model, packed, view.viewer, {
    current: () => view.model === model,
    playing: () => !document.hidden,
    stage: () => host.getBoundingClientRect(),
    error: error => toast(error.message),
    showControls: () => { if (view.state.thirdPartyMenuEnabled) showPetMenu(true); },
    sceneMotion: call => window.modelSlots?.invokeMotion(call),
    prepareTextureFiltering(target, level) {
      window.viewerRuntime.setModelTextureFiltering(target, view.app.renderer, level);
    },
    prepareClippingMask: prepareModelClippingMask,
    loops: () => new Set(loopKinds.filter(kind => view.state.looping[kind])),
    async toggle(kind) {
      if (!loopKinds.includes(kind)) return;
      if (view.state.looping[kind]) await api("stop", { kind });
      else await api("operate", { kind, loop: true, random: true });
    },
    async control(action) {
      if (action.type === "layer") {
        const sprite = view.roleLayers?.sprites.get(action.item);
        if (sprite) sprite.visible = !sprite.visible;
      } else if (action.type === "reset") await stopAll();
    },
    async outfit(key) {
      const costume = view.catalog.costumes.find(item => item.viewerKey === key);
      if (costume) {
        if (costume.id !== view.state.settings.costume) await chooseCostume(costume.id);
        return;
      }
      view.viewerOutfit = key;
      await loadModel(view.modelKey, true);
    },
    addChild(child, children, root) {
      const stage = view.app.stage;
      stage.addChild(child);
      const ordered = [{ model: root, layer: 0 }, ...children].sort((a, b) => a.layer - b.layer);
      for (const [index, actor] of ordered.entries()) stage.setChildIndex(actor.model, index + (view.roleLayers ? 1 : 0));
    },
    childAttached(key) {
      const costume = view.catalog.costumes.find(item => item.viewerActor === key);
      if (!costume || costume.id === view.state.settings.costume || view.switchingCostume) return;
      view.modelCostumeId = costume.id;
      view.modelKey = `${view.catalog.id}:${costume.id}`;
      void chooseCostume(costume.id).catch(error => toast(error.message));
    },
    caption: setViewerCaption,
    sound: playViewerAudio,
    followVoice(target, parameters) {
      target.internalModel.on("beforeModelUpdate", () => {
        if (target !== (viewerVoiceOwner ?? view.model) || audio.paused || audio.ended || !analyser) {
          parameters.applyLipSync();
          return;
        }
        analyser.getByteTimeDomainData(audioData);
        parameters.applyLipSync(audioData);
      });
    },
    stopSound: stopViewerAudio,
    muteSound: muteViewerAudio,
  });
}

async function createRoleLayers(layers, bounds) {
  if (!layers?.length) return null;
  const planes = [new PIXI.Container(), new PIXI.Container()];
  const textures = new Map();
  const sprites = new Map();
  for (const layer of layers) {
    if (textures.has(layer.asset)) continue;
    const url = asset(layer.asset);
    const image = new Image();
    image.src = url;
    textures.set(layer.asset, image.decode().then(() => {
      if (image.width > 4096 || image.height > 4096) return null;
      return PIXI.Texture.from(image);
    }).catch(() => null));
  }
  const loaded = await Promise.all(layers.map(layer => textures.get(layer.asset)));
  let pixels = 0;
  for (const texture of new Set(loaded.filter(Boolean))) pixels += texture.width * texture.height;
  planes[1].roleLayerTextures = [...new Set(loaded.filter(Boolean))];
  if (pixels <= 24_000_000) layers.forEach((layer, index) => {
    const texture = loaded[index];
    if (!texture) return;
    const sprite = new PIXI.Sprite(texture);
    sprite.anchor.set(.5);
    sprite.position.set(bounds.x + bounds.width * layer.x, bounds.y + bounds.height * layer.y);
    sprite.scale.set(bounds.width * layer.width / texture.width);
    sprite.angle = layer.rotation;
    sprite.alpha = layer.opacity;
    sprite.visible = layer.visible;
    planes[layer.plane === "behind" ? 0 : 1].addChild(sprite);
    sprites.set(layer.id, sprite);
  });
  return { planes, sprites };
}

function synchronizeMotionFades(model, metadata = {}) {
  const manager = model.internalModel.motionManager;
  if (metadata.pageMotionFadePolicy === "source" && !metadata.FileReferences && manager.queueManager) {
    // Keep the outgoing SDK2 motion until its source fade finishes, matching
    // Bestdori's MotionQueueManager instead of discarding it at each switch.
    manager._startMotion = (motion, onFinish) => {
      motion.onFinishHandler = onFinish;
      return manager.queueManager.startMotion(motion);
    };
  }
  const apply = (group, index, motion) => {
    if (!motion) return;
    if (metadata.pageMotionFadePolicy === "source") {
      const definitions = metadata.FileReferences?.Motions || metadata.motions;
      const definition = definitions?.[group]?.[index];
      if (!definition) return;
      if (Number.isFinite(definition.fade_in)) motion.setFadeIn?.(definition.fade_in);
      if (Number.isFinite(definition.fade_out)) motion.setFadeOut?.(definition.fade_out);
      if (Number.isFinite(definition.FadeInTime)) motion.setFadeInTime?.(definition.FadeInTime);
      if (Number.isFinite(definition.FadeOutTime)) motion.setFadeOutTime?.(definition.FadeOutTime);
      return;
    }
    motion.setFadeIn?.(0);
    motion.setFadeOut?.(0);
    motion.setFadeInTime?.(0);
    motion.setFadeOutTime?.(0);
  };
  manager.on("motionLoaded", apply);
  for (const [group, motions] of Object.entries(manager.motionGroups)) {
    motions.forEach((motion, index) => apply(group, index, motion));
  }
}

async function previewConfig(url, revision) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("模型配置加载失败");
  const metadata = await response.json();
  metadata.url = location.origin + url;
  if (revision) {
    const refs = metadata.FileReferences || metadata;
    const textures = metadata.FileReferences ? "Textures" : "textures";
    // Chromium can keep decoded images for the lifetime of the document.
    refs[textures] = refs[textures].map((texture) => texture + "?import=" + revision);
  }
  return metadata;
}

async function loadModel(key, keepCurrent = false) {
  const token = ++view.request;
  view.modelKey = key;
  stopLocal("action");
  stopLocal("voice");
  window.exapiRenderer?.close();
  closeSpineMenu?.();
  if (view.viewerPlayer || view.model?.spineWorkshop) {
    if (viewerDrag) endViewerDrag(viewerDrag.id, true);
    view.viewerPlayer?.stop();
    view.viewerPlayer = null;
    hideViewerCaption();
    stopViewerAudio();
    viewerAudioMuted.clear();
    for (const player of viewerAudio) player.muted = false;
    audio.volume = 1;
  }
  view.currentExpression = null;
  $("#model-loading").hidden = false;
  $("#stage-error").hidden = true;
  $("#stage-error p").textContent = "预览加载失败";
  const host = $("#canvas-host");
  if (!view.petWindow && !view.wallpaper && !keepCurrent) {
    view.model = null;
    window.spineWorkshop.showAppearanceControls($("#spine-appearance"), null);
    if (view.app) {
      disposeModels(view.app.stage.removeChildren());
      view.app.renderer.clear();
    }
  }
  try {
    if (!window.PIXI?.live2d) throw new Error("Live2D 预览组件未载入");
    if (!view.app) {
      const width = view.sizePreview?.surfaceWidth ?? host.clientWidth;
      const height = view.sizePreview?.surfaceHeight ?? host.clientHeight;
      view.app = new PIXI.Application({
        width: 1, height: 1,
        backgroundAlpha: 0, clearBeforeRender: true, antialias: true,
        resolution: 1, autoDensity: true, preserveDrawingBuffer: true,
      });
      const gl = view.app.renderer.gl;
      const maxSide = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
      const [maxWidth, maxHeight] = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      view.drawableLimit = { width: Math.min(maxSide, maxWidth), height: Math.min(maxSide, maxHeight) };
      syncRendererSize(width, height);
      host.append(view.app.view);
      view.app.renderer.textureGC.maxIdle = 300;
      view.app.renderer.textureGC.checkCountMax = 300;
    }
    const costume = currentCostume();
    const url = `/api/preview/${view.catalog.id}/${costume.id}`;
    let packed = null;
    if (view.catalog.viewerPackage && !costume.spine) {
      const viewer = view.viewer || await window.viewerInteraction.load(asset("viewer.json"), view.catalog.viewerControls,
        view.catalog.workshopPackage === true, await loadViewerVariables(view.modelRecord));
      if (token !== view.request) return;
      view.viewer = viewer;
      if (costume.viewerCostumeNumber) viewer.variables.set("selected_costume", costume.viewerCostumeNumber);
      const outfit = view.viewerOutfit ?? costume.viewerKey;
      view.viewerOutfit = null;
      packed = await viewer.prepare(viewer.select(outfit));
    }
    const metadata = costume.spine ? null : packed?.metadata || await previewConfig(url, view.importRevision);
    const spineVariables = costume.spine ? await loadViewerVariables(view.modelRecord) : undefined;
    if (token !== view.request) return;
    const model = costume.spine
      ? await window.spineWorkshop.open(asset("viewer.json"), "/vendor/pixi-spine.js", {
        play: action => playViewerAudio(action, () => view.model === model, model),
        stop: stopViewerAudio, mute: muteViewerAudio, hideText: hideViewerCaption,
        caption: setViewerCaption, dialogue: showSpineMenu,
      }, () => view.model === model && !document.hidden, call => window.modelSlots?.invokeMotion(call), spineVariables)
      : await PIXI.live2d.Live2DModel.from(metadata, { autoInteract: false, motionPreload: "NONE" });
    if (!packed && !costume.spine) synchronizeMotionFades(model, metadata);
    const bounds = model.spineWorkshop?.bounds ?? model.getLocalBounds();
    const roleLayers = await createRoleLayers(view.catalog.roleLayers, bounds);
    if (token !== view.request) { disposeModels([model, ...(roleLayers?.planes || [])]); return; }
    if (!packed && !costume.spine) prepareModelClippingMask(model);
    const outgoing = view.app.stage.removeChildren();
    view.model = model;
    view.modelCostumeId = costume.id;
    view.viewerCostume = packed;
    const { width, height } = bounds;
    view.modelSize = { width, height };
    view.mouthIds = metadata?.pageMouthIds || [];
    view.app.stage.addChild(model);
    view.roleLayers = roleLayers;
    if (roleLayers) {
      view.app.stage.addChildAt(roleLayers.planes[0], 0);
      view.app.stage.addChild(roleLayers.planes[1]);
    }
    view.viewerPlayer = packed ? attachViewerPlayer(model, packed, host) : null;
    model.autoInteract = false;
    resetModelView();
    updateThirdPartyMenuButton();
    if (!packed && !costume.spine) model.internalModel.on("beforeModelUpdate", updateMouth);
    view.app.renderer.render(view.app.stage, { clear: true });
    if (view.petWindow) window.desktopPet?.firstFrame?.();
    disposeModels(outgoing);
    host.onpointermove = (event) => {
      if (!view.model?.internalModel || view.wallpaper || !$("#model-loading").hidden) return;
      if (view.viewerPlayer?.parameters.state.mouseTracking === false) return;
      if (event.target.closest?.("#spine-appearance")) return;
      const hostBounds = host.getBoundingClientRect();
      const { x, y, width, height } = view.sizePreview ?? { x: 0, y: 0, width: hostBounds.width, height: hostBounds.height };
      const horizontal = (event.clientX - hostBounds.left - x) / width;
      const vertical = (event.clientY - hostBounds.top - y) / height;
      if (horizontal < 0 || horizontal > 1 || vertical < 0 || vertical > 1) {
        view.model.internalModel.focusController.focus(0, 0);
        return;
      }
      view.model.internalModel.focusController.focus(horizontal * 2 - 1, 1 - vertical * 2);
    };
    host.onpointerleave = () => view.model?.internalModel?.focusController.focus(0, 0);
    host.onpointercancel = host.onpointerleave;
    const regions = costume.hitRegions || {};
    let desktopMenu = regions.menu;
    if (view.petWindow && !costume.cubism3 && desktopMenu && regions.wardrobe &&
        desktopMenu[3] > model.internalModel.originalHeight) {
      const [left, top, right, bottom] = desktopMenu;
      const [, waistTop, , waistBottom] = regions.wardrobe;
      const extension = (right - left) * .12;
      // Match the Workshop adjustment for models cropped below the knee.
      desktopMenu = [left - extension, Math.min(top, waistTop + (waistBottom - waistTop) * .62), right + extension, bottom];
    }
    function hitRegion(event) {
      if (!view.model || !$("#model-loading").hidden) return;
      const rectangle = host.getBoundingClientRect();
      const x = event.clientX - rectangle.left;
      const y = event.clientY - rectangle.top;
      const frame = view.sizePreview;
      if (frame && !view.petRotation && (x < frame.x || x > frame.x + frame.width || y < frame.y || y > frame.y + frame.height)) return;
      if (costume.spine) return view.model.spineWorkshop?.hit(x, y);
      if (packed) return view.viewerPlayer.hitAt(x, y, !view.state.thirdPartyMenuEnabled);
      const point = view.model.toModelPosition(new PIXI.Point(x, y));
      const internal = view.model.internalModel;
      if (costume.cubism3) {
        point.x = (point.x - internal.originalWidth / 2) / internal.pixelsPerUnit;
        point.y = (point.y - internal.originalHeight / 2) / internal.pixelsPerUnit;
      }
      const contains = (box) => box && point.x >= box[0] && point.x <= box[2] && point.y >= box[1] && point.y <= box[3];
      if (desktopMenu !== regions.menu && contains(desktopMenu)) return "menu";
      return ["expression", "voice", "left", "right", "body", "wardrobe", "menu"].find((name) => contains(regions[name]));
    }
    let suppressClick = false;
    if (view.petWindow) {
      let drag, previousHit, previousPoint, lastPixelRead = 0, zoomActiveUntil = 0;
      const pixel = new Uint8Array(4);
      const setHit = (hit) => {
        if (hit === previousHit) return;
        previousHit = hit;
        window.desktopPet.hit(hit);
      };
      const cursor = (point) => {
        const { gl } = view.app.renderer;
        if (drag || view.petRotationGesture || subtitleDrag.dragging || performance.now() < zoomActiveUntil ||
            [$("#pet-menu"), $("#pet-menu-button"), $("#viewer-menu"), $("#exapi-bubble")].some(node => !node.hidden && rectContains(node.getBoundingClientRect(), point))) return setHit(true);
        if (!point || !view.model || !gl) {
          previousPoint = undefined;
          return setHit(false);
        }
        if (!subtitle.hidden) {
          const card = subtitle.getBoundingClientRect();
          if (point.x >= card.left && point.x <= card.right && point.y >= card.top && point.y <= card.bottom) {
            previousPoint = undefined;
            return setHit(true);
          }
        }
        const now = performance.now();
        const x = Math.floor(point.x * view.app.renderer.resolution);
        const y = gl.drawingBufferHeight - 1 - Math.floor(point.y * view.app.renderer.resolution);
        if (x < 0 || y < 0 || x >= gl.drawingBufferWidth || y >= gl.drawingBufferHeight) return setHit(false);
        if (previousPoint?.x === x && previousPoint.y === y && now - lastPixelRead < 150) return;
        previousPoint = { x, y };
        lastPixelRead = now;
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const hit = hitRegion({ clientX: point.x, clientY: point.y });
        setHit(pixel[3] > 8 || Boolean(packed ? hit?.region : hit));
      };
      view.stopPetCursor?.();
      view.stopPetCursor = window.desktopPet.watchCursor(cursor);
      host.onpointerdown = (event) => {
        if (!event.isPrimary || event.altKey || event.button !== 0) return;
        suppressClick = false;
        drag = { x: event.screenX, y: event.screenY, touch: event.pointerType === "touch" };
        window.desktopPet.drag("begin", Math.round(drag.x), Math.round(drag.y), drag.touch);
      };
      const track = host.onpointermove;
      host.onpointermove = (event) => {
        if (!drag || !(event.buttons & 1)) return track(event);
        const dx = event.screenX - drag.x;
        const dy = event.screenY - drag.y;
        if (!suppressClick && Math.hypot(dx, dy) < 4) return;
        if (!suppressClick) host.setPointerCapture(event.pointerId);
        suppressClick = true;
        window.desktopPet.drag("move", Math.round(event.screenX), Math.round(event.screenY), drag.touch);
      };
      const endDrag = () => {
        if (!drag) return;
        drag = null;
        window.desktopPet.drag("end");
      };
      view.endPetDrag = endDrag;
      host.onpointerup = host.onpointercancel = host.onlostpointercapture = endDrag;
      host.onpointerleave = () => {
        if (!suppressClick) endDrag();
        view.model?.internalModel?.focusController.focus(0, 0);
      };
      host.onwheel = (event) => {
        if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventDefault();
        const delta = event.deltaY || event.deltaX;
        if (drag || !delta) return;
        zoomActiveUntil = performance.now() + 180;
        const steps = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? delta / 100 :
          event.deltaMode === WheelEvent.DOM_DELTA_LINE ? delta / 3 : delta;
        window.desktopPet.zoom(-steps);
      };
      host.oncontextmenu = (event) => {
        event.preventDefault();
        if (!view.catalog.renderOnly) window.desktopPet.showPanel();
      };
    }
    view.interactAt = safely(async (event) => {
      if (document.documentElement.classList.contains("scene-edit") && !document.documentElement.classList.contains("scene-preview")) return;
      if (!view.model || !$("#model-loading").hidden) return;
      if (view.model.spineWorkshop) {
        const frame = host.getBoundingClientRect();
        view.model.spineWorkshop.tap(event.clientX - frame.left, event.clientY - frame.top);
        return;
      }
      const hit = hitRegion(event);
      if (view.catalog.viewerPackage) {
        if (!packed) return;
        if (hit) window.exapiRenderer?.clicked(hit.name);
        view.viewerPlayer.handlePointer(hit?.region, hit?.opaque, !view.state.thirdPartyMenuEnabled, hit?.actor,
          host.getBoundingClientRect(), view.app.screen);
        return;
      }
      const region = hit;
      if (!region) return;
      window.exapiRenderer?.clicked(region);
      if (region === "menu") {
        if (view.state.touchMenuEnabled !== false && (view.petWindow || view.wallpaper)) showPetMenu();
        return;
      }
      if (region === "body" && costume.flag) {
        if (view.state.settings.performanceEnabled) await enableAudio();
        await api("performance/touch", { role: view.catalog.id, costume: costume.flag });
        return;
      }
      if (region === "voice") await enableAudio();
      const kind = region === "wardrobe" ? "costume" : ["body", "left", "right"].includes(region) ? "action" : region;
      view.state = await api("operate", { kind, random: true, body: true, direction: region });
      if (kind === "costume") await applySelection(view.state);
      else renderState();
    });
    host.onclick = (event) => {
      if (event.target === host && viewerDragClick) {
        viewerDragClick = false;
        return view.interactAt(event);
      }
      if (event.target === view.app.view && !suppressClick) return view.interactAt(event);
    };
    if (view.wallpaper) window.sceneLayers?.firstFrame();
    view.viewerPlayer?.start();
    model.spineWorkshop?.start();
    window.spineWorkshop.showAppearanceControls($("#spine-appearance"), model.spineWorkshop, view.viewerPlayer);
    setTimeout(() => {
      if (token !== view.request || !view.model) return;
      if (!view.petWindow && !view.wallpaper) {
        if (!view.catalog.renderOnly) captureThumbnail(key);
        window.captureModelHistory?.();
      }
      if (view.tab === "costume") renderItems();
    }, 1000);
  } catch (error) {
    if (token === view.request) {
      if (keepCurrent && view.app) {
        view.model = null;
        window.spineWorkshop.showAppearanceControls($("#spine-appearance"), null);
        disposeModels(view.app.stage.removeChildren());
        view.app.renderer.clear();
      }
      $("#stage-error").hidden = false;
      if (currentCostume()?.spine) $("#stage-error p").textContent = error.message;
      if (view.petWindow && !view.model) window.desktopPet?.firstFrame?.();
      console.error("Model preview", error);
    }
  } finally {
    if (token === view.request) $("#model-loading").hidden = true;
  }
}

function captureThumbnail(key) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 220;
    canvas.height = 330;
    const source = view.app.view;
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL("image/webp", .8);
    view.thumbnails.set(key, image);
    const [role, costume] = key.split(":");
    api("thumbnail", { role, costume: Number(costume), image }).catch((error) => console.debug("Thumbnail cache", error));
    if (view.catalog.id === role) {
      const picture = $("#items").querySelector(`.costume-picture[data-costume="${costume}"]`);
      if (picture) {
        const thumbnail = document.createElement("img");
        thumbnail.src = image;
        thumbnail.alt = currentCostume().name;
        picture.replaceChildren(thumbnail);
      }
    }
    if (view.thumbnails.size > 80) view.thumbnails.delete(view.thumbnails.keys().next().value);
  } catch (error) { console.debug("Thumbnail", error); }
}

async function queueVisibleThumbnails() {
  if (thumbnailBusy || view.switchingCostume || view.tab !== "costume" || !view.app || !view.model || !$("#model-loading").hidden) return;
  const list = $("#items");
  const viewport = list.getBoundingClientRect();
  const candidates = [...list.querySelectorAll(".costume-picture")].filter((element) => {
    const costume = view.catalog.costumes.find((item) => item.id === Number(element.dataset.costume));
    return !costume.thumbnail && !view.thumbnails.has(`${view.catalog.id}:${element.dataset.costume}`);
  });
  const picture = candidates.find((element) => {
    const rectangle = element.getBoundingClientRect();
    return rectangle.bottom > viewport.top && rectangle.top < viewport.bottom + 120;
  });
  if (!picture) return;
  thumbnailBusy = true;
  const revision = view.importRevision;
  const role = view.catalog.id;
  const id = Number(picture.dataset.costume);
  let model;
  let texture;
  try {
    const url = `/api/preview/${role}/${id}`;
    const metadata = await previewConfig(url, revision);
    if (revision !== view.importRevision) return;
    model = await PIXI.live2d.Live2DModel.from(metadata, { autoUpdate: false, autoInteract: false, motionPreload: "NONE" });
    if (revision !== view.importRevision) return;
    synchronizeMotionFades(model, metadata);
    const bounds = model.getLocalBounds();
    model.anchor.set(.5, 1);
    model.scale.set(Math.min(208 / bounds.width, 315 / bounds.height));
    model.position.set(110, 325);
    model.update(0);
    texture = PIXI.RenderTexture.create({ width: 220, height: 330 });
    view.app.renderer.render(model, { renderTexture: texture });
    const imageUrl = await view.app.renderer.extract.base64(texture, "image/webp", .8);
    if (revision !== view.importRevision) return;
    view.thumbnails.set(`${role}:${id}`, imageUrl);
    api("thumbnail", { role, costume: id, image: imageUrl }).catch((error) => console.debug("Thumbnail cache", error));
    if (view.thumbnails.size > 80) view.thumbnails.delete(view.thumbnails.keys().next().value);
    if (view.catalog.id === role) {
      const target = list.querySelector(`.costume-picture[data-costume="${id}"]`);
      if (target) {
        const image = document.createElement("img");
        image.src = imageUrl;
        image.alt = view.catalog.costumes.find((costume) => costume.id === id).name;
        target.replaceChildren(image);
      }
    }
  } catch (error) {
    if (revision === view.importRevision) view.thumbnails.set(`${role}:${id}`, null);
    console.debug("Costume thumbnail", error);
  }
  finally {
    model?.destroy({ children: true });
    texture?.destroy(true);
    thumbnailBusy = false;
    if (view.tab === "costume") setTimeout(queueVisibleThumbnails, 350);
  }
}

function syncVoiceVolume() {
  if (!view.volume) return;
  const { petVisible, wallpaperActive } = view.state;
  const audible = view.catalog?.renderOnly || (petVisible ? view.petWindow : wallpaperActive ? view.wallpaper : !view.petWindow && !view.wallpaper);
  view.volume.gain.value = Number(audible);
}

function enableAudio() {
  if (!audioContext) {
    audioContext = new AudioContext();
    const source = audioContext.createMediaElementSource(audio);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    audioData = new Uint8Array(analyser.fftSize);
    view.volume = audioContext.createGain();
    source.connect(analyser);
    analyser.connect(view.volume);
    view.volume.connect(audioContext.destination);
    syncVoiceVolume();
  }
  return audioContext.resume();
}

function updateMouth() {
  const core = view.model?.internalModel?.coreModel;
  if (!core || !view.mouthIds.length) return;
  if (audio.paused || audio.ended || !analyser) { view.mouth = 0; return; }
  analyser.getByteTimeDomainData(audioData);
  const target = Math.min(1, audioData.reduce((total, value) => total + Math.abs(value - 128) / 128, 0) / audioData.length * 10);
  view.mouth += (target - view.mouth) * .35;
  window.viewerRuntime.applyMouth(core, view.mouthIds, view.mouth, false);
}

async function playItem(kind, item) {
  if (kind === "voice") await enableAudio();
  if (kind === "voice" && view.visibleVoice?.id === item.id && !audio.paused) {
    view.state = await api("stop", { kind });
    stopLocal(kind);
    return;
  }
  if (kind === "costume" && currentCostume().id === item.id) return;
  if (kind === "costume") return chooseCostume(item.id);
  view.state = await api("operate", { kind, id: item.id });
  if (kind === "costume") await applySelection(view.state);
  else renderState();
}

async function chooseCostume(id) {
  view.desiredCostume = id;
  if (view.switchingCostume) return;
  view.switchingCostume = true;
  const revision = view.importRevision;
  document.body.dataset.switching = "true";
  $("#model-loading").textContent = "正在换装";
  $("#model-loading").hidden = false;
  renderItems();
  try {
    while (view.desiredCostume !== view.state.settings.costume) {
      const target = view.desiredCostume;
      const result = await api("select", { role: view.catalog.id, costume: target });
      if (revision !== view.importRevision) return;
      view.state = result;
      if (view.desiredCostume === target) await applySelection(result);
    }
  } finally {
    view.switchingCostume = false;
    delete document.body.dataset.switching;
    $("#model-loading").hidden = true;
    renderState();
  }
}

async function applyPlay(data) {
  const { kind, item } = data;
  if (data.costume !== undefined && data.costume !== currentCostume().id) return;
  await view.modelReady;
  if (data.costume !== undefined && (data.costume !== currentCostume().id || data.costume !== view.modelCostumeId)) return;
  if (kind === "voice") {
    const generation = ++audioGeneration;
    audio.pause();
    viewerVoiceOwner = undefined;
    audio.src = item.url ?? asset(item.file);
    view.visibleVoice = item;
    updateSubtitle();
    try {
      await enableAudio();
      if (generation !== audioGeneration) return;
      await audio.play();
    } catch (error) {
      if (generation === audioGeneration) toast("浏览器已阻止声音播放");
    }
  } else if (kind === "action") {
    clearTimeout(actionTimer);
    if (item.viewerEvent && !await view.viewerPlayer?.workbench({ ...item, viewerActor: currentCostume().viewerActor })) return;
    view.currentAction = item;
    if (!item.viewerEvent) await view.model?.motion("page_" + item.id, 0, 3);
    const key = view.modelKey;
    actionTimer = setTimeout(() => {
      if (key !== view.modelKey || view.currentAction?.id !== item.id) return;
      view.currentAction = null;
      renderItems();
      updatePlaying();
    }, item.duration * 1000);
  } else if (kind === "expression") {
    if (item.viewerExpression) {
      if (!await view.viewerPlayer?.workbench({ ...item, viewerActor: currentCostume().viewerActor })) return;
      view.currentExpression = item.id;
    } else if (item.file) {
      const model = view.model;
      const manager = model?.internalModel?.motionManager.expressionManager;
      if (!manager) return;
      const applied = await model.expression(String(item.id));
      if (view.model !== model) return;
      const index = manager.getExpressionIndex(String(item.id));
      if (!applied && manager.currentExpression !== manager.expressions[index]) throw new Error("表情加载失败");
      manager.restoreExpression();
      view.currentExpression = item.id;
    } else resetExpression();
  }
  renderItems();
  updatePlaying();
}

function resetExpression() {
  view.currentExpression = null;
  view.viewerPlayer?.clearWorkbenchExpression();
  window.viewerRuntime.clearExpression(view.model);
  renderItems();
}

function stopLocal(kind) {
  if (kind === "voice") {
    ++audioGeneration;
    audio.pause();
    viewerVoiceOwner = undefined;
    view.visibleVoice = null;
    view.mouth = 0;
    updateSubtitle();
  } else if (kind === "action") {
    clearTimeout(actionTimer);
    view.currentAction = null;
    if (view.viewerPlayer) view.viewerPlayer.stopWorkbenchMotion();
    else view.model?.internalModel?.motionManager.stopAllMotions();
  } else if (kind === "expression") resetExpression();
  updatePlaying();
  if (view.catalog) renderItems();
}


function enableCaptionDrag(card, bounds, report = () => {}) {
  let position;
  let drag;
  const clamp = (point, size, extent) => {
    const inset = Math.min(size, extent) / 2;
    return Math.max(inset, Math.min(extent - inset, point));
  };

  function layout() {
    if (!card.hidden && position) {
      const area = bounds();
      if (area.width && area.height) {
        const x = clamp(position.x * area.width, card.offsetWidth, area.width);
        const y = clamp(position.y * area.height, card.offsetHeight, area.height);
        card.style.left = (area.x + x) + "px";
        card.style.top = (area.y + y) + "px";
        card.style.bottom = "auto";
        card.style.transform = "translate(-50%, -50%)";
      }
    }
    report(card.hidden ? null : card.getBoundingClientRect());
  }

  card.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    const rect = card.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2 };
    card.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  card.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId || card.hidden) return;
    const parent = card.offsetParent.getBoundingClientRect();
    const area = bounds();
    if (!area.width || !area.height) return;
    const x = event.clientX - parent.left - card.offsetParent.clientLeft - drag.x - area.x;
    const y = event.clientY - parent.top - card.offsetParent.clientTop - drag.y - area.y;
    position = { x: clamp(x, card.offsetWidth, area.width) / area.width,
      y: clamp(y, card.offsetHeight, area.height) / area.height };
    layout();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    card.addEventListener(type, (event) => {
      if (drag?.id === event.pointerId) drag = null;
    });
  }
  new ResizeObserver(layout).observe(card.parentElement);
  return { layout, get dragging() { return Boolean(drag) && !card.hidden; } };
}

function updateSubtitle() {
  const text = viewerCaption || (!audio.ended && (view.visibleVoice?.caption || view.visibleVoice?.name));
  const visible = Boolean(text && view.state?.settings.captions);
  subtitle.hidden = !visible;
  if (visible) {
    $("#subtitle-text").textContent = text;
  }
  subtitleDrag.layout();
}

function updatePlaying() {
  const item = view.visibleVoice || view.currentAction || (view.state?.looping.costume ? currentCostume() : null);
  $("#playing-title").textContent = item?.name || "待机";
  $("#playing-detail").textContent = item ? (view.visibleVoice ? "语音播放中" : view.currentAction ? "动作播放中" : "循环换装中") : "";
  $("#equalizer").classList.toggle("playing", Boolean(item));
}

async function stopAll() {
  view.state = await api("reset", {});
  for (const kind of ["action", "voice", "costume"]) stopLocal(kind);
  view.viewerPlayer?.clearLayerExpressions();
  resetExpression();
  renderState();
}

async function boot() {
  if (window.desktopPet) {
    document.title = "LuvPet";
    $(".brand span").textContent = "LuvPet";
  }
  if (view.petWindow && window.desktopPet.getFrame) {
    const frame = await window.desktopPet.getFrame();
    view.sizePreview ??= frame;
    view.petRotation = view.sizePreview?.rotation ?? 0;
  }
  view.standalone = true;
  view.state = await api("state");
  updateRoleVisibility();
  if (view.state.role) await applySelection(view.state);
  watchRoleEvents();
}

function updateRoleVisibility() {
  if (!view.state) return;
  const hasScene = Boolean(view.state.role || window.modelSlots?.count);
  const desktopControls = !view.petWindow && !view.wallpaper && Boolean(window.desktopPet) && hasScene;
  $("#pet-visibility").hidden = !desktopControls || !view.state.role;
  $("#open-model-slots").hidden = view.petWindow || view.wallpaper || !window.desktopPet;
  $("#apply-wallpaper").hidden = !desktopControls;
  $("#open-settings").hidden = view.petWindow || view.wallpaper || !window.desktopPet;
  document.documentElement.toggleAttribute("data-no-model", !hasScene);
  $("#immersive-preview").hidden = !desktopControls;
  if (view.standalone) {
    document.body.classList.add("standalone-preview");
    $("#exit-preview").hidden = Boolean(window.desktopPet);
    $(".breadcrumb").hidden = !view.state.role;
    $("#import-role").hidden = !view.state.role;
    $(".content").hidden = !hasScene;
    $("#role-welcome").hidden = hasScene;
    $(".control-panel").hidden = !view.state.role;
    if (!view.state.role) $("#model-loading").hidden = true;
    if (view.wallpaper && hasScene && !view.state.role) void window.sceneLayers?.firstFrame();
    if (window.desktopPet?.pickRole) {
      $("#import-formats").textContent = "选择 WPK、LPK 或 Live2D 模型 JSON。";
      $("#import-first-role").textContent = "选择文件";
    }
  }
}

function watchRoleEvents() {
  const events = new EventSource("/api/events");
  view.events = events;
  let eventQueue = Promise.resolve();
  const handleEvent = async (message) => {
    if (view.events !== events) return;
    const event = JSON.parse(message.data);
    if (event.state.role !== view.state?.role && event.type !== "selection") return;
    if (event.state.sequence < view.state.sequence) {
      if (event.type === "selection" && !view.switchingCostume &&
          event.state.settings.costume === view.state.settings.costume) await applySelection(view.state);
      return;
    }
    view.state = event.state;
    if (event.type === "selection") {
      if (!view.switchingCostume || event.state.settings.costume === view.desiredCostume) await applySelection(event.state);
    }
    else if (event.type === "play") await applyPlay(event.data);
    else if (event.type === "performance") {
      const { costume, tracks } = event.data;
      await Promise.all(Object.entries(tracks).map(([kind, item]) => applyPlay({ kind, item, costume })));
    }
    else if (event.type === "scene") window.sceneLayers?.receive(event.data);
    else if (event.type === "exapi-scene") window.sceneLayers?.receive(event.data, true);
    else if (event.type === "slots") window.modelSlots?.render(event.data);
    else if (event.type === "exapi") await window.exapiRenderer?.receive(event.data);
    else if (event.type === "stop" || (event.type === "ended" && event.data !== "voice" && !view.catalog?.viewerWorkbench)) stopLocal(event.data);
    else if (event.type === "clear-expression") resetExpression();
    else if (event.type === "reset") { for (const kind of loopKinds) stopLocal(kind); }
    else if (event.type === "notice") toast(event.data);
    renderState();
  };
  events.onmessage = (message) => {
    eventQueue = eventQueue.then(() => handleEvent(message)).catch((error) => toast(error.message));
  };
  events.onopen = safely(async () => {
    const state = await api("state");
    if (view.events === events) await applySelection(state);
  });

}

for (const id of ["#import-first-role", "#import-role"]) {
  $(id).addEventListener("click", () => {
    if (window.desktopPet?.pickRole) window.openModelLibrary?.();
    else toast("请在 LuvPet Windows 中选择模型文件。");
  });
}
$("#exit-preview").addEventListener("click", safely(async () => {
  await api("exit", {});
  view.events?.close();
  audio.pause();
  view.app?.stop();
  $(".content").hidden = $("#role-welcome").hidden = $("#import-role").hidden = $("#exit-preview").hidden = true;
  const status = $("#role-import-status");
  status.hidden = false;
  status.textContent = "控制台已退出，可以关闭此页面。";
}));
async function loadRolePackage(message, load) {
  const status = $("#role-import-status");
  delete status.dataset.error;
  status.hidden = false;
  status.textContent = message;
  $("#import-first-role").disabled = $("#import-role").disabled = true;
  const content = $(".content");
  content.inert = true;
  try {
    await preferenceQueue;
    if (await load()) {
      if (!window.PIXI?.live2d) {
        location.replace("/");
        return;
      }
      view.events?.close();
      view.events = null;
      ++view.importRevision;
      ++view.request;
      PIXI.utils.clearTextureCache();
      view.thumbnails.clear();
      view.scrollPositions.clear();
      view.state = await api("state");
      if (!window.Live2D && !view.state.renderOnly) {
        location.replace("/");
        return;
      }
      updateRoleVisibility();
      await applySelection(view.state, true);
      watchRoleEvents();
    }
    status.hidden = true;
  } catch (error) {
    status.dataset.error = "";
    status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") || "角色包加载失败";
  } finally {
    content.inert = false;
    $("#import-first-role").disabled = $("#import-role").disabled = false;
  }
}

document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => setTab(button.dataset.tab)));
document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => {
  view.favoriteCategory = button.dataset.filter;
  document.querySelectorAll("[data-filter]").forEach((entry) => entry.classList.toggle("selected", entry === button));
  renderItems();
}));
$("#item-search").addEventListener("input", renderItems);
document.querySelectorAll("[data-close-dialog]").forEach(button => button.addEventListener("click", () => {
  const dialog = button.closest("dialog");
  if (!dialog.dataset.busy) dialog.close();
}));
document.querySelectorAll(".voice-dialog").forEach(dialog => dialog.addEventListener("cancel", event => {
  if (dialog.dataset.busy) event.preventDefault();
}));
$("#items").addEventListener("scroll", queueVisibleThumbnails, { passive: true });
$("#favorites-filter").addEventListener("click", safely(async () => {
  if (loopKinds.includes(view.tab)) {
    await savePreference(view.tab + "Scope", view.onlyFavorites ? 0 : 1);
  } else { view.onlyFavorites = !view.onlyFavorites; renderItems(); }
}));
$("#empty-reset").addEventListener("click", () => { $("#item-search").value = ""; renderItems(); });
$("#loop").addEventListener("click", safely(async () => {
  const kind = view.tab;
  await preferenceQueue;
  if (view.state.looping[kind]) {
    view.state = await api("stop", { kind });
    stopLocal(kind);
  } else {
    if (kind === "voice") await enableAudio();
    view.state = await api("operate", { kind, random: true, loop: true });
  }
  renderState();
}));
document.querySelectorAll("[data-order]").forEach((button) => button.addEventListener("click", safely(() =>
  savePreference(view.tab + "Order", button.dataset.order)
)));
$("#loop-interval").addEventListener("change", safely((event) =>
  savePreference(view.tab + "Interval", Number(event.target.value))
));
for (const [id, key] of [["#captions-toggle", "captions"], ["#body-toggle", "bodyOnly"], ["#click-through-toggle", "preventClickThrough"], ["#touch-menu", "touchMenuEnabled"]]) {
  $(id).addEventListener("change", safely(async (event) => {
    const preference = id === "#touch-menu" && view.catalog?.viewerPackage ? "thirdPartyMenuEnabled" : key;
    try { view.state = await api("preference", { key: preference, value: event.target.checked }); }
    finally { renderState(); }
  }));
}
$("#open-performance").onclick = createPerformanceEditor({
  read: () => view.catalog && view.standalone && !view.catalog.renderOnly && {
    catalog: view.catalog,
    costume: currentCostume(),
    enabled: Boolean(view.state.settings.performanceEnabled),
    groups: view.state.settings.performanceGroups,
  },
  setEnabled: (role, value) => {
    if (role !== view.catalog?.id) throw new Error("已切换角色，请重新打开演出设置");
    return api("preference", { key: "performanceEnabled", value });
  },
  save: (role, costume, preset, group) => api("performance/save", { role, costume, preset, group }),
});
$("#open-settings").onclick = safely(async () => {
  $("#workshop-birthday").value = view.state?.workshopBirthday || "";
  $("#open-workshop-export").hidden = !window.desktopPet?.exportWorkshop || !view.catalog?.viewerPackage || view.catalog?.sourceModelJson;
  $("#settings").showModal();
  if (window.desktopPet) {
    const placement = await window.desktopPet.placement();
    $("#pet-placement").value = placement;
    $("#quick-button-toggle").checked = await window.desktopPet.quickButton();
    await showWindowTargets(placement === "window");
  }
});
$("#workshop-birthday").onchange = safely(async event => {
  const input = event.target;
  const value = input.value.trim();
  if (value && !window.viewerInteraction.validBirthday(value)) {
    input.value = view.state?.workshopBirthday || "";
    throw new Error("生日请按月-日填写，例如 08-16");
  }
  view.state = await api("preference", { key: "workshopBirthday", value });
  input.value = view.state.workshopBirthday;
});
$("#open-workshop-export").onclick = () => {
  $("#workshop-export-status").hidden = true;
  $("#workshop-export").showModal();
};
for (const [id, includeConfig] of [["#export-workshop-config", true], ["#export-workshop-base", false]]) {
  $(id).onclick = safely(async () => {
    const status = $("#workshop-export-status");
    const buttons = [$("#export-workshop-config"), $("#export-workshop-base")];
    for (const button of buttons) button.disabled = true;
    try {
      if (await window.desktopPet.exportWorkshop(includeConfig, view.catalog.workshopPackage ? "wpk" : "lpk")) $("#workshop-export").close();
    } catch (error) {
      status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
      status.hidden = false;
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  });
}
async function showWindowTargets(active) {
  $("#pet-window-picker").hidden = !active;
  if (!active) return;
  const { targets, attached } = await window.desktopPet.attachToWindow();
  const selector = $("#pet-attach-window");
  selector.replaceChildren(new Option("选择窗口", ""), ...targets.map(item => new Option(item.title, item.id)));
  selector.value = targets.some(item => item.id === attached?.id) ? attached.id : "";
}
$("#pet-placement").onchange = safely(async (event) => {
  const choice = event.target.value;
  if (choice !== "window") await window.desktopPet.placement(choice);
  await showWindowTargets(choice === "window");
});
$("#pet-attach-window").onchange = safely(async event => {
  if (event.target.value) await window.desktopPet.attachToWindow(event.target.value);
});
$("#quick-button-toggle").onchange = safely(async event => {
  event.target.checked = await window.desktopPet.quickButton(event.target.checked);
});
$("#performance-toggle").onclick = safely(() => savePreference("performanceEnabled", !view.state.settings.performanceEnabled));
$("#immersive-preview").onclick = () => setImmersive(!document.documentElement.classList.contains("immersive-preview"));
window.addEventListener("scene-editor-change", () => { showPetMenu(false); resetModelView(); });
$("#pet-visibility").addEventListener("click", safely(async () => {
  const button = $("#pet-visibility");
  button.disabled = true;
  try {
    await window.desktopPet.togglePet();
    view.state = await api("state");
  } finally { button.disabled = false; renderState(); }
}));
$("#stop-all").addEventListener("click", safely(stopAll));
document.querySelectorAll(".control-panel, .bottom-bar").forEach((element) => {
  element.addEventListener("pointerdown", (event) => event.stopPropagation());
  element.addEventListener("pointerup", (event) => event.stopPropagation());
  element.addEventListener("click", (event) => event.stopPropagation());
});
$("#clear-expression").addEventListener("click", safely(async () => {
  resetExpression();
  await api("operate", { kind: "expression", id: -1 });
}));
$("#reload-preview").addEventListener("click", safely(() => loadModel(view.modelKey)));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#viewer-menu").hidden) {
    closeSpineMenu?.();
    view.viewerPlayer?.closeMenu();
    return;
  }
  if (event.key === "Escape" && document.documentElement.classList.contains("immersive-preview")) setImmersive(false);
  if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) { event.preventDefault(); $("#item-search").focus(); }
  if (event.target.matches("[role=tab]") && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
    event.preventDefault();
    const tabs = [...document.querySelectorAll("[role=tab]")];
    const next = tabs[(tabs.indexOf(event.target) + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    setTab(next.dataset.tab);
    next.focus();
  }
});
audio.addEventListener("ended", () => {
  viewerVoiceOwner = undefined;
  view.visibleVoice = null;
  updateSubtitle();
  updatePlaying();
  renderItems();
});
audio.addEventListener("error", () => { if (audio.src) toast("语音载入失败，请重试"); });
const canvasHost = $("#canvas-host");
if (view.petWindow) {
  view.cancelPetRotation = bindRotationGestures(canvasHost, {
    target: () => view.model && canvasHost,
    readAngle: () => view.petRotation ?? 0,
    rotate: (_host, angle) => { view.petRotation = angle; resetModelView(); },
    reset: () => {
      view.petRotation = 0;
      resetModelView();
      window.desktopPet.transform(0, true);
    },
    start: () => { view.petRotationGesture = true; view.endPetDrag?.(); },
    readHeight: () => view.sizePreview?.height,
    pinch: height => window.desktopPet.pinch(height),
    finish: rotated => {
      view.petRotationGesture = false;
      if (rotated) window.desktopPet.transform(view.petRotation, false);
    },
  });
  let nextFrame, animate, pendingSizeFrame;
  const dimensions = ["x", "y", "width", "height"];
  function scheduleDraw() {
    if (!pendingSizeFrame) pendingSizeFrame = requestAnimationFrame(drawFrame);
  }
  function drawFrame() {
    pendingSizeFrame = null;
    const target = nextFrame ?? view.sizePreview;
    if (!target) return;
    // Keep the last painted canvas while Windows is still resizing the host.
    const viewportChanged = view.sizePreview?.surfaceWidth !== target.surfaceWidth ||
      view.sizePreview?.surfaceHeight !== target.surfaceHeight;
    if (viewportChanged && target.surfaceWidth != null && (Math.abs(canvasHost.clientWidth - target.surfaceWidth) > 6 ||
        Math.abs(canvasHost.clientHeight - target.surfaceHeight) > 6)) return;
    if (target.rotation !== view.sizePreview?.rotation && !view.petRotationGesture) view.petRotation = target.rotation ?? 0;
    const previous = view.sizePreview && {
      ...view.sizePreview,
      x: view.sizePreview.x + (view.sizePreview.originX ?? 0) - (target.originX ?? 0),
      y: view.sizePreview.y + (view.sizePreview.originY ?? 0) - (target.originY ?? 0),
    };
    const moving = animate && previous && dimensions.some(key => Math.abs(target[key] - previous[key]) >= .5);
    view.sizePreview = moving ? {
      ...target,
      ...Object.fromEntries(dimensions.map(key => [key, previous[key] + (target[key] - previous[key]) * .38])),
    } : target;
    const resized = syncRendererSize(target.surfaceWidth ?? canvasHost.clientWidth, target.surfaceHeight ?? canvasHost.clientHeight);
    resetModelView();
    if (resized && view.model) view.app.renderer.render(view.app.stage, { clear: true });
    if (moving) scheduleDraw();
  }
  new ResizeObserver(scheduleDraw).observe(canvasHost);
  addEventListener("resize", scheduleDraw);
  watchScreenDensity(scheduleDraw);
  window.desktopPet.watchSize((bounds, animated) => {
    nextFrame = bounds;
    animate = animated;
    scheduleDraw();
  });
} else {
  new ResizeObserver(resetModelView).observe(canvasHost);
  watchScreenDensity(resetModelView);
}
new ResizeObserver(updateTabIndicator).observe($(".tabs"));
document.fonts.ready.then(updateTabIndicator);
window.desktopPet?.watchWallpaperResult?.((applied) => {
  if (!document.hidden) showWallpaperResult(applied);
});
boot().catch((error) => toast(error.message)).finally(() => {
  if (!document.documentElement.hasAttribute("data-starting")) return;
  requestAnimationFrame(() => requestAnimationFrame(() => delete document.documentElement.dataset.starting));
});
