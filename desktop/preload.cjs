const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopPet", {
  showPanel: () => ipcRenderer.send("pet:panel"),
  firstFrame: () => ipcRenderer.send("pet:first-frame"),
  hit: (active) => ipcRenderer.send("pet:hit", active),
  watchCursor: (callback) => {
    const listener = (_event, point) => callback(point);
    ipcRenderer.on("pet:cursor", listener);
    return () => ipcRenderer.removeListener("pet:cursor", listener);
  },
  getFrame: () => ipcRenderer.invoke("pet:frame"),
  setPlacementModel: (model) => ipcRenderer.invoke("pet:placement-model", model),
  watchSize: (callback) => { ipcRenderer.on("pet:size-preview", (_event, bounds, animate) => callback(bounds, animate)); },
  drag: (operation, x, y, touch) => ipcRenderer.send("pet:drag", operation, x, y, touch),
  zoom: (direction) => ipcRenderer.send("pet:zoom", direction),
  pinch: (height) => ipcRenderer.send("pet:pinch", height),
  transform: (rotation, reset) => ipcRenderer.send("pet:transform", rotation, reset),
  pickRole: () => ipcRenderer.invoke("pet:pick-role"),
  workshopCatalog: () => ipcRenderer.invoke("workshop:catalog"),
  workshopDetail: (key) => ipcRenderer.invoke("workshop:detail", key),
  workshopInstall: (key) => ipcRenderer.invoke("workshop:install", key),
  watchWorkshopProgress: (callback) => ipcRenderer.on("workshop:progress", (_event, progress) => callback(progress)),
  exportWorkshop: (includeConfig, format) => ipcRenderer.invoke("workshop:export", includeConfig, format),
  togglePet: () => ipcRenderer.invoke("pet:toggle"),
  toggleWallpaper: (displayId) => ipcRenderer.invoke("wallpaper:toggle", displayId),
  applyWallpaper: (layers, displayId) => ipcRenderer.invoke("wallpaper:apply", layers, displayId),
  wallpaperDisplay: (id) => ipcRenderer.invoke("wallpaper:display", id),
  exapi: (enabled) => ipcRenderer.invoke("exapi:configure", enabled),
  exapiPosition: (x, y) => ipcRenderer.invoke("exapi:position", x, y),
  watchWallpaperResult: (callback) => ipcRenderer.on("wallpaper:result", (_event, applied) => callback(applied)),
  wallpaperFirstFrame: () => ipcRenderer.send("wallpaper:first-frame"),
  watchWallpaperPointer: (callback) => ipcRenderer.on("wallpaper:pointer", (_event, pointer) => callback(pointer)),
  captureScene: (rect) => ipcRenderer.invoke("manager:capture", rect),
  fullscreen: (active) => ipcRenderer.send("manager:fullscreen", active),
  placement: (layer) => ipcRenderer.invoke("pet:placement", layer),
  attachToWindow: (id) => ipcRenderer.invoke("pet:attach", id),
  quickButton: (enabled) => ipcRenderer.invoke("tray:float", enabled),
  systemMetrics: () => ipcRenderer.invoke("desktop:metrics"),
  stopDisplay: () => ipcRenderer.send("desktop:stop"),
  theme: () => ipcRenderer.invoke("theme:get"),
  setTheme: (theme) => ipcRenderer.send("theme:set", theme),
  watchTheme: (callback) => ipcRenderer.on("theme:changed", (_event, theme) => callback(theme)),
});
