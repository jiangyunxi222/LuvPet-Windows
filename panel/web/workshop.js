"use strict";

(() => {
  const desktop = window.desktopPet;
  if (view.petWindow || view.wallpaper || !desktop?.workshopCatalog) return;
  const dialog = $("#workshop-library");
  const search = $("#workshop-search");
  const source = $("#workshop-source");
  const list = $("#workshop-models");
  const status = $("#workshop-status");
  const refresh = $("#workshop-refresh");
  let models = [], failed = [], active = null, requested = false;

  function report(message) {
    status.hidden = !message;
    status.textContent = message;
  }

  function render() {
    const fragments = document.createDocumentFragment();
    const words = search.value.trim().toLowerCase().split(/\s+/);
    for (const model of models) {
      if (source.value && source.value !== model.library) continue;
      const text = `${model.name} ${model.group} ${model.library}`.toLowerCase();
      if (!words.every(word => text.includes(word))) continue;
      const row = document.createElement("li");
      const cover = document.createElement("img");
      cover.alt = "";
      cover.loading = "lazy";
      cover.referrerPolicy = "no-referrer";
      cover.src = model.cover;
      const info = document.createElement("div");
      info.className = "workshop-model-info";
      const title = button(model.name, "", safely(() => desktop.workshopDetail(model.key)));
      title.title = "在 GitHub 查看角色资料";
      const description = document.createElement("small");
      description.textContent = [model.group, `${(model.bytes / 1024 ** 2).toFixed(1)} MB`].filter(Boolean).join(" · ");
      info.append(title, description);
      const install = button(active === model.key ? "处理中" : "下载", "subtle-button", () => download(model));
      install.setAttribute("aria-label", `下载 ${model.name}`);
      install.disabled = Boolean(active);
      row.append(cover, info, install);
      fragments.append(row);
    }
    list.replaceChildren(fragments);
    if (!active) report(failed.length ? `暂时无法刷新 ${failed.join("、")}。` : list.childElementCount ? "" : "没有符合条件的角色。");
  }

  async function reload() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    if (!active) report("正在读取工坊…");
    try {
      const result = await desktop.workshopCatalog();
      if (!result) return;
      requested = true;
      models = result.models;
      failed = result.failed;
      const selected = source.value;
      source.replaceChildren(new Option("全部", ""), ...result.libraries.map(library => new Option(library.name, library.id)));
      source.value = result.libraries.some(library => library.id === selected) ? selected : "";
      render();
    } catch (error) {
      if (!active) report(error.message);
    } finally {
      refresh.disabled = false;
    }
  }

  async function download(model) {
    if (active) return;
    active = model.key;
    render();
    report(`正在下载 ${model.name}…`);
    let message = "";
    try {
      if (!await desktop.workshopInstall(model.key)) return;
      dialog.close();
      await loadRolePackage("正在加载模型…", async () => true);
      await window.openModelRecords();
    } catch (error) {
      message = error.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
    } finally {
      active = null;
      render();
      if (message) {
        if (dialog.open) report(message);
        else toast(message);
      }
    }
  }

  desktop.watchWorkshopProgress(update => {
    if (update.key !== active) return;
    report(update.importing ? "正在导入角色…" : `正在下载 ${Math.floor(100 * update.received / update.total)}%`);
  });
  function open() {
    const records = $("#app-library");
    if (records.open) records.close();
    if (!dialog.open) dialog.showModal();
    if (!requested) void reload();
    search.focus();
  }
  $("#workshop-first-role").hidden = false;
  $("#workshop-first-role").onclick = open;
  $("#app-library-workshop").onclick = open;
  search.oninput = render;
  source.onchange = render;
  refresh.onclick = reload;
})();
