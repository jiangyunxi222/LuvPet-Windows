(() => {
  "use strict";

  const field = (entry, name, legacy = name.toLowerCase()) => entry?.[name] ?? entry?.[legacy];
  const enabled = value => ![false, 0, "false", "0"].includes(value);
  const records = value => Array.isArray(value) ? value : [];
  const MAX_DRAG_CONTROLLERS = 256;
  const variableSaves = new WeakMap();
  function textureUrl(url, anisotropy) {
    if (anisotropy === undefined) return url;
    const variant = new URL(url, location.href);
    variant.searchParams.set("aniso", anisotropy);
    return variant.href;
  }
  const normalizeRoute = value => String(value ?? "").toLowerCase().replace(/[\s_-]/g, "").replace(/#\d+$/, "");
  const motionGroup = (groups, wanted) => Object.keys(groups || {}).find(key =>
    normalizeRoute(key) === wanted);
  const ops = (row, key = "Command", legacy = "command") => typeof field(row, key, legacy) === "string"
    ? field(row, key, legacy).split(";").slice(0, 128).map(task =>
      (task.match(/(?:\\ |[^\s])+/g) || []).map(word => word.replace(/\\ /g, " "))) : [];

  const plainText = value => String(value ?? "").replace(/<\/?(?:size|color|b|i)[^>]*>/gi, "")
    .replaceAll("{$br}", "\n").trim().slice(0, 1000);
  const menuText = value => plainText(value).slice(0, 220);
  const comparisons = {
    greater: (a, b) => a > b, greater_equal: (a, b) => a >= b,
    lower: (a, b) => a < b, lower_equal: (a, b) => a <= b,
    equal: (a, b) => a === b, not_equal: (a, b) => a !== b,
  };
  const operations = {
    assign: (_a, b) => b, add: (a, b) => a + b, subtract: (a, b) => a - b,
    substract: (a, b) => a - b, multiply: (a, b) => a * b, divide: (a, b) => a / b,
    round: (value, digits) => Number.isInteger(digits) && digits >= 0 && digits <= 15
      ? Number(value.toFixed(digits)) : undefined,
  };
  const eventRef = value => String(value ?? "").trim().toLowerCase();
  const leaveGroup = /^leave_?(\d+)_(\d+)_(\d+)$/i;
  const bounded = (value, min, max, fallback = min) => Number.isFinite(Number(value))
    ? Math.max(min, Math.min(max, Number(value))) : fallback;
  const languageCode = value => {
    const [code, variant] = String(value ?? "").trim().toLowerCase().replaceAll("_", "-").split("-");
    if (code === "zh") return ["hant", "tw", "hk", "mo"].includes(variant) ? "zht" : "zhs";
    return code;
  };

  let birthdaySource;
  const dateFields = [["Hour", 0, 23], ["Minute", 0, 59], ["Month", 1, 12], ["Day", 1, 31]];

  function validBirthday(value) {
    if (typeof value !== "string" || !/^\d{2}-\d{2}$/.test(value)) return false;
    const [month, day] = value.split("-").map(Number);
    const date = new Date(2000, month - 1, day);
    return date.getMonth() === month - 1 && date.getDate() === day;
  }

  function motionTime(row, timestamp = Date.now()) {
    const rule = field(row, "TimeLimit", "time_limit");
    if (!rule || typeof rule !== "object") return 0;
    const values = dateFields.map(([name, min, max]) => {
      const raw = field(rule, name);
      if (raw == null || raw === "" || Number(raw) === -1) return -1;
      const value = Number(raw);
      return Number.isInteger(value) && value >= min && value <= max ? value : NaN;
    });
    if (values.some(Number.isNaN)) return -1;
    let [hour, minute, month, day] = values;
    if (enabled(field(rule, "Birthday") ?? false)) {
      const birthday = birthdaySource?.();
      if (!validBirthday(birthday)) return -1;
      [month, day] = birthday.split("-").map(Number);
    }
    if ([hour, minute, month, day].every(value => value < 0)) return 0;
    const now = new Date(timestamp);
    const sameDate = date => (month < 0 || date.getMonth() + 1 === month) && (day < 0 || date.getDate() === day);
    const sustain = Number(field(rule, "Sustain"));
    if (!Number.isInteger(sustain) || sustain <= 0) {
      return sameDate(now) && (hour < 0 || now.getHours() === hour) &&
        (minute < 0 || now.getMinutes() === minute) ? 1 : -1;
    }

    const end = now.getTime(), earliest = end - Math.min(sustain, 2147483647) * 60_000;
    const cursor = new Date(end);
    // Eight years cover the longest interval between two valid February 29 dates.
    for (let days = 0; days <= 2923 && cursor.getTime() >= earliest; days++) {
      if (sameDate(cursor)) {
        const start = new Date(cursor);
        const hourly = hour < 0 && minute >= 0;
        start.setHours(hourly ? cursor.getHours() : Math.max(0, hour), Math.max(0, minute), 0, 0);
        if (hourly && start.getTime() > end) start.setHours(start.getHours() - 1);
        if (sameDate(start) && start.getTime() <= end && start.getTime() > earliest) return 1;
      }
      cursor.setHours(23, 59, 59, 999);
      cursor.setDate(cursor.getDate() - 1);
    }
    return -1;
  }

  function skipIgnorableAfterTimed(candidates, eventFor) {
    const firstTimed = candidates.findIndex(candidate => candidate.time === 1);
    if (firstTimed < 0) return candidates;
    return candidates.filter((candidate, index) => index <= firstTimed || candidate.time === 1 ||
      !enabled(field(eventFor(candidate), "Ignorable") ?? false));
  }

  function numericValue(value, state) {
    const token = String(value ?? "").trim();
    if (token.startsWith("$")) return state?.variables.get(token.slice(1)) ?? 0;
    if (token.startsWith("@")) return state?.readParameter(token.slice(1));
    const random = /^(randf?)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(token);
    if (random) {
      const first = Number(random[2]), last = Number(random[3]);
      const min = Math.min(first, last), max = Math.max(first, last);
      if (random[1] === "randf") return min + Math.random() * (max - min);
      return Math.ceil(min) + Math.floor(Math.random() * Math.max(1, Math.floor(max) - Math.ceil(min) + 1));
    }
    return token ? Number(token) : undefined;
  }

  function resolveOverride(action, state) {
    const fade = numericValue(action.fade, state);
    return { ...action, value: numericValue(action.value, state), duration: bounded(fade, 0, 120000, 300) };
  }

  function variableRules(row) {
    return records(field(row, "VarFloats", "var_floats")).slice(0, 128).map(entry => {
      const name = field(entry, "Name");
      const [op, value] = String(field(entry, "Code") ?? "").trim().split(/\s+/, 2);
      return { name, op, value };
    }).filter(({ name }) => typeof name === "string" && name);
  }

  const isVariableOperation = ({op}) => Object.hasOwn(operations, op) || op === "init";

  function variablesMatch(rules, state) {
    return rules.every(({ name, op, value }) => !Object.hasOwn(comparisons, op) ||
      comparisons[op](numericValue(name.startsWith("@") ? name : "$" + name, state), numericValue(value, state)));
  }

  function createVariables(storage, scope = "") {
    const saved = Object.hasOwn(storage?.saved ?? {}, scope) ? storage.saved[scope] : {};
    const values = new Map(Object.entries(saved ?? {}).filter(([, value]) => Number.isFinite(value)));
    if (storage?.update) variableSaves.set(values, changes => storage.update(scope, changes));
    return values;
  }

  function stateRequirements(row) {
    return new Map(variableRules(row).filter(rule => rule.op === "equal" && rule.value?.trim() &&
      Number.isFinite(Number(rule.value))).map(rule => [rule.name, Number(rule.value)]));
  }

  // The transparent v11 overlay used by our Workshop models has constant,
  // rectangular meshes. Decode just that layout and use ordinary drawable hits
  // for models whose hit areas are part of the visible Live2D model.
  function overlayRegions(bytes, areas, modern) {
    const data = new DataView(bytes);
    if (data.byteLength < 24 || data.getUint32(0) !== 0x6d6f630b) return [];
    const end = data.byteLength - 12;
    const width = data.getInt32(end);
    const height = data.getInt32(end + 4);
    if (width <= 0 || height <= 0) return [];
    const input = new Uint8Array(bytes);
    const mesh = new Set(areas.map(area => area.id));
    const decoder = new TextDecoder();
    const result = [];
    for (let offset = 4; offset + 105 < end; offset++) {
      if (input[offset] !== 70 || input[offset + 1] !== 50) continue;
      const length = input[offset + 2];
      if (length > 80) continue;
      const name = decoder.decode(input.subarray(offset + 3, offset + 3 + length));
      if (!mesh.has(name)) continue;
      const header = offset + 3 + length;
      if (input[header] !== 51 || decoder.decode(input.subarray(header + 2, header + 10)) !== "DST_BASE") continue;
      const marker = header + 66;
      if (marker + 36 > end || data.getUint32(marker) !== 0x0f011b08) continue;
      const left = data.getFloat32(marker + 4);
      const top = data.getFloat32(marker + 8);
      const right = data.getFloat32(marker + 12);
      const bottom = data.getFloat32(marker + 24);
      if (![left, top, right, bottom].every(Number.isFinite) || left >= right || top >= bottom) continue;
      const box = modern
        ? [left / width * 2 - 1, top / height * 2 - 1, right / width * 2 - 1, bottom / height * 2 - 1]
        : [left, top, right, bottom];
      const uv = marker + 70 <= end && data.getUint16(marker + 36) === 0x1b08
        ? [38, 42, 46, 58].map(offset => data.getFloat32(marker + offset)) : [];
      result.push({ ...areas.find(area => area.id === name), box,
        ...(uv.length && uv.every(value => value >= 0 && value <= 1) && uv[0] < uv[2] && uv[1] < uv[3] ? {uv} : {}) });
    }
    return result;
  }

  async function load(url, controls, shareChildVariables = true, variableStorage) {
    const response = await fetch(url);
    if (!response.ok) throw new Error("模型交互配置读取失败");
    const descriptor = await response.json();
    // Earlier model records stored this policy in the graph itself.
    const policy = controls ?? descriptor;
    const graph = new Map(Object.entries(descriptor.models));
    const root = graph.get(descriptor.root);
    const carrier = root.id.includes("l2d_carrier_");
    const costumePrefix = root.id + "_costume_";
    const directory = new URL(".", new URL(url, location.href));
    const path = filename => {
      const resource = new URL(filename, directory);
      if (resource.origin !== directory.origin || !resource.pathname.startsWith(directory.pathname)) {
        throw new Error("模型资源路径无效");
      }
      return resource.href;
    };
    const prepared = new Map();
    const variables = createVariables(variableStorage);
    const childVariables = new Map();
    const addresses = new Map([...graph].map(([name, record]) => [record, name]));
    const namedModels = new Map();
    for (const record of graph.values()) {
      if (record.id && !namedModels.has(record.id)) namedModels.set(record.id, record);
    }
    const menuModels = new Set(records(descriptor.menuModels));
    const visible = record => !menuModels.has(addresses.get(record)) && records(field(record?.model, "Textures")).length > 0;
    let initial = descriptor.initial;
    if (carrier && initial === descriptor.root) {
      // Older imports could store the carrier as the preview instead of its first outfit.
      const outfits = [...graph].flatMap(([key, record]) => {
        if (!record.id?.startsWith(costumePrefix) || !visible(record)) return [];
        const suffix = record.id.slice(costumePrefix.length);
        return /^\d+$/.test(suffix) ? [{ key, order: Number(suffix) }] : [];
      });
      initial = outfits.sort((a, b) => a.order - b.order)[0]?.key ?? initial;
    }
    const disableTouch = Object.hasOwn(policy, "touch") && Object.keys(policy.touch).length === 0;
    const touch = new Map(Object.entries(policy.touch || {}));
    const menuAreas = new Set(["menu", "uimain", "openmenu", "showmenu", "tapmenu", "hitareamenu", "菜单", "打开菜单", "主菜单",
      ...records(policy.menuAreas).filter(name => typeof name === "string").map(normalizeRoute)]);

    async function prepare(key) {
      if (prepared.has(key)) return prepared.get(key);
      const selected = graph.get(key);
      const level = Number(field(selected.options, "AnisoLevel", "aniso_level") ??
        field(selected.nativeOptions, "AnisoLevel", "aniso_level"));
      const textureAnisotropy = Number.isInteger(level) && level >= 2 && level <= 9 ? level : undefined;
      const maskSize = Number(field(selected.options, "MaskBufferSize", "mask_buffer_size"));
      const maskFilter = field(selected.options, "MaskTexFilterMode", "mask_tex_filter_mode");
      const clippingMask = {
        size: Number.isSafeInteger(maskSize) && maskSize > 0 ? maskSize : undefined,
        point: maskFilter === 0 || maskFilter === "0",
      };
      const texturePath = filename => textureUrl(path(filename), textureAnisotropy);
      const carrierCostume = carrier && selected.id.startsWith(costumePrefix)
        ? Number(selected.id.slice(costumePrefix.length)) : 0;
      const overlay = [...graph.values()].find(record => selected.id && record.id === selected.id + "_hits");
      const originalSource = overlay || selected;
      const primaryControls = touch.get(key);
      const overlayControls = touch.get(addresses.get(overlay));
      const controlled = disableTouch || Boolean(primaryControls || overlayControls);
      const controlsVisibleModel = primaryControls && (primaryControls.areas.length || !overlayControls);
      const source = controlsVisibleModel ? selected : overlay || selected;
      const touchConfig = controlsVisibleModel ? primaryControls : overlayControls;
      const overlayGeometry = Boolean(overlay && source === overlay);
      const activeModels = new Map([[root.id, root], [selected.id, selected]]);
      if (overlay) activeModels.set(overlay.id, overlay);
      const groups = new Map();
      const choices = new Map();
      const groupRoutes = new Map();
      const motions = {};
      const expressions = [];
      const expressionNames = new Set();
      const expressionFiles = new Map();
      const keyFor = (a, b) => selected.modern ? a : b;

      function action(record, row) {
        const result = [];
        const file = record.resources[field(row, "File")];
        const sound = record.resources[field(row, "Sound")];
        if (file && record === selected) {
          const loop = Number(field(row, "WrapMode", "wrap_mode")) === 1 ||
            enabled(field(row, "FileLoop", "file_loop") ?? false);
          const fadeIn = selected.modern ? row.FadeInTime ?? row.FadeIn / 1000 : row.fade_in;
          const fadeOut = selected.modern ? row.FadeOutTime ?? row.FadeOut / 1000 : row.fade_out;
          const configuredSpeed = selected.modern ? Number(field(row, "Speed")) : 1;
          const speed = Number.isFinite(configuredSpeed) && configuredSpeed > 0 ? configuredSpeed : 1;
          // The SDK caches each motion by group. A shared file can still have
          // different playback settings in different workshop events.
          const motionKey = JSON.stringify([file, loop, fadeIn, fadeOut, speed]);
          let group = groups.get(motionKey);
          if (group === undefined) {
            group = "viewer_" + groups.size;
            groups.set(motionKey, group);
            motions[group] = [{
              [keyFor("File", "file")]: path(file),
              ...(Number.isFinite(fadeIn) ? { [keyFor("FadeInTime", "fade_in")]: fadeIn } : {}),
              ...(Number.isFinite(fadeOut) ? { [keyFor("FadeOutTime", "fade_out")]: fadeOut } : {}),
              ...(loop ? { viewerLoop: true } : {}),
              ...(speed === 1 ? {} : { viewerSpeed: speed }),
            }];
          }
          result.push({ motion: group, motionLoop: loop });
        }
        if (sound) result.push({
          sound: new URL(path(sound)).pathname, text: plainText(field(row, "Text")),
          channel: Math.floor(bounded(field(row, "SoundChannel", "sound_channel"), 0, 2)),
          soundDelay: bounded(field(row, "SoundDelay", "sound_delay"), 0, 120000),
          textDelay: field(row, "TextDelay", "text_delay") === undefined ? undefined :
            bounded(field(row, "TextDelay", "text_delay"), 0, 120000),
          textDuration: Number(field(row, "TextDuration", "text_duration")),
          soundVolume: bounded(field(row, "SoundVolume", "sound_volume"), 0, 1, 1),
          soundLoop: enabled(field(row, "SoundLoop", "sound_loop") ?? false),
        });
        if (result.length === 2) return [{ ...result[0], ...result[1] }];
        return result;
      }

      // Choices can be the only reference to a motion. The workbench copies
      // these definitions when it constructs the Cubism model.
      for (const rows of Object.values(selected.groups)) {
        for (const row of records(rows).slice(0, 512)) action(selected, row);
      }

      function expression(file, name) {
        const url = path(file);
        if (!name) {
          name = expressionFiles.get(url);
          if (name !== undefined) return { expression: name };
          name = file;
          for (let suffix = 1; expressionNames.has(name); suffix++) name = file + "#" + suffix;
        }
        if (!expressionNames.has(name)) {
          expressions.push({ [keyFor("Name", "name")]: name, [keyFor("File", "file")]: url });
          expressionNames.add(name);
          if (!expressionFiles.has(url)) expressionFiles.set(url, name);
        }
        return { expression: name };
      }
      for (const entry of records(selected.expressions)) {
        const file = selected.resources[field(entry, "File")];
        if (file) expression(file, field(entry, "Name") || file);
      }
      const declaredExpressionNames = new Set(expressionNames);
      for (const rows of Object.values(selected.groups)) {
        for (const row of records(rows).slice(0, 512)) {
          for (const [operation, target] of [...ops(row), ...ops(row, "PostCommand", "post_command")]) {
            if (operation === "set_exp" && selected.resources[target]) expression(selected.resources[target]);
          }
        }
      }

      // Resolve only the supported data operations. Packages never supply executable code.
      let remainingSteps;
      function trace(record, group, visited = new Set(), menuChoice = false, state, selectedRow) {
        group = typeof group === "string" ? group.trim() : "";
        const address = addresses.get(record) + "/" + group;
        if (!record || typeof group !== "string" || !group || visited.has(address) || visited.size >= 12) return [];
        const groupRows = name => Object.hasOwn(record.groups, name) ? record.groups[name]
          : record.groups[Object.keys(record.groups).find(key => key.toLowerCase() === name.toLowerCase())];
        const selector = group.indexOf(":");
        let rows = groupRows(group);
        if (menuChoice && selector < 0) {
          const name = eventRef(group).replace(/#\d+$/, "");
          const toggle = /^(?:ws_toggle|web_cycle)_(action|voice|costume|expression)$/.exec(name);
          if (toggle) return [{ toggle: toggle[1] }];
          if (!rows && /^(?:ws_reset|web_reset|ui_reset)$/.test(name)) return [{ closeMenu: true, control: { type: "reset" } }];
          if (/^(?:ui_close|ws_close_menu|dismiss_menu)$/.test(name)) return [{ closeMenu: true }];
        }
        const seen = new Set(visited).add(address);
        const results = [];
        let groupName = group;
        let recoveredTimedChoice = false;
        if (!rows && selector > 0) {
          const name = group.slice(selector + 1).trim().toLowerCase();
          groupName = group.slice(0, selector).trim();
          rows = records(groupRows(groupName)).filter(row =>
            String(field(row, "Name") ?? "").toLowerCase() === name);
          // Some published packages renamed their idle schedules without updating
          // the explicitly named voice choices that still point to those rows.
          if (state && !groupRows(groupName) && /^tick\d+$/i.test(groupName)) {
            const candidates = Object.entries(record.groups).flatMap(([key, events]) => leaveGroup.test(key)
              ? records(events).filter(row => eventRef(field(row, "Name")) === name).map(row => ({ key, row })) : []);
            if (candidates.length === 1) {
              groupName = candidates[0].key;
              rows = [candidates[0].row];
              recoveredTimedChoice = true;
            }
          }
        }
        rows = records(rows).slice(0, 512);
        const owner = addresses.get(record);
        const eventName = row => eventRef(groupName + (field(row, "Name") ? ":" + field(row, "Name") : ""));
        if (selectedRow) {
          rows = [selectedRow];
        } else if (state) {
          const last = state.previous.get(owner);
          const groupEnabled = state.motionEnabled.get(owner + "/" + eventRef(groupName));
          rows = rows.filter(row => {
            const eventEnabled = state.motionEnabled.get(owner + "/" + eventName(row));
            if (groupEnabled === false || !(eventEnabled ?? groupEnabled ??
                enabled(field(row, "Enabled", "enabled") ?? field(row, "Enable")))) return false;
            if (recoveredTimedChoice) return true;
            const previous = eventRef(field(row, "PreMtn", "pre_mtn"));
            if (previous && last !== previous && !last?.startsWith(previous + ":")) return false;
            return variablesMatch(variableRules(row), state);
          });
        }
        if (state) {
          const now = Date.now();
          let timed = rows.map(row => ({row, time: motionTime(row, now)})).filter(item => item.time >= 0);
          if (!selectedRow) {
            const preference = languageCode(state.language ?? globalThis.navigator?.language);
            const localized = timed.filter(({row}) => preference && languageCode(field(row, "Language")) === preference);
            timed = localized.length ? localized : timed.filter(({row}) => !languageCode(field(row, "Language")));
          }
          rows = skipIgnorableAfterTimed(timed, item => item.row).map(item => item.row);
        }
        if (state && rows.length > 1) {
          const weights = rows.map(row => Math.max(1, Math.min(999, Number(field(row, "Weight")) || 1)));
          let choice = Math.random() * weights.reduce((sum, weight) => sum + weight, 0);
          rows = [rows[weights.findIndex(weight => (choice -= weight) < 0)]];
        }
        for (const row of rows) {
          if (--remainingSteps < 0) break;
          if (!row || typeof row !== "object") continue;
          const idlePlayback = /^idle(?:#\d+)?$/i.test(groupName);
          const layer = bounded(groupName.match(/#(\d+)$/)?.[1], 0, 31);
          const direct = action(record, row).map(step => step.motion ? { ...step,
            layer,
            viewerGroup: eventRef(groupName),
            priority: idlePlayback ? 1 : bounded(field(row, "Priority"), 2, 9),
            interruptible: idlePlayback || enabled(field(row, "Interruptable") ?? field(row, "Interruptible") ?? false),
          } : step);
          const buttons = records(field(row, "Choices")).slice(0, 32).flatMap(choice => {
            const label = menuText(field(choice, "Text"));
            const group = field(choice, "NextMtn", "next_mtn");
            return label && typeof group === "string" && group.trim() ? [{ label, group: group.trim() }] : [];
          });
          const text = plainText(field(row, "Text"));
          const firstStep = results.length;
          const expressionRef = field(row, "Expression");
          if (record === selected && declaredExpressionNames.has(expressionRef)) {
            results.push({ expression: expressionRef, expressionLayer: layer });
          }
          results.push(...direct);
          if (text && !buttons.length && (menuChoice || !direct.length) && !direct.some(step => step.sound)) {
            results.push({ caption: text, duration: Number(field(row, "TextDuration", "text_duration")),
              textDelay: bounded(field(row, "TextDelay", "text_delay"), 0, 120000) });
          }
          if (buttons.length) results.push({ menu: true,
            menuPage: { title: menuText(field(row, "Text")), owner: addresses.get(record), buttons } });
          const stepsFor = (commands, beforeMotion = false) => commands.flatMap(([op, target, argument, value, fade]) => {
            const modelKey = record.links?.[target] ?? target;
            if (op === "set_exp" && record === selected && record.resources[target]) {
              return [expression(record.resources[target])];
            } else if (op === "clear_exp" && record === selected) {
              const expressionLayer = Number(target || 0);
              if (!selected.modern) {
                return /^-\d+$/.test(target) && expressionLayer < 0 ? [] : [{ clearExpression: true }];
              }
              return (!target || /^\d+$/.test(target)) && expressionLayer <= 31
                ? [{ clearExpression: true, expressionLayer }] : [];
            } else if (op === "next_exp" && record === selected) {
              return [{ nextExpression: true }];
            } else if (op === "stop_mtn" && record === selected && (!target || /^\d+$/.test(target))) {
              return [{ stopMotion: bounded(target, 0, 31) }];
            } else if (op === "animations" && record === selected) {
              const layer = /^\d+$/.test(argument) && Number(argument) <= 31 ? Number(argument) : undefined;
              if (target === "unlock" && (!argument || layer !== undefined)) {
                return [{ motionProgress: { op: target, layer } }];
              }
              if (layer !== undefined && value && (target === "set" || target === "lock")) {
                const duration = bounded(fade, 0, 120000, target === "lock" ? 300 : 0);
                return [{ motionProgress: { op: target, layer, value, duration } }];
              }
              return [];
            } else if (op === "start_mtn") {
              const targetModel = argument ? activeModels.get(target) || graph.get(modelKey) || namedModels.get(target) : record;
              if (state && targetModel) {
                const group = argument || target;
                const targetLayer = group.split(":", 1)[0].match(/#(\d+)$/)?.[1];
                // An auxiliary layer started by a motion can run alongside its parent clip.
                const concurrent = beforeMotion && !argument && targetLayer !== undefined &&
                  Number(targetLayer) <= 31 && Number(targetLayer) !== layer && direct.some(step => step.motion);
                return [{ invoke: { owner: addresses.get(targetModel), group, forced: true, concurrent,
                  requireActor: targetModel !== record && !carrier && visible(targetModel) } }];
              }
              if (state && argument && !targetModel) return [{ sceneMotion: { modelId: target, group: argument } }];
              return trace(targetModel, argument || target, seen, menuChoice);
            } else if (op === "replace_tex" && record === selected && record.resources[argument] && /^\d+$/.test(target)) {
              return [{ texture: texturePath(record.resources[argument]), slot: Number(target) }];
            } else if (op === "parameters" && record === selected && ["lock", "unlock", "set"].includes(target)) {
              return (argument?.split(",").filter(Boolean) ?? [undefined])
                .map(id => ({ parameter: { op: target, id, value, fade } }));
            } else if (op === "parts" && record === selected && ["lock", "unlock", "set"].includes(target)) {
              return (argument?.split(",").filter(Boolean) ?? [undefined])
                .map(id => ({ part: { op: target, id, value, fade } }));
            } else if (["artmesh_opacities", "artmeshes", "artmesh_colors"].includes(op) && record === selected &&
                ["lock", "unlock", "set"].includes(target)) {
              return (argument?.split(",").filter(Boolean) ?? [undefined])
                .map(id => ({ mesh: { kind: op === "artmesh_colors" ? "color" : "opacity", op: target, id, value } }));
            } else if (op === "param_hit" && ["enable", "disable", "lock", "unlock", "begin", "end"].includes(target)) {
              return [{ dragCommand: { op: target, name: argument, parameter: value } }];
            } else if (op === "param_loop" && record === selected && ["enable", "disable"].includes(target)) {
              return [{ parameterLoopCommand: { name: argument, enabled: target === "enable" } }];
            } else if (op === "hit_areas" && ["enable", "disable"].includes(target)) {
              return [{ hitCommand: { enabled: target === "enable", name: argument } }];
            } else if (op === "motions" && ["enable", "disable"].includes(target) && argument) {
              const group = eventRef(argument);
              const idle = record === selected && /^idle(?:#(\d+))?$/.exec(group);
              return [{ motionEnabled: { key: owner + "/" + group, group,
                idleLayer: idle ? bounded(idle[1], 0, 31) : undefined, enabled: target === "enable" } }];
            } else if (op === "mouse_tracking" && ["enable", "disable"].includes(target)) {
              return [{ mouseTracking: target === "enable" }];
            } else if (record === selected && ["physics", "auto_breath", "extra_motion", "eye_blink", "lip_sync"].includes(op) &&
                (["enable", "disable"].includes(target) || (["eye_blink", "lip_sync"].includes(op) && target === "enforce"))) {
              return [{ modelController: { name: op, enabled: target !== "disable", enforce: target === "enforce" } }];
            } else if (op === "hide_text") {
              return [{ hideText: true }];
            } else if (op === "stop_all_sounds" || (op === "stop_sound" && (!target || /^[0-2]$/.test(target)))) {
              return [{ stopSound: true, channel: op === "stop_sound" ? Number(target || 0) : undefined }];
            } else if (["mute_sound", "unmute_sound"].includes(op) && (!target || /^[0-2]$/.test(target))) {
              return [{ muteSound: op === "mute_sound", channel: Number(target || 0) }];
            } else if (op === "add_submodel" && menuModels.has(modelKey)) {
              return [{ menu: true, menuModel: modelKey }];
            } else if (op === "add_submodel" && modelKey !== key && visible(graph.get(modelKey)) &&
                !carrier) {
              return [{ submodel: { key: modelKey, position: bounded(argument, -3, 3, 0) } }];
            } else if (op === "remove_submodel" && !carrier) {
              return [{ submodel: { key: modelKey, remove: true } }];
            } else if (["add_submodel", "change_cos", "change_model"].includes(op) && modelKey !== key && visible(graph.get(modelKey))) {
              return [{ outfit: modelKey }];
            }
            return [];
          });
          const before = stepsFor(ops(row), true);
          const after = stepsFor(ops(row, "PostCommand", "post_command"));
          const next = field(row, "NextMtn", "next_mtn");
          const follows = typeof next === "string" && next.trim() && !/^idle$/i.test(next.trim());
          if (state) {
            const rowActions = results.splice(firstStep);
            const rules = variableRules(row).filter(isVariableOperation);
            const duration = bounded(field(row, "MotionDuration", "motion_duration"), 0, 120000);
            const playback = rowActions.find(step => step.motion || step.sound);
            const timedPlayback = duration > 0 && playback?.motion && (idlePlayback || playback.motionLoop);
            const runsFollowUp = !playback?.motionLoop || duration > 0;
            const hasFollowUp = runsFollowUp && (after.length || follows);
            const transition = runsFollowUp && follows ? [{ invoke: { owner, group: next } }] : [];
            if (!rules.length && !before.length && !rowActions.length && !hasFollowUp) continue;
            if (timedPlayback) playback.motionDuration = duration;
            if (hasFollowUp && playback && (timedPlayback || !duration)) playback.waitForCompletion = true;
            if (hasFollowUp && duration > 0 && playback?.motion && !timedPlayback) playback.followUpDelay = duration;
            results.push({ event: { owner, name: eventName(row), rules },
              ...(playback?.motion ? { motionGate: playback } : {}) }, ...before, ...rowActions,
              ...(hasFollowUp && duration > 0 && !playback?.motion ? [{ delay: duration }] : []),
              ...(runsFollowUp ? after : []), ...transition);
          } else {
            results.push(...before, ...after);
            if (!direct.length && follows) results.push(...trace(record, next, seen, menuChoice));
          }
          if (results.length > 1024) break;
        }
        return results;
      }

      const workbenchSources = new Map();
      const choiceRequirements = new Map();
      for (const group of Object.keys(selected.groups).sort()) {
        for (const row of records(selected.groups[group]).slice(0, 512)) {
          const file = selected.resources[field(row, "File")];
          if (file && !/^(?:idle|start)$/i.test(group) && !workbenchSources.has(file)) {
            workbenchSources.set(file, { group, row });
          }
          const links = records(field(row, "Choices")).slice(0, 32);
          if (!links.length) continue;
          const requirements = stateRequirements(row);
          for (const choice of links) {
            const target = eventRef(field(choice, "NextMtn", "next_mtn"));
            if (!target) continue;
            const shared = choiceRequirements.get(target);
            if (!shared) choiceRequirements.set(target, new Map(requirements));
            else for (const [name, value] of shared) {
              if (requirements.get(name) !== value) shared.delete(name);
            }
          }
        }
      }
      const sourceFor = file => file?.startsWith("plain/") && workbenchSources.get(file.slice(6));
      // An idle entry can introduce the same clip that its continuation loops.
      const idleGroup = Object.keys(selected.groups).find(group => eventRef(group) === "idle");
      for (const row of records(selected.groups[idleGroup]).slice(0, 512)) {
        const file = selected.resources[field(row, "File")];
        const entry = workbenchSources.get(file);
        if (entry && field(entry.row, "Name") === field(row, "Name") &&
            eventRef(field(row, "NextMtn", "next_mtn")) === eventRef(entry.group)) {
          workbenchSources.set(file, { group: idleGroup, row });
        }
      }

      function resolve(record, group, menuChoice = false, state) {
        remainingSteps = 4096;
        return trace(record, group, new Set(), menuChoice, state);
      }

      function panelStart(file) {
        const source = sourceFor(file);
        if (!source) return;
        const { group, row } = source;
        const own = stateRequirements(row);
        if (/^idle(?:#\d+)?$/i.test(group)) return own.size ? { values: own } : undefined;
        const named = eventRef(group + ":" + field(row, "Name"));
        const desired = new Map([...(choiceRequirements.get(eventRef(group)) ?? []),
          ...(choiceRequirements.get(named) ?? []), ...own]);
        if (!desired.size) return;
        const lane = group.match(/#(\d+)$/)?.[1];
        const standby = lane ? Object.keys(selected.groups).find(name => eventRef(name) === "idle#" + lane) : idleGroup;
        const candidates = records(selected.groups[standby]).slice(0, 512).flatMap(candidate => {
          if (!selected.resources[field(candidate, "File")]) return [];
          const values = stateRequirements(candidate);
          const selectors = [...values].filter(([name]) => !name.startsWith("@"));
          return selectors.length && selectors.every(([name, value]) => desired.get(name) === value)
            && [...values].every(([name, value]) => !desired.has(name) || desired.get(name) === value)
            ? [{ candidate, values }] : [];
        });
        if (candidates.length !== 1) return;
        const { candidate, values } = candidates[0];
        for (const [name, value] of desired) if (name.startsWith("@")) values.set(name, value);
        const pose = action(selected, candidate).find(step => step.motion);
        if (pose) return { pose: { ...pose, layer: Number(lane ?? 0) }, values };
      }

      const standard = (area, owner) => {
        const name = String(field(area, "Name") || "");
        const id = field(area, "Id");
        const lookup = normalizeRoute(name);
        const group = field(area, "Motion") || motionGroup(owner.groups, "tap" + lookup) ||
          motionGroup(owner.groups, lookup);
        return { id, name, group, order: Number(field(area, "Order")) || 0,
          releaseEnabled: enabled(field(area, "Enabled")),
          upMotion: field(area, "UpMtn", "up_mtn") ?? field(area, "ReleaseMotion", "release_motion"),
          ignoreVisibility: enabled(field(area, "IgnoreVisibility", "ignore_visibility") ?? false) };
      };
      const declaredAreas = owner => records(owner.areas).slice(0, 128)
        .map(area => standard(area, owner)).filter(area => typeof area.id === "string");
      let overlayBytes;
      async function meshAreas(owner, areas) {
        const bytes = owner === overlay
          ? await (overlayBytes ??= fetch(path(owner.model.model)).then(response => response.ok ? response.arrayBuffer() : null))
          : await fetch(path(owner.model.model)).then(response => response.ok ? response.arrayBuffer() : null);
        return bytes ? overlayRegions(bytes, areas, selected.modern) : [];
      }
      const authoredAreas = declaredAreas(originalSource);
      const originalAreas = overlay && !overlay.modern ? await meshAreas(overlay, authoredAreas) : authoredAreas;
      const originalMenus = originalAreas.flatMap(area => {
        const action = resolve(originalSource, area.group).find(action => action.menu);
        if (!action && ![area.id, area.name, area.group].some(value => menuAreas.has(normalizeRoute(value)))) return [];
        return [{...area, action}];
      }).sort((a, b) => b.order - a.order);
      const atlasPages = new Map();
      for (const {action} of originalMenus) {
        const menuKey = action?.menuModel;
        const record = graph.get(menuKey);
        if (!record || record.modern || atlasPages.has(menuKey) || !record.model.model) continue;
        const buttons = (await meshAreas(record, declaredAreas(record)))
          .filter(button => button.group && button.uv)
          .map(button => ({ ...button, label: menuText(button.name || button.id) }));
        if (!buttons.length) continue;
        const states = Object.fromEntries(Object.entries(record.groups).flatMap(([group, rows]) => {
          const state = /^state_([01]{3})(?:#\d+)?$/.exec(group);
          const ref = state && ops(records(rows)[0]).find(([op, slot]) => op === "replace_tex" && slot === "0")?.[2];
          return ref && record.resources[ref] ? [[state[1], path(record.resources[ref])]] : [];
        }));
        const texture = records(record.model.textures)[0];
        if (!texture && !states["000"]) continue;
        atlasPages.set(menuKey, { owner: menuKey, normalized: selected.modern,
          texture: states["000"] || path(texture), states, buttons });
        activeModels.set(record.id, record);
      }
      const sourceAreas = controlled ? records(touchConfig?.areas) :
        declaredAreas(source);
      let areas = sourceAreas;
      const drawableAreas = sourceAreas.filter(area => !area.box);
      if (overlayGeometry && !overlay.modern && drawableAreas.length) {
        const decoded = await meshAreas(overlay, drawableAreas);
        const boxes = new Map(decoded.map(area => [area.id, area.box]));
        areas = sourceAreas.flatMap(area => area.box ? [area] : boxes.has(area.id) ? [{ ...area, box: boxes.get(area.id) }] : []);
      }
      const routes = areas.map((area, index) => {
        const actions = area.menu ? [] : area.type
          ? [{ control: { type: area.type, item: area.item } }] : resolve(source, area.group);
        const menu = controlled ? area.menu === true :
          [area.id, area.name, area.group].some(value => menuAreas.has(normalizeRoute(value))) || actions.some(action => action.menu);
        const route = menu ? "menu" : "area-" + index;
        if (!menu && area.group) groupRoutes.set(route, [source, area.group]);
        if (!menu) choices.set(route, [...new Map(actions.filter(item => !item.menu).map(item => [JSON.stringify(item), item])).values()]);
        return { ...area, order: area.order ?? 0, route, menu };
      }).sort((a, b) => b.order - a.order);
      const tap = controlled ? touch.get(key)?.tap : motionGroup(selected.groups, "tap") ||
        (!routes.length && motionGroup(selected.groups, "tapbody"));
      const tapActions = tap ? resolve(selected, tap) : [];
      const tapMenu = tapActions.find(action => action.menuPage)?.menuPage;
      if (tap) choices.set("", tapActions.filter(action => !action.menu));
      if (tap) groupRoutes.set("", [selected, tap]);
      const motionGroups = Object.keys(selected.groups);
      const tickEvents = motionGroups.flatMap(group => {
        const match = /^tick(?:_?(\d{1,2}))?$/i.exec(group);
        const minutes = match && Number(match[1] ?? 1);
        return minutes >= 1 && minutes <= 60 ? [{ group, minutes }] : [];
      });
      const leaveSchedule = selected.modern ? /^leave(\d+)_(\d+)_(\d+)$/i : /^leave_(\d+)_(\d+)_(\d+)$/i;
      const idleEvents = [];
      for (const group of motionGroups) {
        const match = leaveSchedule.exec(group);
        if (!match) continue;
        const [seconds, lower, upper] = match.slice(1).map(Number);
        if (!seconds || !lower || upper < lower) continue;
        const milliseconds = value => Math.min(86400, value) * 1000;
        idleEvents.push({ group, after: milliseconds(seconds), min: milliseconds(lower), max: milliseconds(upper), intervalGate: true });
        break;
      }
      const layerIdles = motionGroups.flatMap(group => {
        const match = /^idle(?:#([1-9]\d*))?$/i.exec(group);
        const layer = match && Number(match[1] ?? 0);
        return match && layer <= 31 ? [{ layer, group }] : [];
      });
      const refs = {};
      for (const [name, value] of Object.entries(selected.model)) {
        refs[name] = Array.isArray(value) ? value.map(name === keyFor("Textures", "textures") ? texturePath : path) : path(value);
      }
      refs[keyFor("Motions", "motions")] = motions;
      refs[keyFor("Expressions", "expressions")] = expressions;
      const selectedAreas = declaredAreas(selected);
      const matchDragArea = (areas, name) => areas.find(area =>
        area.name.trim().toLowerCase() === name || area.id.trim().toLowerCase() === name);
      const dragItems = [selected, overlay].filter(Boolean).flatMap(record =>
        records(record.dragParams).slice(0, MAX_DRAG_CONTROLLERS)
          .map(row => ({ row, controllerEnabled: record.dragEnabled }))).slice(0, MAX_DRAG_CONTROLLERS)
        .flatMap(({ row, controllerEnabled }) => {
        const hitArea = field(row, "HitArea", "hit_area") || field(row, "Name");
        const id = field(row, "Id");
        const type = Number(field(row, "Type") ?? 0);
        if (typeof hitArea !== "string" || !hitArea.trim() || typeof id !== "string" || !id.trim() ||
            ![0, 1, 2].includes(type)) return [];
        const name = hitArea.trim().toLowerCase();
        const area = matchDragArea(selectedAreas, name) ??
          matchDragArea(originalAreas.filter(area => area.box), name) ??
          { id: hitArea.trim(), name: hitArea.trim() };
        const release = Number(field(row, "Release") ?? -1);
        const nativeFactor = Number(field(row, "Factor") ?? .01);
        const calibratedFactor = field(row, "LuvPetFactor", "luv_pet_factor");
        const factor = type === 0 && Number.isFinite(calibratedFactor) && calibratedFactor !== 0
          ? calibratedFactor : nativeFactor;
        return [{
          area, id: id.trim(), type, axis: Number(field(row, "Axis")) === 1 ? "y" : "x",
          name: field(row, "Name"), enabled: enabled(controllerEnabled) && enabled(field(row, "Enabled")),
          weight: Number(field(row, "Weight") ?? 1), factor,
          min: Number(field(row, "MinValue", "min_value") ?? field(row, "Min")),
          max: Number(field(row, "MaxValue", "max_value") ?? field(row, "Max")),
          lowPriority: enabled(field(row, "LowPriority", "low_priority") ?? false),
          begin: field(row, "BeginMtn", "begin_mtn"), end: field(row, "EndMtn", "end_mtn"),
          minMotion: field(row, "MinMtn", "min_mtn"), maxMotion: field(row, "MaxMtn", "max_mtn"),
          lock: enabled(field(row, "LockParam", "lock_param") ?? false),
          release: release === -1 ? 100 : release,
          releaseType: Number(field(row, "ReleaseType", "release_type") ?? 0),
        }];
      });
      const dragAreas = dragItems.map(item => item.area).filter(area => !area.box);
      const releaseAreas = selectedAreas.some(area => typeof area.upMotion === "string" && area.upMotion.trim())
        ? selectedAreas.filter(area => area.releaseEnabled).sort((a, b) => b.order - a.order) : [];
      const modelAreas = new Map([...(!overlayGeometry ? drawableAreas : []),
        ...(!overlay ? originalMenus.filter(area => !area.box) : []), ...dragAreas, ...releaseAreas].map(area => [area.name, area]));
      const touchAreas = [...new Map([...routes, ...dragItems.map(item => item.area)].map(area => [area.name, area])).values()];
      if (modelAreas.size) refs[keyFor("HitAreas", "hit_areas")] = [...modelAreas.values()].map(({ id, name }) =>
        ({ [keyFor("Id", "id")]: id, [keyFor("Name", "name")]: name }));
      const metadata = selected.modern ? { Version: 3, FileReferences: refs, HitAreas: refs.HitAreas } : refs;
      metadata.url = new URL(url, location.href).href;
      const containsArea = (model, area, point, names) => {
        const { name, box, ignoreVisibility } = area;
        if (box) return point.x >= box[0] && point.x <= box[2] && point.y >= box[1] && point.y <= box[3];
        if (!names.includes(name)) return false;
        const index = model.internalModel.hitAreas[name]?.index;
        return ignoreVisibility || !Number.isInteger(index) || window.viewerRuntime.drawableVisible(model, index);
      };
      const naturalSetting = (name, legacy) => {
        const config = field(selected.controllers, name, legacy) ??
          field(field(selected.nativeOptions, "Controllers"), name, legacy);
        if (config && typeof config === "object") return enabled(field(config, "Enabled") ?? false);
        return enabled(config ?? field(selected.nativeOptions, name, legacy));
      };
      const blink = field(selected.controllers, "EyeBlink", "eye_blink") ??
        field(field(selected.nativeOptions, "Controllers"), "EyeBlink", "eye_blink");
      const parameterGroups = records(field(selected.nativeOptions, "Groups"));
      const groupIds = name => {
        const group = parameterGroups.find(item => field(item, "Target") === "Parameter" && field(item, "Name") === name);
        return records(field(group, "Ids")).slice(0, 64).filter(id => typeof id === "string" && id.trim());
      };
      const blinkRows = records(field(blink, "Items")).slice(0, 64);
      const groupEyes = groupIds("EyeBlink");
      const defaultEyes = selected.modern ? ["ParamEyeLOpen", "ParamEyeROpen"] : ["PARAM_EYE_L_OPEN", "PARAM_EYE_R_OPEN"];
      const eyeIds = blinkRows.length ? blinkRows.filter(item => enabled(field(item, "Enabled"))).map(item => field(item, "Id"))
        .filter(id => typeof id === "string" && id.trim()) : groupEyes.length ? groupEyes : defaultEyes;
      const eyeBlink = { config: blink, items: blinkRows, ids: [...new Set(eyeIds)] };
      if (selected.modern && eyeBlink.ids.length) {
        metadata.Groups = [{ Target: "Parameter", Name: "EyeBlink", Ids: eyeBlink.ids }];
      }
      const lipSync = field(selected.controllers, "LipSync", "lip_sync");
      const configuredMouthRows = records(field(lipSync, "Items")).slice(0, 64);
      const mouthId = item => field(item, "Parameter") ?? field(item, "Id");
      const groupMouth = [...new Set(groupIds("LipSync"))];
      const mouthRows = groupMouth.length ? groupMouth.flatMap(id => {
        const matching = configuredMouthRows.filter(item => mouthId(item) === id);
        return matching.length ? matching : [{ Id: id, Min: 0, Max: 1 }];
      }) : configuredMouthRows;
      const mouthIds = mouthRows.filter(item => enabled(field(item, "Enabled")))
        .map(mouthId).filter(id => typeof id === "string" && id.trim());
      const defaultMouth = selected.modern ? ["ParamMouthOpenY"] : ["PARAM_MOUTH_OPEN_Y"];
      metadata.pageMouthIds = [...new Set(mouthRows.length ? mouthIds : defaultMouth)];
      const motionMouthIds = groupMouth.length ? groupMouth : metadata.pageMouthIds;
      if (selected.modern && motionMouthIds.length) {
        (metadata.Groups ??= []).push({ Target: "Parameter", Name: "LipSync", Ids: motionMouthIds });
      }
      const lipSyncGain = Number(field(lipSync, "Gain"));
      const nativeController = (name, alias) => field(selected.controllers, name, alias) ??
        field(field(selected.nativeOptions, "Controllers"), name, alias);
      const parameterOperands = new Set();
      const recordOperand = value => {
        if (typeof value === "string" && value.length > 1 && value.startsWith("@")) {
          parameterOperands.add(value.slice(1));
        }
      };
      for (const record of carrier && root !== selected ? [selected, root] : [selected]) {
        for (const group of Object.values(record.groups)) {
          for (const row of records(group).slice(0, 512)) {
            for (const { name, value } of variableRules(row)) {
              recordOperand(name);
              recordOperand(value);
            }
            for (const command of [...ops(row), ...ops(row, "PostCommand", "post_command")]) {
              for (const token of command) recordOperand(token);
            }
          }
        }
      }
      const result = {
        key,
        parameterOperands,
        carrierId: carrier && selected.id.startsWith(costumePrefix) ? root.id : undefined,
        valueControllers: {
          parameter: nativeController("ParamValue", "param_value"),
          part: nativeController("PartOpacity", "part_opacity"),
        },
        meshControllers: {
          opacity: nativeController("ArtmeshOpacity", "artmesh_opacity"),
          color: nativeController("ArtmeshColor", "artmesh_color"),
        },
        parameterLoop: nativeController("ParamLoop", "param_loop"),
        mouseTracking: field(selected.controllers, "MouseTracking", "mouse_tracking") ??
          field(field(selected.nativeOptions, "Controllers"), "MouseTracking", "mouse_tracking") ??
          field(selected.controllers, "LookAt", "look_at"),
        eyeBlink,
        textureAnisotropy,
        clippingMask,
        naturalMovement: {
          breathing: naturalSetting("AutoBreath", "auto_breath"),
          extraMotion: naturalSetting("ExtraMotion", "extra_motion"),
        },
        modelId: selected.id,
        hitName(region) {
          if (region?.startsWith("native-menu-")) return originalMenus[Number(region.slice(12))]?.name;
          return routes.find(area => area.route === region)?.name;
        },
        metadata,
        lipSyncEnabled: enabled(field(lipSync, "Enabled")),
        lipSyncGain: Number.isFinite(lipSyncGain) ? bounded(lipSyncGain, 0, 100) : undefined,
        lipSyncProfile: { config: lipSync, items: mouthRows, ids: metadata.pageMouthIds },
        modern: selected.modern,
        options: selected.options,
        controllers: selected.controllers,
        area: name => [...selectedAreas, ...originalAreas].find(area =>
          [area.name, area.id].some(value => eventRef(value) === eventRef(name))),
        hasMenu: routes.some(area => area.menu),
        idleEvents,
        tickEvents,
        tickMotion(groups, state) {
          const eligible = groups.map(group => resolve(selected, group, true, state)).filter(steps => steps.length);
          return eligible[Math.floor(Math.random() * eligible.length)] ?? [];
        },
        layerIdles,
        panelStart,
        panelAction(file, state) {
          const source = sourceFor(file);
          if (!source) return;
          const { group, row } = source;
          const timed = state ? motionTime(row) : 0;
          if (timed < 0) return null;
          const next = field(row, "NextMtn", "next_mtn");
          if (!timed && !/#\d+$/.test(group) && !next && !ops(row).some(([op]) => op) &&
              !ops(row, "PostCommand", "post_command").some(([op]) => op)) return;
          remainingSteps = 4096;
          return trace(selected, group, new Set(), false, state, row);
        },
        shake: state => resolve(selected, motionGroup(selected.groups, "shake"), true, state),
        hasShake: Boolean(motionGroup(selected.groups, "shake")),
        dragDefinitions: (name, id) => dragItems.filter(item =>
          (!name || [item.name, item.id].some(key => eventRef(key) === eventRef(name))) &&
          (!id || eventRef(item.id) === eventRef(id))),
        hit(model, x, y, useNativeMenu = false, hitEnabled = () => true) {
          const point = window.roleTouch.modelPoint(model, x, y, selected.modern);
          const names = modelAreas.size ? model.hitTest(x, y) : [];
          const contains = area => hitEnabled(area) && containsArea(model, area, point, names);
          if (useNativeMenu) {
            const index = originalMenus.findIndex(area => contains(area) && (area.action?.menuPage || atlasPages.has(area.action?.menuModel)));
            if (index >= 0) return "native-menu-" + index;
          }
          return routes.find(contains)?.route;
        },
        touchBoxes(model, hitEnabled = () => true) {
          const internal = model.internalModel;
          return touchAreas.filter(hitEnabled).flatMap(({ name, box }) => {
            if (box) return [{ box, normalized: selected.modern }];
            const drawable = internal.hitAreas[name]?.index;
            if (!Number.isInteger(drawable)) return [];
            const { x, y, width, height } = internal.getDrawableBounds(drawable);
            return [{ box: [x, y, x + width, y + height] }];
          });
        },
        choose(region, state) {
          const groupRoute = state && groupRoutes.get(region ?? "");
          if (groupRoute) {
            const steps = resolve(...groupRoute, true, state);
            if (steps.length) return { steps };
            return;
          }
          const candidates = choices.get(region ?? "") || [];
          return candidates[Math.floor(Math.random() * candidates.length)];
        },
        nativeMenu(region) {
          if (region?.startsWith("native-menu-")) {
            const action = originalMenus[Number(region.slice(12))]?.action;
            return action?.menuPage || atlasPages.get(action?.menuModel);
          }
          if (!region && !controlled) return tapMenu;
        },
        nativeMenuArea(region) {
          if (region?.startsWith("native-menu-")) return originalMenus[Number(region.slice(12))];
        },
        nativeMenuSteps(region, state) {
          if (!region) return resolve(selected, tap, true, state);
          const area = originalMenus[Number(region.slice(12))];
          return resolve(originalSource, area?.group, true, state);
        },
        menuChoice(owner, group, state) {
          return resolve(graph.get(owner), group, true, state);
        },
        workbenchSteps(item, state) {
          if (item.viewerExpression) return declaredExpressionNames.has(item.viewerExpression)
            ? [{ expression: item.viewerExpression }] : [];
          const { group, index } = item.viewerEvent;
          const row = Object.hasOwn(selected.groups, group) && records(selected.groups[group])[index];
          if (!row || index < 0 || index >= 512) return [];
          remainingSteps = 128;
          return trace(selected, group, new Set(), false, state, row);
        },
        releaseAt(model, x, y, canHit) {
          if (!releaseAreas.length) return;
          const point = window.roleTouch.modelPoint(model, x, y, selected.modern);
          const names = model.hitTest(x, y);
          const area = releaseAreas.find(area => canHit(area) && containsArea(model, area, point, names));
          if (area?.upMotion) return area;
        },
        dragAt(model, x, y, tolerance = 0, canDrag = item => item.enabled) {
          if (!dragItems.length) return [];
          const offsets = tolerance > 0 ? [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] : [[0, 0]];
          for (const [dx, dy] of offsets) {
            const screenX = x + dx * tolerance, screenY = y + dy * tolerance;
            const hits = model.hitTest(screenX, screenY);
            const point = window.roleTouch.modelPoint(model, screenX, screenY, selected.modern);
            const found = dragItems.filter(item => canDrag(item) && containsArea(model, item.area, point, hits));
            if (found.length) return found;
          }
          return [];
        },
        dragMotion: (group, state) => resolve(selected, group, true, state),
        syncCostumeState(state) {
          if (!Number.isSafeInteger(carrierCostume) || carrierCostume < 1) return;
          state.variables.set("selected_costume", carrierCostume);
          state.variables.set("costume_loading", 0);
        },
        startMotion: state => carrier ? [] : resolve(selected, motionGroup(selected.groups, "start"), true, state),
        hasTapMenu: Boolean(tapMenu),
        hasTap: tapActions.length > 0,
      };
      prepared.set(key, result);
      return result;
    }
    return { select(key) {
        if (carrier && key === descriptor.root) return initial;
        return visible(graph.get(key)) ? key : initial;
      },
      resolveKey: key => graph.has(key) ? key : [...graph].find(([, record]) => record.id === key)?.[0],
      prepare, variables,
      variablesForChild(key) {
        if (shareChildVariables) return variables;
        if (!childVariables.has(key)) childVariables.set(key, createVariables(variableStorage, key));
        return childVariables.get(key);
      } };
  }

  function applyVariableRules(state, rules, setParameter) {
    const save = variableSaves.get(state.variables);
    const changes = save && Object.create(null);
    for (const rule of rules) {
      const isParameter = rule.name.startsWith("@");
      if (rule.op === "init" && (isParameter || state.variables.has(rule.name))) continue;
      const previous = numericValue(isParameter ? rule.name : "$" + rule.name, state);
      const operand = numericValue(rule.value, state);
      const value = rule.op === "init" ? operand : operations[rule.op](previous, operand);
      if (!Number.isFinite(value)) continue;
      if (isParameter) setParameter({ op: "set", id: rule.name.slice(1), value });
      else if (state.variables.get(rule.name) !== value) {
        state.variables.set(rule.name, value);
        if (changes) changes[rule.name] = value;
      }
    }
    if (changes && Object.keys(changes).length) save(changes);
  }

  function applyEvent(state, { owner, name, rules }, setParameter) {
    state.previous.set(owner, name);
    applyVariableRules(state, rules, setParameter);
  }

  window.viewerInteraction = { load, numericValue, resolveOverride, applyEvent, languageCode,
    createVariables, variableRules, isVariableOperation, variablesMatch, applyVariableRules,
    motionTime, skipIgnorableAfterTimed, validBirthday, setBirthdaySource: read => { birthdaySource = read; } };
})();
