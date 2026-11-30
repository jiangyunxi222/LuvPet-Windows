"use strict";

(() => {
  let runtime;

  function loadRuntime(url) {
    if (window.PIXI?.spine?.Spine) return Promise.resolve(PIXI.spine);
    runtime ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.onload = () => PIXI.spine?.Spine ? resolve(PIXI.spine) : reject(new Error("Spine 渲染组件无效"));
      script.onerror = () => { script.remove(); reject(new Error("当前构建缺少 Spine 渲染组件")); };
      document.head.append(script);
    }).catch(error => { runtime = undefined; throw error; });
    return runtime;
  }

  async function read(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Spine 资源读取失败");
    return response;
  }

  function resolver(url) {
    const directory = new URL(".", new URL(url, location.href));
    return file => {
      const target = new URL(file, directory);
      if (target.origin !== directory.origin || !target.pathname.startsWith(directory.pathname)) {
        throw new Error("Spine 资源路径无效");
      }
      return target.href;
    };
  }

  function pageName(name) {
    return name.replaceAll("\\", "/").split("/").at(-1).replace(/\.(?:png|jpe?g|webp)$/i, "");
  }

  async function spineAtlas(sdk, records, path, textures) {
    const combined = new sdk.TextureAtlas();
    for (const record of records) {
      const source = await read(path(record.atlas)).then(response => response.text());
      if (!source.trim()) throw new Error("Spine 图集为空");
      const pages = new Map(await Promise.all(record.tex_names.map(async (name, index) => {
        const url = path(record.textures[index]);
        if (!textures.has(url)) {
          const image = new Image();
          image.src = url;
          textures.set(url, image.decode().then(() => new PIXI.BaseTexture(image)));
        }
        return [pageName(name), await textures.get(url)];
      })));
      const atlas = await new Promise((resolve, reject) => {
        new sdk.TextureAtlas(source, (name, done) => {
          const texture = pages.get(pageName(name));
          if (texture) done(texture);
          else reject(new Error(`Spine 图集缺少贴图页 ${name}`));
        }, resolve);
      });
      combined.pages.push(...atlas.pages);
      combined.regions.push(...atlas.regions);
    }
    return combined;
  }

  function binaryVersion(sdk, data) {
    const header = new Uint8Array(data.slice(0, 128));
    for (const oldFormat of [true, false]) {
      const input = new sdk.BinaryInput(header);
      try {
        if (oldFormat) input.readString();
        else { input.readInt32(); input.readInt32(); }
        const version = input.readString();
        if (/^\d+\.\d+\.\d+(?:[-.]\w+)*$/.test(version)) return version;
      } catch {
        // Newer Spine binaries store an eight-byte hash instead of a string.
      }
    }
    return "";
  }

  async function skeletonDefinition(sdk, atlas, response) {
    const binary = new URL(response.url).pathname.endsWith(".skel");
    const data = binary ? await response.arrayBuffer() : await response.json();
    const version = binary ? binaryVersion(sdk, data) : data?.skeleton?.spine;
    if (!version) throw new Error("无法识别 Spine 骨骼版本");
    const legacyRuntime = Boolean(sdk.SkeletonJson);
    const supported = legacyRuntime ? /^3\.8\./ : binary ? /^(?:3\.8|4\.[01])\./ : /^(?:3\.[78]|4\.[01])\./;
    if (!supported.test(version)) throw new Error(`当前 Spine 渲染组件不支持该骨骼版本（${version}）`);

    if (legacyRuntime) {
      const Parser = binary ? sdk.SkeletonBinary : sdk.SkeletonJson;
      const parser = new Parser(new sdk.AtlasAttachmentLoader(atlas));
      return parser.readSkeletonData(binary ? new Uint8Array(data) : data);
    }
    const loader = PIXI.Assets.loader;
    const source = {src: response.url, data: {spineAtlas: atlas}};
    for (const parser of loader.parsers) {
      if (parser.parse && await parser.testParse?.(data, source, loader)) {
        const parsed = await parser.parse(data, source, loader);
        if (parsed?.spineData) return parsed.spineData;
      }
    }
    throw new Error("Spine 骨骼无法解析");
  }

  const rows = value => Array.isArray(value) ? value : [];
  const enabled = value => value == null || ![false, 0, "0", "false"].includes(value);
  const nameKey = name => typeof name === "string" ? name.trim().toLowerCase() : "";
  const number = (value, min, max, fallback = min) => value == null || !Number.isFinite(Number(value))
    ? fallback : Math.max(min, Math.min(max, Number(value)));

  function writeSlotColor(slot, value) {
    const rgb = Math.trunc(value);
    slot.color.r = ((rgb >>> 16) & 255) / 255;
    slot.color.g = ((rgb >>> 8) & 255) / 255;
    slot.color.b = (rgb & 255) / 255;
  }

  function slotColors(slots, configuration) {
    const defaults = new Map(), changes = new Map();
    const controls = [];
    if (enabled(configuration?.enabled)) {
      for (const item of rows(configuration?.items)) {
        if (!item || typeof item.name !== "string" || !enabled(item.enabled)) continue;
        const targets = slots(rows(item.ids));
        if (!targets.length) continue;
        const choices = rows(item.key_values).filter(choice => Number.isFinite(choice?.value)).map(choice => ({
          value: choice.value, label: typeof choice.key === "string" ? choice.key.trim() : "",
        }));
        let chosen = Math.max(0, choices.findIndex(choice => choice.value === item.value));
        let value = choices[chosen]?.value ?? item.value;
        if (!Number.isFinite(value)) continue;
        function assign(next) {
          value = next;
          for (const slot of targets) {
            defaults.set(slot, value);
            if (!changes.has(slot)) writeSlotColor(slot, value);
          }
        }
        assign(value);
        if (enabled(item.hidden ?? false)) continue;
        controls.push({ label: (typeof item.text === "string" && item.text.trim()) || item.name,
          choices, get value() { return value; }, get chosen() { return chosen; },
          select(next) {
            if (!Number.isInteger(next) || !choices[next]) return;
            chosen = next;
            assign(choices[chosen].value);
          },
          setColor(next) {
            if (!choices.length && Number.isInteger(next) && next >= 0 && next <= 0xffffff) assign(next);
          },
        });
      }
    }

    function apply() {
      for (const [slot, value] of defaults) if (!changes.has(slot)) writeSlotColor(slot, value);
      for (const [slot, change] of changes) {
        writeSlotColor(slot, change.value);
        if (change.once) changes.delete(slot);
      }
    }
    function command(operation, names, value) {
      if (operation === "unlock") {
        if (names == null) changes.clear();
        else for (const slot of slots(names.split(","))) changes.delete(slot);
      } else if (names && (operation === "lock" || operation === "set") && Number.isFinite(value)) {
        for (const slot of slots(names.split(","))) changes.set(slot, {value, once: operation === "set"});
      }
    }
    return {apply, command, controls};
  }

  function slotAppearance(model, record) {
    const defaults = new Map(), changes = new Map();
    const opacityControls = [];
    const defaultFade = 300;
    let elapsed = 0;
    const slots = names => names.map(name => typeof name === "string" && model.skeleton.findSlot(name.trim())).filter(Boolean);
    const configuration = record.controllers?.slot_opacity ?? record.nativeOptions?.controllers?.slot_opacity;
    const colors = slotColors(slots, record.controllers?.slot_color ?? record.nativeOptions?.controllers?.slot_color);
    if (enabled(configuration?.enabled)) {
      for (const item of rows(configuration?.items)) {
        if (!item || typeof item.name !== "string" || !enabled(item.enabled) || !Number.isFinite(item.value)) continue;
        const targets = slots(rows(item.ids));
        if (!targets.length) continue;
        let target;
        function assign(value) {
          target = number(value, 0, 1);
          for (const slot of targets) {
            defaults.set(slot, target);
            if (changes.get(slot)?.releasing) changes.delete(slot);
            if (!changes.has(slot)) slot.color.a = target;
          }
        }
        assign(item.value);
        if (enabled(item.hidden ?? false)) continue;
        opacityControls.push({label: (typeof item.text === "string" && item.text.trim()) || item.name,
          get value() { return target; },
          setOpacity(value) { if (Number.isFinite(value)) assign(value); },
        });
      }
    }
    const update = model.state.update.bind(model.state), apply = model.state.apply.bind(model.state);
    model.state.update = delta => {
      elapsed += delta * 1000;
      return update(delta);
    };
    model.state.apply = skeleton => {
      const result = apply(skeleton);
      colors.apply();
      for (const [slot, value] of defaults) if (!changes.has(slot)) slot.color.a = value;
      for (const [slot, change] of changes) {
        change.age += elapsed;
        const ratio = change.duration ? Math.min(1, change.age / change.duration) : 1;
        slot.color.a = change.from + (change.target - change.from) * ratio;
        if (change.once && ratio === 1) changes.delete(slot);
      }
      elapsed = 0;
      return result;
    };
    function command(operation, names, value, fade) {
      if (operation === "unlock") {
        for (const slot of names == null ? changes.keys() : slots(names.split(","))) {
          const change = changes.get(slot), target = defaults.get(slot);
          if (!change || change.releasing) continue;
          if (target === undefined) changes.delete(slot);
          else changes.set(slot, {from: slot.color.a, target, duration: defaultFade, age: 0, once: true, releasing: true});
        }
      } else if (names && (operation === "lock" || operation === "set") && value && Number.isFinite(Number(value))) {
        const target = number(value, 0, 1), duration = number(fade, 0, 120000, defaultFade);
        for (const slot of slots(names.split(","))) {
          changes.set(slot, {from: slot.color.a, target, duration, age: 0, once: operation === "set"});
        }
      }
    }
    return {opacity: command, color: colors.command, colorControls: colors.controls, opacityControls};
  }

  function skinCommands(skeleton) {
    let selected = skeleton.skin ? [skeleton.skin] : [];
    return (operation, names, resetSlots) => {
      if (typeof names !== "string" || !["set", "add", "remove"].includes(operation)) return;
      const choices = new Set(names.split(",").map(name => skeleton.data.findSkin(name.trim())));
      if (choices.has(null) || choices.has(undefined)) return;
      let next = [...choices];
      if (operation === "add") next = [...new Set([...selected, ...choices])];
      if (operation === "remove") next = selected.filter(skin => !choices.has(skin));
      if (next.length === selected.length && next.every((skin, i) => skin === selected[i])) return;

      let skin = next[0] ?? null;
      if (next.length > 1) {
        skin = new skin.constructor("combined");
        for (const source of next) {
          if (skin.addSkin) {
            skin.addSkin(source);
          } else {
            // Spine 3.7 stores attachment dictionaries by slot instead of exposing addSkin.
            source.attachments.forEach((attachments, index) => {
              for (const [name, attachment] of Object.entries(attachments ?? {})) skin.addAttachment(index, name, attachment);
            });
          }
        }
      }
      skeleton.setSkin(skin);
      selected = next;
      if (resetSlots !== "0") skeleton.setSlotsToSetupPose();
    };
  }

  function animationProgress(state) {
    const pending = new Map();
    const endpoints = new Map();
    const defaultFade = 300;
    const targetTime = (progress, length) => progress.normalized ? progress.target * length : Math.min(length, progress.target);
    const update = state.update.bind(state);
    state.update = delta => {
      update(delta);
      for (const [track, entry] of endpoints) {
        if (!pending.has(track) && state.getCurrent(track) === entry) {
          // Let natural playback cross the completion edge once after a sampled final frame.
          entry.setAnimationLast(Math.max(entry.animationStart, entry.animationEnd - 0.000001));
        }
      }
      endpoints.clear();
      for (const [track, progress] of pending) {
        const entry = state.getCurrent(track);
        const length = entry && entry.animationEnd - entry.animationStart;
        if (progress.operation === "release" && progress.entry !== entry) {
          pending.delete(track);
          continue;
        }
        if (!(length > 0)) continue;
        if (progress.entry !== entry) {
          progress.entry = entry;
          progress.from = number(entry.getAnimationTime() - entry.animationStart, 0, length);
          progress.elapsed = 0;
        }
        progress.elapsed += delta * 1000;
        const blend = progress.fade ? Math.min(1, progress.elapsed / progress.fade) : 1;
        const target = targetTime(progress, length);
        const sampled = blend === 1 ? target : progress.from + (target - progress.from) * blend;
        const time = sampled === length && entry.loop ? Math.max(0, length - 0.000001) : sampled;
        entry.trackTime = entry.trackLast = entry.nextTrackLast = time;
        // Scrubbing samples a pose without replaying timeline events or completing the track.
        entry.setAnimationLast(entry.animationStart + time);
        if (blend === 1 && progress.operation !== "lock") {
          pending.delete(track);
          if (!entry.loop && time === length) endpoints.set(track, entry);
        }
      }
    };

    function unlock(track) {
      const progress = pending.get(track);
      if (progress?.operation !== "lock") return;
      const entry = state.getCurrent(track);
      if (!entry || progress.entry !== entry) {
        pending.delete(track);
        return;
      }
      const time = entry.getAnimationTime() - entry.animationStart;
      pending.set(track, {operation: "release", target: time, from: time, fade: defaultFade, entry, elapsed: 0});
    }

    function command(operation, layer, value, fade) {
      if (operation === "unlock" && layer === undefined) {
        for (const track of pending.keys()) unlock(track);
      } else if (/^(?:[0-9]|[12][0-9]|3[01])$/.test(layer)) {
        const track = Number(layer);
        if (operation === "unlock") unlock(track);
        else if ((operation === "set" || operation === "lock") && value && Number.isFinite(Number(value))) {
          pending.set(track, {operation, target: number(value, 0, 1), fade: number(fade, 0, 120000, defaultFade)});
        }
      }
    }

    function findTrack(name) {
      return rows(state.tracks).findLastIndex(entry => entry?.animation?.name === name);
    }

    function read(name) {
      const track = findTrack(name);
      if (track < 0) return undefined;
      const requested = pending.get(track);
      const entry = state.getCurrent(track);
      const length = entry.animationEnd - entry.animationStart;
      if (length > 0 && requested?.operation === "set" && !requested.fade) return targetTime(requested, length) / length;
      return length > 0 ? number((entry.getAnimationTime() - entry.animationStart) / length, 0, 1) : 0;
    }

    return {command, read, set({id, value}) {
      const track = findTrack(id);
      if (track >= 0 && Number.isFinite(Number(value))) {
        pending.set(track, {operation: "set", normalized: true, target: number(value, 0, 1), fade: 0});
      }
    }};
  }

  function intimacyController(model, configuration, storage) {
    if (!enabled(configuration?.enabled ?? false)) return;
    const minute = 60_000;
    const scope = "$spine-intimacy";
    const dayOf = time => new Date(time).setHours(0, 0, 0, 0);
    const min = number(configuration.min_value, -2147483648, 2147483647, 0);
    const max = number(configuration.max_value, min, 2147483647, min);
    const limit = number(configuration.bonus_limit, -1, 2147483647, -1);
    const activeRate = number(configuration.bonus_active, -2147483648, 2147483647, 0);
    const inactiveRate = number(configuration.bonus_inactive, -2147483648, 2147483647, 0);
    const saved = storage?.saved?.[scope];
    let value = number(saved?.value, min, max, number(configuration.init_value, min, max));
    let time = number(saved?.time, 0, Date.now(), Date.now());
    let day = dayOf(time), gained = saved?.day === day ? number(saved.gained, 0, 4294967295, 0) : 0;
    let timer;
    const meters = [];
    const save = () => storage?.update?.(scope, {value, time, day, gained});

    function adjust(amount, at) {
      const today = dayOf(at);
      if (day !== today) { day = today; gained = 0; }
      const allowed = amount > 0 && limit >= 0 ? Math.min(amount, Math.max(0, limit - gained)) : amount;
      const next = number(value + allowed, min, max);
      if (next > value) gained += next - value;
      value = next;
    }

    function advance(until, rate) {
      if (until < time) time = until;
      const end = time + Math.floor((until - time) / minute) * minute;
      if (end === time) return;
      while (rate && time < end && (rate > 0 ? limit !== 0 && value < max : value > min)) {
        const sample = time + minute;
        const tomorrow = new Date(sample).setHours(24, 0, 0, 0);
        const steps = Math.min((end - time) / minute, Math.ceil((tomorrow - sample) / minute));
        adjust(rate * steps, sample);
        time += steps * minute;
      }
      time = end;
      adjust(0, time);
      updateMeters();
      save();
    }

    function updateMeters() {
      const fraction = max > min ? (value - min) / (max - min) : 0;
      for (const {entry, item} of meters) {
        const left = number(item.min, 0, 1, 0), right = number(item.max, left, 1, 1);
        const ratio = left + (right - left) * (enabled(item.inverted ?? false) ? 1 - fraction : fraction);
        const at = ratio * (entry.animationEnd - entry.animationStart);
        entry.trackTime = entry.trackLast = entry.nextTrackLast = at;
        entry.setAnimationLast(entry.animationStart + at);
      }
    }

    return {
      start() {
        const now = Date.now();
        advance(now, inactiveRate);
        time = now;
        save();
        for (const item of rows(configuration.items).slice(0, 32)) {
          if (!item || !enabled(item.enabled) || typeof item.id !== "string" || !model.skeleton.data.findAnimation(item.id)) continue;
          const entry = model.state.setAnimation(32 + meters.length, item.id, false);
          entry.timeScale = 0;
          entry.mixDuration = 0;
          entry.alpha = number(item.weight, 0, 1, 1);
          if (Number(item.blend_mode) === 1) entry.mixBlend = PIXI.spine.MixBlend.add;
          meters.push({entry, item});
        }
        updateMeters();
        if (activeRate) timer = setInterval(() => advance(Date.now(), activeRate), minute);
      },
      matches(event) {
        advance(Date.now(), activeRate);
        return value >= number(event?.min, -2147483648, 2147483647, -2147483648) &&
          value <= number(event?.max, -2147483648, 2147483647, 2147483647) &&
          (event?.equal == null || Number(event.equal) === -2147483648 || Number(event.equal) === value);
      },
      reward(event) {
        const amount = number(event?.bonus, -2147483648, 2147483647, 0);
        if (!amount) return;
        adjust(amount, Date.now());
        updateMeters();
        save();
      },
      stop() {
        clearInterval(timer);
        const now = Date.now();
        advance(now, activeRate);
        time = now;
        save();
      },
    };
  }

  function playback(model, record, path, audio, canRun, setHitArea, routeMotion, variableStorage) {
    const groups = new Map(Object.entries(record.groups ?? {}).map(([name, events]) => [nameKey(name), rows(events)]));
    const modelId = typeof record.id === "string" ? record.id : "";
    const groupStates = new Map(), eventStates = new Map();
    const active = new Map();
    const timers = window.viewerParameters.createMotionTimers();
    const ticks = [], leaves = [];
    for (const group of groups.keys()) {
      const tick = /^tick(?:_?(\d{1,2}))?$/.exec(group);
      const minutes = tick && Number(tick[1] ?? 1);
      if (minutes >= 1 && minutes <= 60) ticks.push({group, minutes});
      const leave = /^leave_?(\d+)_(\d+)_(\d+)$/.exec(group);
      if (leave) {
        const [after, min, max] = leave.slice(1).map(value => Math.min(86400, Number(value)) * 1000);
        leaves.push({group, after, min: Math.max(1000, min), max: Math.max(1000, min, max)});
      }
    }
    const idle = new Map([...groups.keys()].flatMap(name => {
      const match = /^idle(?:#(\d+))?$/.exec(name);
      const track = Number(match?.[1] ?? 0);
      return match && track < 32 ? [[track, name]] : [];
    }));
    const appearance = slotAppearance(model, record);
    const skins = skinCommands(model.skeleton);
    const progress = animationProgress(model.state);
    const {languageCode, createVariables, numericValue, variableRules, isVariableOperation, variablesMatch,
      applyVariableRules, motionTime, skipIgnorableAfterTimed} = window.viewerInteraction;
    const variableState = {variables: createVariables(variableStorage), readParameter: progress.read};
    const intimacy = intimacyController(model, record.controllers?.intimacy_system ?? record.nativeOptions?.controllers?.intimacy_system,
      variableStorage);
    let started = false, disposed = false, idleScheduled = false, previousEvent = "";
    let message;

    function choicesFor(event) {
      return rows(event.choices).slice(0, 32).flatMap(choice => {
        const label = typeof choice?.text === "string" && choice.text.trim();
        const group = nameKey(choice?.group), motion = nameKey(choice?.motion);
        const target = nameKey(choice?.next_mtn) || (group && motion ? `${group}:${motion}` : group || motion);
        const [groupKey, eventName] = target.split(":", 2);
        const events = groups.get(groupKey);
        return label && events?.some(row => row && (!eventName || nameKey(row.name) === eventName))
          ? [{label, group: target}] : [];
      });
    }

    function hideMessage() {
      if (!message) return;
      const previous = message;
      message = undefined;
      clearTimeout(previous.timer);
      previous.close?.();
    }

    function presentMessage(event, track, text, buttons) {
      hideMessage();
      const pending = {track};
      message = pending;
      pending.timer = setTimeout(() => {
        if (message !== pending || !canRun()) return;
        if (buttons.length) {
          audio.hideText?.();
          pending.close = audio.dialogue?.({title: text, buttons}, group => {
            if (message !== pending || !canRun()) return;
            hideMessage();
            play(group);
          });
        } else {
          message = undefined;
          audio.caption?.(text, number(event.text_duration, 0, 120000));
        }
      }, number(event.text_delay, 0, 120000));
    }

    function syncIdle(reset = false) {
      if (!started || disposed || !leaves.length) return;
      const busy = [...active.values()].some(run => !run.standby && !run.leave);
      if (busy) {
        if (idleScheduled) timers.cancelIdle();
        idleScheduled = false;
      } else if (!idleScheduled || reset) {
        idleScheduled = true;
        timers.scheduleIdle(leaves, () => canRun() && [...active.values()].every(run => run.standby),
          group => play(group, false, false, 0, true));
      }
    }

    function clear(track) {
      const playing = active.get(track);
      if (playing) {
        clearTimeout(playing.end);
        clearTimeout(playing.voiceEnd);
        active.delete(track);
      }
    }

    function setMotionEnabled(reference, value) {
      const [group, name] = nameKey(reference).split(":", 2);
      const events = groups.get(group);
      if (!events) return;
      if (name === undefined) groupStates.set(group, value);
      else if (name) for (const event of events) if (nameKey(event?.name) === name) eventStates.set(event, value);
    }

    function releaseVoices(channel) {
      for (const run of active.values()) {
        if (!run.voicePending || run.voiceChannel === undefined ||
            (channel !== undefined && run.voiceChannel !== channel)) continue;
        clearTimeout(run.voiceEnd);
        run.voicePending = false;
        if (run.end === undefined) queueMicrotask(() => finish(run));
      }
    }

    function commands(text, depth, leave, budget) {
      if (typeof text !== "string" || depth > 16) return;
      for (const statement of text.split(";").slice(0, 64)) {
        const [verb, ...args] = (statement.match(/(?:\\ |[^\s])+/g) ?? []).map(word => word.replaceAll("\\ ", " "));
        if (verb === "slot_opacities" || verb === "slots") appearance.opacity(...args);
        if (verb === "slot_colors") {
          const [operation, names, token] = args;
          const value = /^0[xob]/i.test(token) ? undefined : numericValue(token, variableState);
          appearance.color(operation, names, value);
        }
        if (verb === "skins" && (args.length === 2 || args.length === 3)) skins(...args);
        if (verb === "animations") progress.command(...args);
        if ((verb === "stop_sound" && /^[0-2]$/.test(args[0]) && args.length === 1) ||
            (verb === "stop_all_sounds" && !args.length)) {
          const channel = args.length ? Number(args[0]) : undefined;
          audio.stop?.(channel);
          releaseVoices(channel);
        }
        if ((verb === "mute_sound" || verb === "unmute_sound") && /^[0-2]$/.test(args[0]) && args.length === 1) {
          audio.mute?.(Number(args[0]), verb === "mute_sound");
        }
        if (verb === "hide_text" && !args.length) {
          hideMessage();
          audio.hideText?.();
        }
        if (args[0] === "enable" || args[0] === "disable") {
          const value = args[0] === "enable";
          if (verb === "motions" && args.length === 2) setMotionEnabled(args[1], value);
          if (verb === "hit_areas" && args.length <= 2) setHitArea(args[1], value);
        }
        if (verb === "start_mtn") {
          if (args.length === 1 || (args.length === 2 && args[0] === modelId)) {
            play(args.at(-1), false, true, depth + 1, leave, budget);
          } else if (args.length === 2 && routeMotion && budget.left > 1 && budget.hops < 8) {
            routeMotion({modelId: args[0], group: args[1], left: --budget.left, hops: budget.hops + 1});
          }
        }
        if (verb === "stop_mtn" && /^(?:[0-9]|[12][0-9]|3[01])$/.test(args[0])) {
          const track = Number(args[0]);
          clear(track);
          model.state.clearTrack(track);
          syncIdle();
        }
        if (verb === "reset_pose") model.skeleton.setToSetupPose();
      }
    }

    function finish(run) {
      if (disposed || active.get(run.track) !== run || run.motionPending || run.voicePending) return;
      clear(run.track);
      commands(run.event.post_command, run.depth, run.leave, run.budget);
      if (active.has(run.track)) return;
      const next = typeof run.event.next_mtn === "string" && run.event.next_mtn;
      if (next && run.depth < 16) play(next, false, false, run.depth + 1, run.leave, run.budget);
      if (active.has(run.track)) return;
      if (idle.has(run.track)) play(idle.get(run.track), true);
      syncIdle();
    }

    function play(selectors, standby = false, forced = false, depth = 0, leave = false, budget = {left: 128, hops: 0}) {
      if (disposed || depth > 16 || budget.left <= 0) return false;
      const eligibleGroups = [];
      const language = languageCode(globalThis.navigator?.language);
      const now = Date.now();
      for (const selector of Array.isArray(selectors) ? selectors : [selectors]) {
        if (typeof selector !== "string") continue;
        const [group, name] = nameKey(selector).split(":", 2);
        const track = Number(/#(\d+)$/.exec(group)?.[1] ?? 0);
        const groupEnabled = groupStates.get(group);
        if (track >= 32 || groupEnabled === false) continue;
        const playing = active.get(track);
        const localized = [], neutral = [];
        for (const event of groups.get(group) ?? []) {
          if (!event || !(eventStates.get(event) ?? groupEnabled ?? enabled(event.enabled)) ||
              (name && nameKey(event.name) !== name)) continue;
          const required = nameKey(event.pre_mtn);
          if (required && previousEvent !== required && !previousEvent.startsWith(required + ":")) continue;
          const eventLanguage = languageCode(event.language);
          if (eventLanguage && eventLanguage !== language) continue;
          const time = motionTime(event, now);
          if (time < 0) continue;
          if (intimacy && !intimacy.matches(event.intimacy)) continue;
          const rules = variableRules(event);
          if (!variablesMatch(rules, variableState)) continue;
          const priority = forced ? 9 : number(event.priority, 2, 9, 2);
          if (playing && !playing.standby && (!playing.leave || leave) && priority !== 9 &&
              (priority < playing.priority || (priority === playing.priority && !enabled(playing.event.interruptable ?? false)))) continue;
          const clip = typeof event.file === "string" && model.skeleton.data.findAnimation(event.file);
          const voice = typeof event.sound === "string" && Object.hasOwn(record.resources, event.sound) ? record.resources[event.sound] : null;
          const text = typeof event.text === "string" && event.text.trim() ? event.text : "";
          const buttons = choicesFor(event);
          const mutations = rules.filter(isVariableOperation);
          if (!clip && !voice && !text && !buttons.length && !mutations.length && !(intimacy && Number(event.intimacy?.bonus)) &&
              !event.command && !event.post_command && !event.next_mtn) continue;
          const candidates = eventLanguage ? localized : neutral;
          candidates.push({event, group, track, clip, voice, text, buttons, priority, mutations, time});
        }
        const candidates = skipIgnorableAfterTimed(localized.length ? localized : neutral, option => option.event);
        if (candidates.length) eligibleGroups.push(candidates);
      }
      if (!eligibleGroups.length) return false;
      // Tick groups have equal chances. Event weights only apply within the chosen group.
      const groupIndex = eligibleGroups.length === 1 ? 0 : Math.floor(Math.random() * eligibleGroups.length);
      const waiting = eligibleGroups[groupIndex];
      budget.left--;
      let total = 0;
      for (const option of waiting) {
        total += number(option.event.weight, 1, 999, 1);
        option.threshold = total;
      }
      const pick = Math.random() * total;
      const {event, group, track, clip, voice, text, buttons, priority, mutations} = waiting.find(option => pick < option.threshold);
      clear(track);
      if (!standby && message?.track === track) hideMessage();
      const run = {event, track, priority, standby, depth, leave, budget, motionPending: Boolean(clip), voicePending: Boolean(voice)};
      active.set(track, run);
      if (!standby) {
        const name = nameKey(event.name);
        previousEvent = name ? `${group}:${name}` : group;
      }
      syncIdle();
      applyVariableRules(variableState, mutations, progress.set);
      intimacy?.reward(event.intimacy);
      commands(event.command, depth, leave, budget);
      if (active.get(track) !== run) return true;
      if (buttons.length || (text && !voice)) presentMessage(event, track, text, buttons);
      if (clip) {
        const repeating = model.state.getCurrent(track)?.animation === clip;
        run.entry = model.state.setAnimation(track, clip.name, enabled(event.file_loop ?? false));
        run.entry.timeScale = number(event.speed, .01, 32, 1);
        if (repeating || Number.isFinite(event.fade_in)) {
          run.entry.mixDuration = number(repeating ? event.fade_in_loop : event.fade_in, 0, 120000) / 1000;
        }
        if (Number(event.blend_mode) === 1) run.entry.mixBlend = PIXI.spine.MixBlend.add;
        run.entry.alpha = number(event.blend_weight, 0, 1, 1);
      }
      const explicit = number(event.motion_duration, 0, 120000);
      if (explicit) run.end = setTimeout(() => { run.motionPending = run.voicePending = false; finish(run); }, explicit);
      if (voice) {
        const start = performance.now();
        const delay = number(event.sound_delay, 0, 120000);
        const channel = Math.floor(number(event.sound_channel, 0, 2));
        releaseVoices(channel);
        run.voiceChannel = channel;
        Promise.resolve(audio.play?.({sound: path(voice), text: buttons.length ? "" : text,
          channel, soundDelay: delay,
          soundVolume: number(event.sound_volume, 0, 1, 1), soundLoop: enabled(event.sound_loop ?? false),
          textDelay: number(event.text_delay, 0, 120000, delay), textDuration: number(event.text_duration, 0, 120000),
        })).then(duration => duration, () => 0).then(duration => {
          if (active.get(track) !== run || !run.voicePending || explicit) return;
          run.voiceEnd = setTimeout(() => { run.voicePending = false; finish(run); }, Math.max(0, (duration || 0) - (performance.now() - start)));
        });
      }
      if (!clip && !voice && !explicit) setTimeout(() => finish(run), 0);
      return true;
    }

    model.state.addListener({complete(entry) {
      const run = active.get(entry.trackIndex);
      if (run?.entry !== entry || entry.loop || run.end !== undefined) return;
      run.motionPending = false;
      queueMicrotask(() => finish(run));
    }});
    model.once("destroyed", () => {
      disposed = true;
      if (started) intimacy?.stop();
      hideMessage();
      timers.cancelTicks();
      timers.cancelIdle();
      for (const track of active.keys()) clear(track);
    });
    return {
      play,
      colorControls: appearance.colorControls,
      opacityControls: appearance.opacityControls,
      hasShake: Boolean(groups.get("shake")?.some(Boolean)),
      shake: () => canRun() && play("shake"),
      motionIds: () => modelId ? [modelId] : [],
      sceneMotion({modelId: target, group, left, hops}) {
        if (!modelId || target !== modelId || disposed) return false;
        play(group, false, true, 0, false, {left, hops});
        return true;
      },
      resetIdle: () => syncIdle(true), start() {
      if (started || disposed) return;
      started = true;
      intimacy?.start();
      play("start");
      for (const [track, group] of idle) if (!active.has(track)) play(group, true);
      if (!groups.size && !model.state.getCurrent(0) && model.skeleton.data.animations.length) {
        model.state.setAnimation(0, model.skeleton.data.animations[0].name, true);
      }
      timers.scheduleTicks(ticks, canRun, due => play(due));
      syncIdle();
    }};
  }

  async function open(graphUrl, runtimeUrl, audio = {}, canRun = () => true, routeMotion, variableStorage) {
    const path = resolver(graphUrl);
    const [sdk, graph] = await Promise.all([loadRuntime(runtimeUrl), read(graphUrl).then(response => response.json())]);
    const record = graph.models[graph.initial];
    if (record?.model?.type !== 9) throw new Error("Spine 模型配置无效");
    const { model: refs, areas } = record;
    const textures = new Map();
    let model;
    const releaseTextures = () => {
      for (const image of textures.values()) image.then(texture => texture.destroy(), () => {});
      textures.clear();
    };
    try {
      const [response, atlas] = await Promise.all([read(path(refs.skeleton)), spineAtlas(sdk, refs.atlases, path, textures)]);
      const definition = await skeletonDefinition(sdk, atlas, response);
      model = new sdk.Spine(definition);
      model.update(0);
      const bounds = model.getLocalBounds().clone();
      if (!(bounds.width > 0 && bounds.height > 0)) throw new Error("Spine 模型没有可见贴图");
      model.anchor = new PIXI.ObservablePoint(() => model.pivot.set(bounds.x + bounds.width * model.anchor.x,
        bounds.y + bounds.height * model.anchor.y), model, 0, 0);
      model.once("destroyed", releaseTextures);
      const hitAreas = rows(areas).filter(Boolean)
        .sort((a, b) => Number(b.sorting ?? b.order ?? 0) - Number(a.sorting ?? a.order ?? 0));
      const areaStates = new Map();
      let allAreasEnabled;
      const areaEnabled = area => areaStates.get(nameKey(area.name)) ?? allAreasEnabled ?? enabled(area.enabled);
      const player = playback(model, record, path, audio, canRun, (name, value) => {
        const key = nameKey(name);
        if (name === undefined) {
          allAreasEnabled = value;
          areaStates.clear();
        } else if (key && hitAreas.some(area => nameKey(area.name) === key)) areaStates.set(key, value);
      }, routeMotion, variableStorage);
      function hit(x, y) {
        const point = model.toLocal(new PIXI.Point(x, y));
        return hitAreas.find(area => {
          if (!areaEnabled(area)) return false;
          const bone = typeof area.id === "string" && model.skeleton.findBone(area.id);
          if (!bone || !(area.width > 0 && area.height > 0)) return false;
          const centerX = bone.worldX + (Number(area.center_x) || 0) * 100;
          const centerY = bone.worldY - (Number(area.center_y) || 0) * 100;
          return Math.abs(point.x - centerX) <= area.width * 50 && Math.abs(point.y - centerY) <= area.height * 50;
        });
      }
      model.spineWorkshop = {
        start: player.start,
        colorControls: player.colorControls,
        opacityControls: player.opacityControls,
        hasShake: player.hasShake,
        shake: player.shake,
        motionIds: player.motionIds,
        sceneMotion: player.sceneMotion,
        resetIdle: player.resetIdle,
        hit,
        hasPressMotions: hitAreas.some(area => area.down_mtn || area.up_mtn),
        hasHoverMotions: hitAreas.some(area => area.enter_mtn || area.exit_mtn),
        playAreaMotion(area, property) {
          return !!area && areaEnabled(area) && player.play(area[property]);
        },
        tap(x, y) {
          player.resetIdle();
          const area = hit(x, y);
          if (area && player.play(area.motion || `tap_${area.name}`)) return true;
          return model.getBounds().contains(x, y) && player.play("tap");
        },
        bounds,
      };
      return model;
    } catch (error) {
      model?.destroy({children: true});
      releaseTextures();
      throw error;
    }
  }

  function bindPointerSurface(surface, active, point) {
    let pressed, hovered;
    const areaAt = (workshop, event) => {
      const position = point(event);
      return position && workshop.hit(position.x, position.y);
    };
    function down(event) {
      if (!event.isPrimary) { pressed = undefined; return; }
      if (event.button !== 0 || event.altKey) return;
      const workshop = active();
      workshop?.resetIdle?.();
      if (!workshop?.hasPressMotions) return;
      const area = areaAt(workshop, event);
      pressed = area ? {id: event.pointerId, workshop, area} : undefined;
      workshop.playAreaMotion(area, "down_mtn");
    }
    function up(event) {
      if (pressed?.id !== event.pointerId) return;
      const {workshop, area} = pressed;
      pressed = undefined;
      if (workshop === active()) workshop.playAreaMotion(area, "up_mtn");
    }
    function cancel(event) {
      if (pressed?.id === event.pointerId) pressed = undefined;
    }
    function hover(event) {
      if (!event.isPrimary || event.pointerType !== "mouse") return;
      const workshop = active();
      const area = workshop?.hasHoverMotions && event.type !== "pointerleave" ? areaAt(workshop, event) : undefined;
      if (hovered && hovered.workshop === workshop && hovered.area === area) return;
      if (hovered && hovered.workshop === workshop) workshop.playAreaMotion(hovered.area, "exit_mtn");
      hovered = area ? {workshop, area} : undefined;
      if (area) workshop.playAreaMotion(area, "enter_mtn");
    }
    surface.addEventListener("pointerdown", down);
    for (const type of ["pointerenter", "pointermove", "pointerleave"]) surface.addEventListener(type, hover);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", () => { pressed = hovered = undefined; });
    return {down, up, cancel, hover};
  }

  function showAppearanceControls(panel, workshop, cubism) {
    const colors = workshop?.colorControls ?? cubism?.mesh.colorControls ?? [];
    const opacities = workshop?.opacityControls ?? [
      ...(cubism?.parameters.partControls ?? []), ...(cubism?.mesh.opacityControls ?? []),
    ];
    const parameters = cubism?.parameters.parameterControls ?? [];
    panel.hidden = !colors.length && !opacities.length && !parameters.length;
    panel.open = false;
    panel.querySelector("summary").textContent = cubism ? "模型调整" : "插槽调整";
    const content = panel.querySelector("[data-spine-appearance]");
    content.replaceChildren();
    const refresh = [];
    let firstOpen = true;
    panel.ontoggle = () => {
      if (!panel.open) return;
      if (firstOpen) content.scrollTop = 0;
      firstOpen = false;
      for (const update of refresh) update();
    };
    const hex = value => "#" + (Math.trunc(value) & 0xffffff).toString(16).padStart(6, "0");
    const numeric = value => Math.abs(value) >= 10000 ? value.toExponential(2) : Number(value.toPrecision(4)).toString();
    function stepper(control, isColor) {
      const row = document.createElement("div");
      row.className = "spine-color-row";
      const label = document.createElement("span");
      label.textContent = control.label;
      row.append(label);
      const group = document.createElement("div");
      group.className = "spine-color-stepper";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", control.label);
      const previous = document.createElement("button"), next = document.createElement("button");
      const selected = document.createElement("output");
      const swatch = isColor && document.createElement("i");
      if (swatch) {
        swatch.setAttribute("aria-hidden", "true");
        selected.append(swatch);
      }
      const text = document.createTextNode("");
      selected.append(text);
      function update() {
        const { chosen, value, choices } = control;
        previous.disabled = chosen <= 0;
        next.disabled = chosen === choices.length - 1;
        if (swatch) swatch.style.backgroundColor = hex(value);
        text.nodeValue = choices[chosen]?.label || (isColor ? hex(value).toUpperCase() : numeric(value));
      }
      const kind = isColor ? "颜色" : "预设";
      for (const [node, direction, icon, title] of [[previous, -1, "‹", "上一个"], [next, 1, "›", "下一个"]]) {
        node.type = "button";
        node.textContent = icon;
        node.setAttribute("aria-label", title + kind);
        node.onclick = () => { control.select(control.chosen + direction); update(); };
      }
      group.append(previous, selected, next);
      row.append(group);
      content.append(row);
      update();
    }
    function slider(control, opacity) {
      const row = document.createElement("label");
      row.className = opacity ? "spine-color-row spine-opacity-row" : "spine-color-row spine-opacity-row parameter-row";
      const label = document.createElement("span");
      label.textContent = control.label;
      const input = document.createElement("input");
      input.type = "range";
      input.max = String(control.max ?? 1);
      input.min = String(control.min ?? 0);
      input.step = opacity ? "0.01" : "any";
      input.setAttribute("aria-label", opacity ? `${control.label}不透明度` : control.label);
      const output = document.createElement("output");
      output.setAttribute("aria-hidden", "true");
      const update = () => {
        input.value = String(control.value);
        const current = opacity ? `${Math.round(control.value * 100)}%` : numeric(control.value);
        output.value = current;
        input.setAttribute("aria-valuetext", current);
      };
      input.oninput = () => {
        if (control.setValue) control.setValue(input.valueAsNumber);
        else control.setOpacity(input.valueAsNumber);
        update();
      };
      refresh.push(update);
      update();
      row.append(label, input, output);
      content.append(row);
    }
    for (const control of parameters) {
      if (control.choices.length) stepper(control, false);
      else slider(control, false);
    }
    for (const control of colors) {
      if (control.choices.length) { stepper(control, true); continue; }
      const row = document.createElement("label");
      row.className = "spine-color-row";
      const label = document.createElement("span"), input = document.createElement("input");
      label.textContent = control.label;
      input.type = "color";
      input.setAttribute("aria-label", control.label);
      const update = () => { input.value = hex(control.value); };
      refresh.push(update);
      update();
      input.oninput = () => control.setColor(Number.parseInt(input.value.slice(1), 16));
      row.append(label, input);
      content.append(row);
    }
    for (const control of opacities) slider(control, true);
  }

  window.spineWorkshop = {open, bindPointerSurface, showAppearanceControls};
})();
