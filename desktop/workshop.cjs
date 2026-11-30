const { createWriteStream } = require("node:fs");
const { mkdir, rename, stat, unlink } = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const owner = "jiangyunxi222";
const libraries = [
  { id: "garupa", name: "Garupa", repository: "GarupaLive2D-Workshop" },
  { id: "ournotes", name: "OurNotes", repository: "OurNotesLive2D-Workshop" },
];
const hosts = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
const maximumIndex = 512 * 1024;
const maximumModel = 2 * 1024 ** 3;

function root(library) {
  return `https://github.com/${owner}/${library.repository}`;
}

function characterPath(value, filename) {
  const segments = typeof value === "string" ? value.split("/") : [];
  if (segments.length !== 5 || segments[0] !== "workshop" || segments[1] !== "characters"
      || segments[4] !== filename || segments.some(part => !part || part === "." || part === ".."
        || /[\\\u0000-\u001f]/.test(part))) throw new Error("角色素材路径无效。");
  return segments.map(encodeURIComponent).join("/");
}

function parseCatalog(library, catalog) {
  const { version, models } = catalog;
  if (typeof version !== "string" || !/^v\d{1,12}\.\d{1,12}\.\d{1,12}$/.test(version)
      || !Array.isArray(models) || models.length < 1 || models.length > 1000) {
    throw new Error("工坊发布索引无效。");
  }
  const seen = new Set();
  return models.map(row => {
    const { id, name, group, file, bytes, cover, entry, sourceRef = version } = row;
    if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id) || seen.has(id)
        || typeof name !== "string" || !name.trim() || name.length > 200
        || typeof group !== "string" || group.length > 200 || typeof file !== "string"
        || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}\.wpk$/.test(file)
        || (sourceRef !== version && (typeof sourceRef !== "string" || !/^[0-9a-f]{40}$/.test(sourceRef)))
        || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maximumModel) {
      throw new Error("工坊角色索引无效。");
    }
    seen.add(id);
    return { key: `${library.id}-${id}`, library: library.id, version, name: name.trim(), group, file, bytes,
      download: `${root(library)}/releases/download/${version}/${encodeURIComponent(file)}`,
      cover: `https://raw.githubusercontent.com/${owner}/${library.repository}/${sourceRef}/${characterPath(cover, "cover.png")}`,
      detail: `${root(library)}/blob/${sourceRef}/${characterPath(entry, "entry.json")}` };
  });
}

async function githubResponse(value, signal, request) {
  let url = new URL(value);
  for (let redirects = 0; redirects < 5; redirects += 1) {
    if (url.protocol !== "https:" || !hosts.has(url.hostname) || url.port || url.username || url.password) {
      throw new Error("工坊下载地址无效。");
    }
    const response = await request(url, { redirect: "manual", signal, headers: { "User-Agent": "LuvPet-Windows" } });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const next = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !next) {
      throw new Error(`GitHub 返回 HTTP ${response.status}。`);
    }
    url = new URL(next, url);
  }
  throw new Error("GitHub 跳转次数过多。");
}

async function fetchCatalog(library, request) {
  const response = await githubResponse(`${root(library)}/releases/latest/download/catalog.json`,
    AbortSignal.timeout(15000), request);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximumIndex) throw new Error("工坊发布索引过大。");
    chunks.push(chunk);
  }
  return parseCatalog(library, JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

function createWorkshop(folder, importRole, request = fetch) {
  const byLibrary = new Map();
  let busy = false;
  function modelFor(key) {
    return [...byLibrary.values()].flat().find(model => model.key === key);
  }
  return {
    async catalog() {
      const results = await Promise.allSettled(libraries.map(library =>
        fetchCatalog(library, request).catch(() => fetchCatalog(library, request))));
      const failed = [];
      for (const [index, result] of results.entries()) {
        const library = libraries[index];
        if (result.status === "fulfilled") byLibrary.set(library.id, result.value);
        else failed.push(library.name);
      }
      return { libraries: libraries.map(({ id, name }) => ({ id, name })), models: [...byLibrary.values()].flat(), failed };
    },
    model: modelFor,
    async install(key, progress) {
      const model = modelFor(key);
      if (!model) throw new Error("这个角色已不在工坊索引中，请刷新。");
      if (busy) throw new Error("已有一个工坊角色正在导入。");
      busy = true;
      const directory = path.join(folder, model.key, model.version);
      const target = path.join(directory, model.file);
      const temporary = path.join(directory, `${randomUUID()}.part`);
      let received = 0;
      let saved = false;
      try {
        await mkdir(directory, { recursive: true });
        const available = await stat(target).catch(error => {
          if (error.code !== "ENOENT") throw error;
        });
        if (!available?.isFile() || available.size !== model.bytes) {
          const response = await githubResponse(model.download, AbortSignal.timeout(15 * 60 * 1000), request);
          let updated = 0;
          const count = new Transform({
            transform(chunk, _encoding, done) {
              received += chunk.length;
              if (received > model.bytes) return done(new Error("下载文件大小与工坊索引不一致。"));
              const now = Date.now();
              if (now - updated >= 150) {
                updated = now;
                progress(received, model.bytes, false);
              }
              done(null, chunk);
            },
          });
          await pipeline(response.body, count, createWriteStream(temporary, { flags: "wx" }));
          if (received !== model.bytes) throw new Error("下载文件不完整，请重试。");
          await rename(temporary, target);
          saved = true;
        }
        progress(model.bytes, model.bytes, true);
        await importRole(target);
        return target;
      } catch (error) {
        if (saved) await unlink(target).catch(() => {});
        throw error;
      } finally {
        await unlink(temporary).catch(() => {});
        busy = false;
      }
    },
  };
}

module.exports = { createWorkshop, parseCatalog };
