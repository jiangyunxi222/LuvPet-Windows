const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

async function openTestSpine(Model, groups, timers, areas, navigator = {language: "en-US"},
  {resources, audio, id, routeMotion, variableStorage, controllers, clock = Date, random = Math.random, canRun} = {}) {
  const PIXI = {ObservablePoint: class {}, Point: class {constructor(x, y) { Object.assign(this, {x, y}); }}, spine: {
    Spine: Model, TextureAtlas: class {}, AtlasAttachmentLoader: class {}, MixBlend: {replace: 2, add: 3},
    SkeletonJson: class {readSkeletonData() { return {}; }},
  }};
  const window = {PIXI, viewerParameters: {createMotionTimers: () => timers}};
  const graph = {initial: "test", models: {test: {id, areas, groups, resources, controllers, model: {type: 9, skeleton: "skel.json", atlases: []}}}};
  const fetch = async url => ({ok: true, url, json: async () => url.endsWith("skel.json") ? {skeleton: {spine: "3.8.55"}} : graph});
  const context = vm.createContext({window, PIXI, fetch, URL, clearTimeout, setTimeout, clearInterval, setInterval, Date: clock, queueMicrotask, navigator, performance,
    Math: Object.assign(Object.create(Math), {random}),
    location: {href: "https://test.invalid/"}});
  for (const script of ["viewer-interaction.js", "spine-workshop.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../panel/web", script), "utf8"), context);
  }
  return window.spineWorkshop.open("https://test.invalid/model/viewer.json", undefined, audio, canRun, routeMotion, variableStorage);
}

test("Spine shake uses the native event group and the current playback owner", async () => {
  const events = [];
  class Model extends EventEmitter {
    skeleton = {data: {animations: [], findAnimation: name => ({name})}};
    state = {apply() {}, update() {}, addListener() {}, getCurrent: () => undefined,
      setAnimation: (_track, name) => { events.push(name); return {}; }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  let ownsPlayback = false;
  const timers = {scheduleTicks() {}, cancelTicks() {}, cancelIdle() {}};
  const model = await openTestSpine(Model, {
    Shake: [{file: "sway", priority: 9}],
    disable: [{command: "motions disable shake", priority: 9}],
  }, timers, [], undefined, {canRun: () => ownsPlayback});
  const workshop = model.spineWorkshop;
  workshop.start();
  assert.equal(workshop.hasShake, true);
  assert.equal(workshop.shake(), false);
  ownsPlayback = true;
  assert.equal(workshop.shake(), true);
  workshop.playAreaMotion({motion: "disable"}, "motion");
  assert.equal(workshop.shake(), false);
  model.emit("destroyed");
  assert.equal(workshop.shake(), false);
  assert.deepEqual(events, ["sway"]);
});

test("Spine hit events release the pressed area after leaving it and cancel on a second finger", () => {
  const listeners = new Map(), globalListeners = new Map();
  const surface = {addEventListener: (type, handler) => listeners.set(type, handler)};
  const window = {addEventListener: (type, handler) => globalListeners.set(type, handler)};
  const file = path.join(__dirname, "../panel/web/spine-workshop.js");
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {window});
  const face = {down_mtn: "press", up_mtn: "release", enter_mtn: "enter", exit_mtn: "exit"};
  const events = [];
  const workshop = {
    hasPressMotions: true, hasHoverMotions: true,
    hit: x => x === 10 ? face : undefined,
    playAreaMotion: (area, field) => { if (area?.[field]) events.push(area[field]); },
  };
  window.spineWorkshop.bindPointerSurface(surface, () => workshop, event => ({x: event.x, y: 0}));
  const pointer = {pointerType: "mouse", isPrimary: true, pointerId: 1, button: 0, x: 10};
  listeners.get("pointermove")({...pointer, x: 0});
  listeners.get("pointermove")(pointer);
  listeners.get("pointermove")(pointer);
  listeners.get("pointerdown")(pointer);
  listeners.get("pointermove")({...pointer, x: 0});
  globalListeners.get("pointerup")({...pointer, x: 0});
  assert.deepEqual(events, ["enter", "press", "exit", "release"]);
  listeners.get("pointerdown")({...pointer, pointerType: "touch"});
  listeners.get("pointerdown")({...pointer, pointerType: "touch", pointerId: 2, isPrimary: false});
  globalListeners.get("pointerup")(pointer);
  assert.deepEqual(events, ["enter", "press", "exit", "release", "press"]);
});

test("A due Spine minute event takes over an ambient idle without bypassing ordinary priorities", async () => {
  const motions = [];
  const clip = file => ({file, priority: 2});
  const groups = {
    idle: [clip("standby")], leave_2_1_1: [clip("ambient")],
    tick: [clip("minute")], tick_1: [{...clip("disabled"), enabled: false}], tap: [clip("manual")],
  };
  const timers = {
    cancelIdle() {}, cancelTicks() {},
    scheduleIdle(_events, canPlay, fire) { this.leave = () => canPlay() && fire("leave_2_1_1"); },
    scheduleTicks(_events, canPlay, fire) { this.tick = () => canPlay() && fire(["tick", "tick_1"]); },
  };
  class Model extends EventEmitter {
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {
      apply() {}, update() {}, addListener() {}, getCurrent: () => motions.at(-1),
      setAnimation: (_track, name) => { motions.push(name); return {}; },
    };
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
    getBounds() { return {contains: () => true}; }
    toLocal(point) { return point; }
  }
  const model = await openTestSpine(Model, groups, timers);
  model.spineWorkshop.start();
  timers.leave();
  timers.tick();
  assert.equal(model.spineWorkshop.tap(0, 0), false);
  assert.deepEqual(motions, ["standby", "ambient", "minute"]);
});

test("Spine animation progress scrubs independent tracks and resumes from the sampled pose", async () => {
  class Model extends EventEmitter {
    entries = new Map();
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {
      apply() {}, addListener() {}, getCurrent: track => this.entries.get(track),
      update: delta => { for (const entry of this.entries.values()) entry.trackTime += delta * entry.timeScale; },
      setAnimation: (track, name, loop) => {
        const entry = {name, loop, trackTime: 0, animationStart: 0, animationEnd: 2,
          getAnimationTime() { return this.loop ? this.trackTime % 2 : Math.min(this.trackTime, 2); },
          setAnimationLast(time) { this.animationLast = time; }};
        this.entries.set(track, entry);
        return entry;
      },
    };
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
    getBounds() { return {contains: () => true}; }
    toLocal(point) { return point; }
  }
  const groups = {idle: [{file: "base", file_loop: true}], "idle#1": [{file: "overlay", file_loop: true}],
    "lock#2": [{command: "animations lock 0 0.5 0; animations lock 1 1 200; animations lock 32 0 0"}],
    "set#3": [{command: "animations set 0 0.25 0; animations unlock 1"}],
    "locked-start#4": [{file: "new", command: "animations lock 4 0.8 0"}],
    tap: [{command: "animations unlock"}]};
  const timers = {scheduleTicks() {}, cancelTicks() {}, cancelIdle() {}};
  const model = await openTestSpine(Model, groups, timers);
  const player = model.spineWorkshop;
  player.start();
  const base = model.entries.get(0), overlay = model.entries.get(1);
  player.playAreaMotion({motion: "lock#2"}, "motion");
  model.state.update(0.1);
  assert.equal(base.getAnimationTime(), 0.5);
  assert.ok(overlay.getAnimationTime() > 0.5 && overlay.getAnimationTime() < 1.9);
  model.state.update(0.1);
  model.state.update(0.1);
  assert.equal(base.getAnimationTime(), 0.5);
  assert.equal(overlay.getAnimationTime(), 1);
  assert.equal(base.animationLast, base.trackTime);
  assert.equal(base.trackLast, base.trackTime);
  player.playAreaMotion({motion: "set#3"}, "motion");
  model.state.update(0.1);
  assert.equal(base.getAnimationTime(), 0.25);
  assert.equal(overlay.getAnimationTime(), 1);
  player.playAreaMotion({motion: "locked-start#4"}, "motion");
  model.state.update(0.1);
  assert.equal(base.getAnimationTime(), 0.35);
  assert.equal(model.entries.get(4).getAnimationTime(), 0.8);
  player.tap(0, 0);
  model.state.update(0.1);
  assert.equal(model.entries.get(4).getAnimationTime(), 0.8);
  assert.equal(overlay.getAnimationTime(), 1);
  model.state.update(0.1);
  assert.ok(overlay.getAnimationTime() > 1);
  model.state.update(0.1);
  model.state.update(0.1);
  assert.ok(model.entries.get(4).getAnimationTime() > 0.8);
});

test("Spine non-looping progress holds the final pose and completes once after release or seek", async () => {
  class Model extends EventEmitter {
    entries = new Map();
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {
      getCurrent: track => this.entries.get(track),
      addListener: listener => { this.complete = listener.complete; },
      update: delta => {
        for (const entry of this.entries.values()) {
          entry.animationLast = entry.nextAnimationLast;
          entry.trackTime += delta * entry.timeScale;
        }
      },
      apply: () => {
        for (const entry of this.entries.values()) {
          const time = entry.getAnimationTime();
          if (time >= entry.animationEnd && entry.animationLast < entry.animationEnd) this.complete(entry);
          entry.nextAnimationLast = time;
        }
      },
      setAnimation: (trackIndex, name) => {
        const entry = {name, trackIndex, trackTime: 0, animationStart: 0, animationEnd: 0.8, nextAnimationLast: -1,
          getAnimationTime() { return Math.min(this.trackTime, this.animationEnd); },
          setAnimationLast(time) { this.animationLast = this.nextAnimationLast = time; }};
        this.entries.set(trackIndex, entry);
        return entry;
      },
    };
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
    getBounds() { return {contains: () => true}; }
    toLocal(point) { return point; }
  }
  const groups = {
    "play#1": [{file: "short", priority: 9, post_command: "start_mtn finished#7"}],
    "lock#2": [{command: "animations lock 1 1 0"}],
    "unlock#3": [{command: "animations unlock 1"}],
    "seek#4": [{command: "animations set 1 2"}],
    "finished#7": [{file: "marker", priority: 9}],
  };
  const timers = {scheduleTicks() {}, cancelTicks() {}, cancelIdle() {}};
  const model = await openTestSpine(Model, groups, timers);
  const player = model.spineWorkshop;
  const play = motion => assert.equal(player.playAreaMotion({motion}, "motion"), true);
  const step = async delta => { model.state.update(delta); model.state.apply(); await Promise.resolve(); };
  play("play#1");
  play("lock#2");
  await step(0.016);
  const entry = model.entries.get(1);
  assert.equal(entry.getAnimationTime(), 0.8);
  await step(1);
  assert.equal(model.entries.has(7), false);
  play("unlock#3");
  await step(0.15);
  await step(0.15);
  assert.equal(model.entries.has(7), false);
  await step(0.016);
  const first = model.entries.get(7);
  assert.equal(first.name, "marker");
  await step(0.2);
  assert.equal(model.entries.get(7), first);
  play("play#1");
  play("seek#4");
  await step(0.15);
  assert.ok(model.entries.get(1).getAnimationTime() < 0.8);
  await step(0.15);
  assert.equal(model.entries.get(7), first);
  await step(0.016);
  const second = model.entries.get(7);
  assert.notEqual(second, first);
  assert.equal(second.name, "marker");
  await step(0.3);
  assert.equal(model.entries.get(7), second);
});

test("Spine hit and motion switches affect subsequent selection in only the current model", async () => {
  const motions = [];
  class Model extends EventEmitter {
    skeleton = {data: {findAnimation: name => ({name})}, findBone: () => ({worldX: 0, worldY: 0})};
    state = {apply() {}, update() {}, addListener() {}, getCurrent: () => true,
      setAnimation: (_track, name) => { motions.push(name); return {}; }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
    getBounds() { return {contains: () => true}; }
    toLocal(point) { return point; }
  }
  const base = {id: "bone", width: 1, height: 1};
  const areas = [{...base, name: "under", motion: "test#1"},
    {...base, name: "upper area", sorting: 10, enabled: false, motion: "test#1:primary", up_mtn: "test#1:primary"}];
  const groups = {
    "test#1": [{name: "primary", file: "A", enabled: false, priority: 9}, {name: "secondary", file: "B", priority: 9}],
    "enable#2": [{command: "hit_areas enable upper\\ area; motions enable test#1:PRIMARY; motions disable test#1:secondary"}],
    "disable#3": [{command: "hit_areas disable upper\\ area; motions disable test#1"}],
    "restore#4": [{command: "motions enable test#1"}],
    "disable-all#5": [{command: "hit_areas disable"}],
    "enable-all#6": [{command: "hit_areas enable"}],
    "enable-under#7": [{command: "hit_areas enable under"}],
  };
  const first = (await openTestSpine(Model, groups, {}, areas, undefined, {id: "test-model"})).spineWorkshop;
  const other = (await openTestSpine(Model, groups, {}, areas)).spineWorkshop;
  const trigger = (selector, workshop = first) => workshop.playAreaMotion({motion: selector}, "motion");
  assert.equal(first.hasPressMotions, true);
  assert.equal(first.hit(0, 0).name, "under");
  assert.equal(trigger("test#1:primary"), false);
  assert.equal(first.tap(0, 0), true);
  trigger("enable#2");
  assert.equal(first.hit(0, 0).name, "upper area");
  assert.equal(first.tap(0, 0), true);
  assert.equal(trigger("test#1:secondary"), false);
  assert.equal(other.hit(0, 0).name, "under");
  assert.equal(trigger("test#1:primary", other), false);
  const pressedArea = first.hit(0, 0);
  trigger("disable#3");
  assert.equal(first.hit(0, 0).name, "under");
  assert.equal(first.playAreaMotion(pressedArea, "up_mtn"), false);
  assert.equal(first.tap(0, 0), false);
  trigger("restore#4");
  assert.equal(first.tap(0, 0), true);
  assert.deepEqual(motions, ["B", "A", "A"]);
  const command = group => first.sceneMotion({modelId: "test-model", group, left: 8, hops: 0});
  command("disable-all#5");
  assert.equal(first.hit(0, 0), undefined);
  assert.equal(first.playAreaMotion(pressedArea, "up_mtn"), false);
  assert.equal(other.hit(0, 0).name, "under");
  command("enable-under#7");
  assert.equal(first.hit(0, 0).name, "under");
  command("enable-all#6");
  assert.equal(first.hit(0, 0).name, "upper area");
  command("disable#3");
  assert.equal(first.hit(0, 0).name, "under");
  command("enable-all#6");
  assert.equal(first.hit(0, 0).name, "upper area");
});

test("Spine skin commands compose attachments and keep slot state when requested", async () => {
  class Skin {
    attachments = [];
    constructor(name) { this.name = name; }
    addAttachment(slot, name, item) { (this.attachments[slot] ??= {})[name] = item; }
  }
  const red = new Skin("warm red"), blue = new Skin("blue");
  red.addAttachment(1, "surface", "red");
  red.addAttachment(2, "border", "gold");
  blue.addAttachment(1, "surface", "blue");
  const definitions = new Map([[red.name, red], [blue.name, blue]]);
  class Model extends EventEmitter {
    slot = {color: {a: 0.4}};
    skeleton = {
      skin: null, resets: 0, data: {findSkin: name => definitions.get(name)},
      findSlot: () => this.slot,
      setSkin(next) { this.skin = next; },
      setSlotsToSetupPose: () => { this.skeleton.resets++; this.slot.color.a = 0.8; },
    };
    state = {apply() {}, update() {}, addListener() {}};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "choose#1": [{command: "skins set warm\\ red"}],
    "overlay#2": [{command: "skins add blue,blue 0"}],
    "remove#3": [{command: "skins remove blue"}],
    "bad#4": [{command: "skins set unknown,blue"}],
    "reset#5": [{command: "skins remove warm\\ red"}],
    "opacity#6": [{command: "slot_opacities lock border 0.25 0"}],
  };
  const model = await openTestSpine(Model, groups, {});
  const fire = name => model.spineWorkshop.playAreaMotion({motion: name}, "motion");
  fire("opacity#6");
  model.state.apply(model.skeleton);
  assert.equal(model.slot.color.a, 0.25);
  fire("choose#1");
  model.state.apply(model.skeleton);
  assert.equal(model.slot.color.a, 0.25);
  assert.equal(model.skeleton.skin, red);
  fire("overlay#2");
  assert.equal(model.skeleton.skin.attachments[1].surface, "blue");
  assert.equal(model.skeleton.skin.attachments[2].border, "gold");
  assert.equal(model.skeleton.resets, 1);
  fire("bad#4");
  assert.equal(model.skeleton.skin.attachments[1].surface, "blue");
  fire("remove#3");
  assert.equal(model.skeleton.skin, red);
  assert.equal(red.attachments[1].surface, "red");
  fire("reset#5");
  assert.equal(model.skeleton.skin, null);
  assert.equal(model.skeleton.resets, 3);
});

test("Spine action selection honors language and keeps prerequisites across automatic idle", async () => {
  const motions = [];
  let complete;
  class Model extends EventEmitter {
    entries = new Map();
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {apply() {}, update() {}, setEmptyAnimation() {}, getCurrent: track => this.entries.get(track),
      addListener: listener => { complete = listener.complete; },
      setAnimation: (trackIndex, name, loop) => {
        const entry = {trackIndex, loop};
        this.entries.set(trackIndex, entry);
        motions.push(name);
        return entry;
      }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const locale = {language: "zh-TW"};
  const groups = {
    idle: [{file: "idle", file_loop: true}],
    announce: [{name: "wrong", file: "simplified", language: "zhs"}, {name: "neutral", file: "neutral", weight: 999},
      {name: "native zh", file: "traditional", language: "zht"}],
    "follow#1": [{file: "follow", pre_mtn: "announce:native zh"}],
    "unrelated#2": [{file: "unrelated"}],
    "episode#3": [{file: "episode", name: "chapter", next_mtn: "chapter#4"}],
    "chapter#4": [{file: "chapter", pre_mtn: "episode#3:chapter"}],
  };
  const timers = {scheduleTicks() {}};
  const model = await openTestSpine(Model, groups, timers, [], locale);
  const fire = name => model.spineWorkshop.playAreaMotion({motion: name}, "motion");
  model.spineWorkshop.start();
  assert.equal(fire("follow#1"), false);
  assert.equal(fire("announce:wrong"), false);
  assert.equal(fire("announce"), true);
  complete(model.entries.get(0));
  await Promise.resolve();
  assert.deepEqual(motions, ["idle", "traditional", "idle"]);
  assert.equal(fire("follow#1"), true);
  assert.equal(fire("unrelated#2"), true);
  assert.equal(fire("follow#1"), false);
  locale.language = "ja-JP";
  assert.equal(fire("announce"), true);
  assert.equal(motions.at(-1), "neutral");
  assert.equal(fire("chapter#4"), false);
  assert.equal(fire("episode#3"), true);
  assert.equal(motions.at(-1), "episode");
  complete(model.entries.get(3));
  await Promise.resolve();
  assert.equal(motions.at(-1), "chapter");
});

test("Spine stopping a sound releases only that channel's action and ignores a late decode", async () => {
  const played = [], operations = [], decoded = new Map();
  class Model extends EventEmitter {
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {apply() {}, update() {}, addListener() {}, getCurrent() {},
      setAnimation(_track, name) { played.push(name); return {}; }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "voiceA#1": [{sound: "a", sound_channel: 0, next_mtn: "doneA#3"}],
    "voiceB#2": [{sound: "b", sound_channel: 1, next_mtn: "doneB#4"}],
    "doneA#3": [{file: "doneA"}], "doneB#4": [{file: "doneB"}],
    "stop#5": [{command: "stop_sound 1; mute_sound 0; unmute_sound 0; hide_text; stop_sound 5"}],
    "stop-all#6": [{command: "stop_all_sounds"}],
  };
  const audio = {
    play: action => new Promise(resolve => { decoded.set(action.channel, resolve); }),
    stop: channel => operations.push(["stop", channel]),
    mute: (channel, muted) => operations.push(["mute", channel, muted]),
    hideText: () => operations.push(["hide"]),
  };
  const model = await openTestSpine(Model, groups, {}, [], undefined, {resources: {a: "one.wav", b: "two.wav"}, audio});
  const fire = motion => model.spineWorkshop.playAreaMotion({motion}, "motion");
  fire("voiceA#1");
  fire("voiceB#2");
  fire("stop#5");
  await Promise.resolve();
  assert.deepEqual(played, ["doneB"]);
  assert.deepEqual(operations, [["stop", 1], ["mute", 0, true], ["mute", 0, false], ["hide"]]);
  decoded.get(1)(60_000);
  fire("stop-all#6");
  await Promise.resolve();
  assert.deepEqual(played, ["doneB", "doneA"]);
  assert.deepEqual(operations.at(-1), ["stop", undefined]);
  decoded.get(0)(60_000);
  await Promise.resolve();
  assert.deepEqual(played, ["doneB", "doneA"]);
});

test("Spine slot opacity commands set absolute values and release slots without resetting their pose", async () => {
  class Model extends EventEmitter {
    slots = new Map(["left", "right", "face", "badge"].map(name => [name, {color: {a: 0.8}}]));
    skeleton = {data: {findAnimation() {}}, findSlot: name => this.slots.get(name)};
    state = {update() {}, addListener() {}, getCurrent() {},
      apply: () => { this.slots.get("right").color.a = 0.8; }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "fade#1": [{command: "slot_opacities lock left,right 0.2"}],
    "once#2": [{command: "slot_opacities set left,right 0.5 200"}],
    "pair#3": [{command: "slots lock right,face 0.5 0"}],
    "unlock#4": [{command: "slot_opacities unlock right,face"}],
    "single#5": [{command: "slot_opacities lock face,badge 0 0"}],
    "reset#6": [{command: "slots unlock"}],
    "unknown#7": [{command: "slot_opacities lock trim 1 0"}],
  };
  const model = await openTestSpine(Model, groups, {}, [], undefined,
    {controllers: {slot_opacity: {items: [
      {name: "trim", ids: ["left", "right"]}, {name: "preset", ids: ["badge"], value: 0.6},
    ]}}});
  const fire = motion => assert.equal(model.spineWorkshop.playAreaMotion({motion}, "motion"), true);
  const frame = (seconds, values) => {
    model.state.update(seconds);
    model.state.apply(model.skeleton);
    assert.deepEqual([...model.slots.values()].map(slot => Math.round(slot.color.a * 100)), values);
  };
  fire("fade#1");
  frame(0.15, [50, 50, 80, 60]);
  frame(0.15, [20, 20, 80, 60]);
  fire("once#2");
  frame(0.1, [35, 35, 80, 60]);
  frame(0.1, [50, 50, 80, 60]);
  frame(0.016, [50, 80, 80, 60]);
  fire("pair#3");
  frame(0, [50, 50, 50, 60]);
  fire("unlock#4");
  frame(0, [50, 80, 50, 60]);
  fire("single#5");
  frame(0, [50, 80, 0, 0]);
  fire("reset#6");
  frame(0.15, [50, 80, 0, 30]);
  frame(0.15, [50, 80, 0, 60]);
  fire("unknown#7");
  frame(0, [50, 80, 0, 60]);
});

test("Spine with authored actions starts only the declared idle tracks", async () => {
  class Model extends EventEmitter {
    tracks = new Map();
    skeletalAnimations = [{name: "first-in-skeleton"}, {name: "authored-idle"}, {name: "manual"}];
    skeleton = {data: {animations: this.skeletalAnimations, findAnimation: name => this.skeletalAnimations.find(item => item.name === name)}};
    state = {apply() {}, update() {}, addListener() {}, getCurrent: track => this.tracks.get(track),
      setAnimation: (track, name) => {
        const entry = {animation: this.skeleton.data.findAnimation(name)};
        this.tracks.set(track, entry);
        return entry;
      }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const timers = {scheduleTicks() {}, cancelTicks() {}, scheduleIdle() {}, cancelIdle() {}};
  const manual = await openTestSpine(Model, {tap: [{file: "manual"}]}, timers);
  manual.spineWorkshop.start();
  assert.deepEqual([...manual.tracks.keys()], []);
  assert.equal(manual.spineWorkshop.playAreaMotion({motion: "tap"}, "motion"), true);
  assert.equal(manual.tracks.get(0).animation.name, "manual");

  const layered = await openTestSpine(Model, {"idle#2": [{file: "authored-idle"}]}, timers);
  layered.spineWorkshop.start();
  assert.deepEqual([...layered.tracks.keys()], [2]);
  assert.equal(layered.tracks.get(2).animation.name, "authored-idle");

  const preview = await openTestSpine(Model, {}, timers);
  preview.spineWorkshop.start();
  assert.equal(preview.tracks.get(0).animation.name, "first-in-skeleton");
});

test("Spine slot colors resolve RGB presets and preserve alpha and unrelated slots", async () => {
  class Model extends EventEmitter {
    slots = new Map(["face", "ship", "badge"].map(name => [name, {color: {r: 0.5, g: 0.75, b: 0.25, a: 0.5}}]));
    skeleton = {data: {findAnimation() {}}, findSlot: name => this.slots.get(name)};
    state = {update() {}, addListener() {}, getCurrent() {},
      apply: () => { Object.assign(this.slots.get("badge").color, {r: 0.5, g: 0.75, b: 0.25}); }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "red#1": [{command: "slot_colors lock face,ship,badge 16711680 600; slot_opacities lock face 0.3 0"}],
    "ship#2": [{command: "slot_colors unlock ship"}],
    "white#3": [{command: "slot_colors set face,badge -1"}],
    "hex#4": [{command: "slot_colors lock face 0xFF0000"}],
    "release#5": [{command: "slot_colors unlock"}],
  };
  const model = await openTestSpine(Model, groups, {}, [], undefined, {controllers: {slot_color: {items: [
    {name: "Paint", text: "Ship color", ids: ["ship"], value: 65280,
      key_values: [{key: "Red", value: 16711680}, {key: "Green", value: 65280}, {key: "Blue", value: 255}]},
    {name: "Hidden badge", ids: ["badge"], hidden: true, value: 8405056},
    {name: "Missing slot", ids: ["not present"], value: 0},
  ]}}});
  const render = () => model.state.apply(model.skeleton);
  const fire = motion => {
    assert.equal(model.spineWorkshop.playAreaMotion({motion}, "motion"), true);
    render();
  };
  const color = id => Object.values(model.slots.get(id).color);
  const [paint] = model.spineWorkshop.colorControls;
  assert.equal(model.spineWorkshop.colorControls.length, 1);
  assert.equal(paint.label, "Ship color");
  assert.equal(paint.chosen, 1);
  render();
  assert.deepEqual(color("ship"), [0, 1, 0, 0.5]);
  fire("red#1");
  assert.deepEqual(color("face"), [1, 0, 0, 0.3]);
  assert.deepEqual(color("ship"), [1, 0, 0, 0.5]);
  assert.deepEqual(color("badge"), [1, 0, 0, 0.5]);
  paint.select(2);
  paint.select(-1);
  assert.equal(paint.chosen, 2);
  render();
  assert.deepEqual(color("ship"), [1, 0, 0, 0.5]);
  fire("ship#2");
  assert.deepEqual(color("ship"), [0, 0, 1, 0.5]);
  assert.deepEqual(color("face"), [1, 0, 0, 0.3]);
  fire("white#3");
  assert.deepEqual(color("face"), [1, 1, 1, 0.3]);
  assert.deepEqual(color("badge"), [1, 1, 1, 0.5]);
  render();
  assert.deepEqual(color("badge"), [128 / 255, 64 / 255, 64 / 255, 0.5]);
  fire("hex#4");
  fire("release#5");
  assert.deepEqual(color("face"), [1, 1, 1, 0.3]);

  const free = await openTestSpine(Model, {}, {}, [], undefined, {controllers: {slot_color: {items: [
    {name: "Color", ids: ["face"], value: 0xffffff},
  ]}}});
  const [picker] = free.spineWorkshop.colorControls;
  picker.setColor(0xab1234);
  picker.setColor(0x1000000);
  assert.equal(picker.value, 0xab1234);
  assert.deepEqual(Object.values(free.slots.get("face").color), [0xab / 255, 0x12 / 255, 0x34 / 255, 0.5]);
});

test("Spine manual opacity applies to every slot in the item and respects native locks", async () => {
  class Model extends EventEmitter {
    slots = new Map(["left", "right", "face"].map(name => [name, {color: {r: 0.75, g: 0.25, b: 0.5, a: 1}}]));
    skeleton = {data: {findAnimation() {}}, findSlot: name => this.slots.get(name)};
    state = {update() {}, apply() {}, addListener() {}, getCurrent() {}};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "lock#1": [{command: "slot_opacities lock left,right 0.2 0"}],
    "unlock#2": [{command: "slot_opacities unlock left,right"}],
  };
  const model = await openTestSpine(Model, groups, {}, [], undefined, {controllers: {slot_opacity: {items: [
    {name: "Group", text: "Accessory", ids: ["left", "right"], value: 1},
    {name: "Hidden", ids: ["face"], value: 0.7, hidden: true},
    {name: "Unknown", ids: ["not present"], value: 1},
  ]}}});
  const controls = model.spineWorkshop.opacityControls;
  assert.equal(controls.length, 1);
  const [control] = controls;
  assert.equal(control.label, "Accessory");
  assert.equal(control.value, 1);
  const frame = (seconds, expected) => {
    model.state.update(seconds);
    model.state.apply(model.skeleton);
    assert.deepEqual([...model.slots.values()].map(slot => Math.round(slot.color.a * 100)), expected);
  };
  const fire = motion => assert.equal(model.spineWorkshop.playAreaMotion({motion}, "motion"), true);
  control.setOpacity(0);
  frame(0, [0, 0, 70]);
  fire("lock#1");
  frame(0, [20, 20, 70]);
  control.setOpacity(0.8);
  frame(0, [20, 20, 70]);
  fire("unlock#2");
  frame(0.15, [50, 50, 70]);
  control.setOpacity(0.45);
  frame(0.25, [45, 45, 70]);
  assert.deepEqual(Object.values(model.slots.get("left").color).slice(0, 3), [0.75, 0.25, 0.5]);
});

test("Spine dispatches addressed motions locally and passes the scene hop limit across models", async () => {
  const played = [], routed = [];
  class Model extends EventEmitter {
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {apply() {}, update() {}, addListener() {}, getCurrent() {},
      setAnimation(_track, name) { played.push(name); return {}; }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {local: [{command: "start_mtn actor\\ one response#3"}],
    incoming: [{command: "start_mtn other proposed#1; start_mtn actor\\ one response#3"}],
    "response#3": [{file: "response"}]};
  const timers = {cancelTicks() {}, cancelIdle() {}};
  const model = await openTestSpine(Model, groups, timers, [], undefined,
    {id: "actor one", routeMotion: call => routed.push(call)});
  const player = model.spineWorkshop;
  assert.deepEqual(Array.from(player.motionIds()), ["actor one"]);
  assert.equal(player.playAreaMotion({motion: "local"}, "motion"), true);
  assert.deepEqual(played, ["response"]);
  assert.equal(routed.length, 0);
  assert.equal(player.sceneMotion({modelId: "other", group: "incoming", left: 8, hops: 7}), false);
  assert.equal(player.sceneMotion({modelId: "actor one", group: "incoming", left: 8, hops: 7}), true);
  assert.deepEqual({...routed[0]}, {modelId: "other", group: "proposed#1", left: 6, hops: 8});
  assert.equal(player.sceneMotion({modelId: "actor one", group: "incoming", left: 8, hops: 8}), true);
  assert.equal(routed.length, 1);
  assert.deepEqual(played, ["response", "response", "response"]);
  model.emit("destroyed");
  assert.equal(player.sceneMotion({modelId: "actor one", group: "incoming", left: 8, hops: 7}), false);
});

test("Spine restores float variables and applies only the selected event's operations", async () => {
  const writes = [];
  class Model extends EventEmitter {
    tracks = [];
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {tracks: this.tracks, apply() {}, update() {}, addListener() {},
      getCurrent: track => this.tracks[track],
      setAnimation: (track, name) => this.tracks[track] = {animation: {name}}};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const rule = (name, code) => ({name, code});
  const groups = {
    "init#1": [{var_floats: [rule("mode", "init 0")], priority: 9}],
    "toggle#2": [
      {file: "first", name: "first", priority: 9, var_floats: [rule("mode", "equal 0"), rule("mode", "assign 1")]},
      {file: "second", name: "second", priority: 9, var_floats: [rule("mode", "equal 1"), rule("mode", "assign 0")]},
    ],
    "only#3": [{var_floats: [rule("count", "add 1.25"), rule("count", "round 1")], priority: 9}],
  };
  const variableStorage = {saved: {"": {mode: 1}}, update(scope, changes) { writes.push([scope, {...changes}]); }};
  const model = await openTestSpine(Model, groups, {cancelTicks() {}, cancelIdle() {}}, [], undefined, {variableStorage});
  const fire = motion => model.spineWorkshop.playAreaMotion({motion}, "motion");
  assert.equal(fire("init#1"), true);
  assert.equal(fire("toggle#2:first"), false);
  assert.equal(fire("toggle#2"), true);
  assert.equal(model.tracks[2].animation.name, "second");
  assert.equal(fire("toggle#2"), true);
  assert.equal(model.tracks[2].animation.name, "first");
  assert.equal(fire("only#3"), true);
  assert.equal(model.tracks[3], undefined);
  assert.deepEqual(writes, [["", {mode: 0}], ["", {mode: 1}], ["", {count: 1.3}]]);
  model.emit("destroyed");
});

test("Spine scheduled events respect the same calendar window for direct and due-group selection", async () => {
  let now = new Date(2026, 11, 31, 23, 57, 59).getTime();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class Model extends EventEmitter {
    tracks = [];
    skeleton = {data: {animations: [], findAnimation: name => ({name})}};
    state = {tracks: this.tracks, apply() {}, update() {}, addListener() {},
      getCurrent: track => this.tracks[track],
      setAnimation: (track, name) => this.tracks[track] = {animation: {name}}};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const restriction = {month: 12, day: 31, hour: 23, minute: 58, sustain: 4};
  const scheduled = {name: "special", file: "alternate", time_limit: restriction, priority: 9};
  const ordinary = {name: "regular", file: "default", ignorable: true, priority: 9, weight: 999};
  let chooseDue;
  let sample = .25;
  const timers = {scheduleTicks(_events, _canPlay, fire) {chooseDue = fire;}, cancelTicks() {}, cancelIdle() {}};
  const model = await openTestSpine(Model, {
    "tap#2": [scheduled, ordinary], "tap#3": [ordinary, scheduled],
    tick: [scheduled], tick2: [ordinary], tick_3: [ordinary, scheduled],
    tick_4: [{file: "disabled", enabled: false, weight: 999}],
  }, timers, [], undefined, {clock: Clock, random: () => sample});
  const fire = motion => model.spineWorkshop.playAreaMotion({motion}, "motion");
  const track = index => model.tracks[index]?.animation.name;
  model.spineWorkshop.start();
  assert.equal(fire("tap#2:special"), false);
  assert.equal(fire("tap#2"), true);
  assert.equal(track(2), "default");
  chooseDue(["tick", "tick_4", "tick2"]);
  assert.equal(track(0), "default");
  now = new Date(2026, 11, 31, 23, 58, 0).getTime();
  assert.equal(fire("tap#2"), true);
  assert.equal(track(2), "alternate");
  assert.equal(fire("tap#3"), true);
  assert.equal(track(3), "default");
  assert.equal(fire("tap#3:special"), true);
  assert.equal(track(3), "alternate");
  chooseDue(["tick", "tick2"]);
  assert.equal(track(0), "alternate");
  chooseDue(["tick_3"]);
  assert.equal(track(0), "default");
  sample = .75;
  chooseDue(["tick", "tick2"]);
  assert.equal(track(0), "default");
  sample = .9995;
  chooseDue(["tick_3"]);
  assert.equal(track(0), "alternate");
  now = new Date(2027, 0, 1, 0, 1, 59).getTime();
  assert.equal(fire("tap#2:special"), true);
  now = new Date(2027, 0, 1, 0, 2).getTime();
  assert.equal(fire("tap#2:special"), false);
  chooseDue(["tick", "tick2"]);
  assert.equal(track(0), "default");
  model.emit("destroyed");
});

test("Spine intimacy applies active and inactive minutes, a local-day cap, and a paused display animation", async () => {
  const minute = 60_000;
  const midnight = new Date(2026, 0, 2).getTime();
  let now = midnight - minute;
  class Clock extends Date { static now() { return now; } }
  class Model extends EventEmitter {
    tracks = [];
    skeleton = {data: {animations: [], findAnimation: name => ({name})}};
    state = {tracks: this.tracks, apply() {}, update() {}, addListener() {},
      getCurrent: track => this.tracks[track],
      setAnimation: (track, name) => this.tracks[track] = {animation: {name}, animationStart: 0, animationEnd: 2, setAnimationLast() {}}};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "gift#1": [{intimacy: {bonus: 5}, priority: 9}],
    "cost#2": [{intimacy: {bonus: -2}, priority: 9}],
    "require#3": [{intimacy: {min: 12, max: 14, equal: -2147483648}, file: "happy", priority: 9}],
  };
  const controller = {enabled: true, init_value: 1, min_value: 0, max_value: 20,
    bonus_active: 2, bonus_inactive: -2, bonus_limit: 3, items: [{id: "meter", min: .2, max: .8}]};
  let saved = {value: 12, time: midnight - 3 * minute, day: midnight - 24 * 60 * minute, gained: 2};
  const variableStorage = {saved: {"$spine-intimacy": saved}, update(scope, changes) { assert.equal(scope, "$spine-intimacy"); saved = {...changes}; }};
  const model = await openTestSpine(Model, groups, {scheduleTicks() {}, cancelTicks() {}, cancelIdle() {}}, [], undefined,
    {variableStorage, controllers: {intimacy_system: controller}, clock: Clock});
  const fire = motion => model.spineWorkshop.playAreaMotion({motion}, "motion");
  try {
    model.spineWorkshop.start();
    assert.equal(saved.value, 8);
    assert.equal(model.tracks[32].timeScale, 0);
    assert.equal(fire("require#3"), false);
    fire("gift#1");
    assert.equal(saved.value, 9);
    now += 2 * minute;
    assert.equal(fire("require#3"), true);
    assert.equal(model.tracks[3].animation.name, "happy");
    assert.equal(saved.value, 12);
    assert.equal(saved.gained, 3);
    assert.equal(saved.day, midnight);
    assert(Math.abs(model.tracks[32].trackTime / 2 - .56) < .0001);
    fire("cost#2");
    fire("gift#1");
    assert.equal(saved.value, 10);
    assert.equal(fire("require#3"), false);
  } finally {
    model.emit("destroyed");
  }
});

test("Spine presents silent text and routes dialogue choices while discarding replaced and hidden messages", async () => {
  const played = [], captions = [], pages = [];
  class Model extends EventEmitter {
    skeleton = {data: {findAnimation: name => ({name})}};
    state = {apply() {}, update() {}, addListener() {}, getCurrent() {},
      setAnimation(_track, name) { played.push(name); return {}; }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const audio = {
    caption(text, duration) { captions.push([text, duration]); },
    dialogue(page, choose) {
      const shown = {page, choose, closed: false};
      pages.push(shown);
      return () => { shown.closed = true; };
    },
  };
  const groups = {
    "caption#1": [{text: "silent", text_duration: 240, priority: 9}],
    "late#1": [{text: "late", text_delay: 35, priority: 9}],
    "clear#2": [{command: "hide_text", priority: 9}],
    "menu#1": [{text: "question", priority: 9, choices: [
      {text: "first", next_mtn: "answer#3:a"}, {text: "second", group: "answer#3", motion: "b"},
      {text: "invalid", next_mtn: "answer#3:c"},
    ]}],
    "answer#3": [{name: "a", file: "first"}, {name: "b", file: "second"}],
  };
  const model = await openTestSpine(Model, groups, {cancelTicks() {}, cancelIdle() {}}, [], undefined, {audio});
  const fire = motion => model.spineWorkshop.playAreaMotion({motion}, "motion");
  const settle = (ms = 1) => new Promise(resolve => setTimeout(resolve, ms));
  assert.equal(fire("caption#1"), true);
  await settle();
  assert.deepEqual(captions, [["silent", 240]]);
  fire("late#1");
  fire("clear#2");
  fire("menu#1");
  await settle();
  assert.deepEqual(Array.from(pages[0].page.buttons, item => item.label), ["first", "second"]);
  fire("menu#1");
  await settle();
  assert.equal(pages[0].closed, true);
  pages[0].choose("answer#3:a");
  pages[1].choose("answer#3:b");
  assert.deepEqual(played, ["second"]);
  assert.equal(pages[1].closed, true);
  fire("late#1");
  model.emit("destroyed");
  await settle(45);
  assert.deepEqual(captions, [["silent", 240]]);
});

test("Spine blends layered clips, uses same-clip fade, and holds the final pose until replaced", async () => {
  const clip = {name: "layered"};
  let complete;
  class Model extends EventEmitter {
    entries = new Map();
    skeleton = {data: {findAnimation: () => clip}};
    state = {apply() {}, update() {}, getCurrent: track => this.entries.get(track),
      addListener: events => { complete = events.complete; },
      clearTrack: track => this.entries.delete(track),
      setAnimation: (trackIndex, _name, loop) => {
        const entry = {trackIndex, animation: clip, loop, mixBlend: 2};
        this.entries.set(trackIndex, entry);
        return entry;
      }};
    update() {}
    getLocalBounds() { return {clone: () => ({width: 10, height: 10})}; }
  }
  const groups = {
    "default#1": [{file: "layered", blend_weight: 0.8, priority: 9}],
    "layered#2": [{file: "layered", blend_mode: 1, blend_weight: 0.5, fade_in: 400, fade_in_loop: 120, priority: 9}],
    "stop#3": [{command: "stop_mtn 2"}],
  };
  const model = await openTestSpine(Model, groups, {});
  const fire = motion => model.spineWorkshop.playAreaMotion({motion}, "motion");
  fire("default#1");
  assert.equal(model.entries.get(1).mixBlend, 2);
  fire("layered#2");
  assert.equal(model.entries.get(2).mixBlend, 3);
  assert.equal(model.entries.get(2).alpha, 0.5);
  assert.equal(model.entries.get(2).mixDuration, 0.4);
  fire("layered#2");
  const last = model.entries.get(2);
  assert.equal(last.mixDuration, 0.12);
  complete(last);
  await Promise.resolve();
  assert.equal(model.entries.get(2), last);
  fire("stop#3");
  assert.equal(model.entries.has(2), false);
  assert.equal(model.entries.has(1), true);
});

const browser = {
  window: {}, performance, setTimeout, clearTimeout, queueMicrotask, URL,
  location: { href: "https://test.invalid/role/" }, innerWidth: 800, innerHeight: 600,
};
const menu = {
  style: {}, hidden: true, offsetWidth: 160, offsetHeight: 180, replaceChildren() {},
};
browser.document = { getElementById: () => menu };
browser.PIXI = { live2d: { MotionPriority: { IDLE: 1, FORCE: 3 } } };
class Manager extends EventEmitter {
  groups = { idle: "Idle" };
  definitions = {};
  state = {};
  events = [];
  async loadMotion() { return { motions: [] }; }
  async startMotion(group) {
    this.state.currentGroup = group;
    this.playing = true;
    this.events.push(group);
    this.emit("motionStart", group);
    return true;
  }
  finish() {
    this.playing = false;
    this.emit("motionFinish");
  }
  stopAllMotions() { this.finish(); this.state.currentGroup = undefined; }
  update() {}
  destroy() { this.emit("destroy"); }
}

function model() {
  const internalModel = new EventEmitter();
  internalModel.motionManager = new Manager();
  internalModel.coreModel = { getParamCount: () => 0, getParamIndex: () => -1 };
  return {
    internalModel, anchor: { copyFrom() {} }, scale: { set() {} }, position: { set() {} }, rotation: 0,
    destroy() { this.destroyed = true; internalModel.motionManager.destroy(); },
  };
}

const fsRoot = path.join(__dirname, "../panel/web");
vm.createContext(browser);
for (const name of ["viewer-interaction", "viewer-parameters", "viewer-runtime", "viewer-player"]) {
  vm.runInContext(fs.readFileSync(path.join(fsRoot, name + ".js"), "utf8"), browser);
}
const { viewerRuntime, viewerPlayer, viewerInteraction } = browser.window;

test("Cubism event parameters read the last composed frame after the SDK restores the base pose", async () => {
  for (const modern of [false, true]) {
    const target = model();
    const { coreModel: core } = target.internalModel;
    let value = 0;
    if (modern) {
      Object.assign(core, {
        getParameterCount: () => 1, getParameterIndex: id => id === "sample" ? 0 : -1,
        getParameterMinimumValue: () => 0, getParameterMaximumValue: () => 1,
        getParameterValueByIndex: () => value,
      });
    } else {
      Object.assign(core, {
        getParamCount: () => 1, getParamIndex: id => id === "sample" ? 0 : -1,
        getParamMin: () => 0, getParamMax: () => 1, getParamFloat: () => value,
      });
    }
    const groups = { Test: [{ VarFloats: [
      { Name: "@sample", Code: "greater 0.5", Type: 1 },
      { Name: "result", Code: "assign @sample", Type: 2 },
    ] }] };
    browser.fetch = async () => ({ ok: true, json: async () => ({
      root: "root", initial: "root", models: { root: { id: "sample-model", modern, groups, resources: {},
        model: modern ? { Moc: "sample.moc3", Textures: ["sample.png"] } : { model: "sample.moc", textures: ["sample.png"] } } },
    }) });
    const graph = await viewerInteraction.load("viewer.json");
    const packed = await graph.prepare("root");
    const errors = [];
    const player = viewerPlayer.create(target, packed, graph, {
      current: () => true, playing: () => true, error: error => errors.push(error),
    });
    try {
      assert.deepEqual([...packed.parameterOperands], ["sample"]);
      assert.equal(player.trigger("Test"), false);
      value = .75;
      target.internalModel.emit("beforeModelUpdate");
      value = 0;
      assert.equal(player.trigger("Test"), true);
      await tick();
      assert.equal(graph.variables.get("result"), .75);
      value = .25;
      target.internalModel.emit("beforeModelUpdate");
      value = .75;
      assert.equal(player.trigger("Test"), false);
      assert.deepEqual(errors, []);
    } finally {
      player.stop();
      target.destroy();
    }
  }
});

test("Workshop atlas sampling respects GPU limits and WebGL mipmap support", () => {
  const { PIXI } = browser;
  PIXI.SCALE_MODES = { LINEAR: 1 };
  PIXI.MIPMAP_MODES = { POW2: 1, ON: 2 };
  const style = [];
  const baseTexture = { anisotropicLevel: 0, dirtyStyleId: 0, setStyle: (...args) => style.push(args) };
  const legacyDraw = { maxAnisotropy: 0 };
  const target = { textures: [{ baseTexture }], internalModel: { coreModel: { drawParamWebGL: legacyDraw } } };
  const context = { webGLVersion: 1, extensions: { anisotropicFiltering: { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 10 } } };
  const renderer = { context, gl: { getParameter: key => { assert.equal(key, 10); return 4; } } };
  viewerRuntime.setModelTextureFiltering(target, renderer, undefined);
  assert.deepEqual(style, []);
  assert.equal(legacyDraw.maxAnisotropy, 0);
  viewerRuntime.setModelTextureFiltering(target, renderer, 9);
  assert.deepEqual(style.pop(), [1, 1]);
  assert.equal(baseTexture.anisotropicLevel, 4);
  legacyDraw.maxAnisotropy = 16;
  assert.equal(legacyDraw.maxAnisotropy, 4);
  assert.equal(baseTexture.dirtyStyleId, 1);
  viewerRuntime.setModelTextureFiltering(target, renderer, 9);
  assert.equal(baseTexture.dirtyStyleId, 1);
  context.webGLVersion = 2;
  delete context.extensions.anisotropicFiltering;
  viewerRuntime.setModelTextureFiltering(target, renderer, 9);
  assert.deepEqual(style.pop(), [1, 2]);
  assert.equal(baseTexture.anisotropicLevel, 0);
});

test("Workshop texture replacements and shared atlases use the same author-specific cache key", async () => {
  const modern = options => ({
    id: "atlas-model", modern: true, options,
    model: { Moc: "original.moc3", Textures: ["shared.png"] },
    groups: { Swap: [{ Command: "replace_tex 0 replacement.png" }] },
    resources: { "replacement.png": "replacement.png" },
  });
  const descriptor = { root: "root", initial: "root", models: {
    root: modern({ AnisoLevel: 9 }),
    invalid: modern({ AnisoLevel: 10 }),
    legacy: { id: "legacy-atlas", modern: false, nativeOptions: { aniso_level: 3 },
      model: { model: "original.moc", textures: ["shared.png"] }, groups: {}, resources: {} },
  } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const root = await graph.prepare("root");
  const invalid = await graph.prepare("invalid");
  const legacy = await graph.prepare("legacy");
  assert.equal(root.textureAnisotropy, 9);
  assert.equal(invalid.textureAnisotropy, undefined);
  assert.equal(legacy.textureAnisotropy, 3);
  assert.equal(new URL(root.metadata.FileReferences.Textures[0]).searchParams.get("aniso"), "9");
  assert.equal(new URL(root.metadata.FileReferences.Moc).search, "");
  assert.equal(new URL(invalid.metadata.FileReferences.Textures[0]).search, "");
  assert.equal(new URL(legacy.metadata.textures[0]).searchParams.get("aniso"), "3");
  const choice = root.menuChoice(root.key, "Swap", {
    variables: new Map(), previous: new Map(), motionEnabled: new Map(),
  }).find(step => step.texture);
  assert.equal(new URL(choice.texture).searchParams.get("aniso"), "9");
});

test("workshop hit and drag selection respects mesh visibility and the authored exception", async () => {
  const area = (name, order, IgnoreVisibility = false) => ({
    Name: name, Id: name, Motion: name, Order: order, IgnoreVisibility,
  });
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "visibility", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] }, resources: {},
    areas: [area("front", 10), area("back", 5), area("transparentControl", 1, true)],
    dragParams: [{ Name: "dragFront", HitArea: "front", Id: "moveFront" },
      { Name: "dragControl", HitArea: "transparentControl", Id: "moveControl" }],
    groups: { front: [{ Text: "front" }], back: [{ Text: "back" }],
      transparentControl: [{ Text: "control" }] },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const target = model();
  target.hitTest = () => ["front", "back", "transparentControl"];
  const { internalModel: internal } = target;
  const { coreModel: core } = internal;
  internal.hitAreas = { front: { index: 0 }, back: { index: 1 }, transparentControl: { index: 2 } };
  internal.renderer = { getModelColor() {}, drawMesh() {} };
  const opacity = [1, 1, 0];
  core.getDrawableOpacity = index => opacity[index];
  core.getDrawableDynamicFlagIsVisible = index => opacity[index] > 0;
  core.getDrawableIndex = id => internal.hitAreas[id].index;
  core.getDrawableCount = () => opacity.length;
  const previousRoleTouch = browser.window.roleTouch;
  browser.window.roleTouch = { modelPoint: () => ({ x: 0, y: 0 }) };
  const mesh = viewerRuntime.meshOverrides(target);
  const hit = () => packed.hitName(packed.hit(target, 0, 0));
  const drags = () => Array.from(packed.dragAt(target, 0, 0), item => item.name);
  try {
    assert.equal(hit(), "front");
    assert.deepEqual(drags(), ["dragFront", "dragControl"]);
    mesh.command({ kind: "opacity", op: "set", id: "front", value: 0 });
    assert.equal(hit(), "back");
    assert.deepEqual(drags(), ["dragControl"]);
    assert.equal(core.getDrawableDynamicFlagIsVisible(0), false);
    assert.equal(hit(), "back");
    mesh.command({ kind: "opacity", op: "set", id: "front", value: 1 });
    assert.equal(hit(), "front");
    mesh.command({ kind: "opacity", op: "set", id: "front", value: 0 });
    opacity[1] = 0;
    assert.equal(hit(), "transparentControl");
    assert.equal(packed.hit(target, 0, 0, false, item => item.name !== "transparentControl"), undefined);
  } finally {
    browser.window.roleTouch = previousRoleTouch;
    target.destroy();
  }

  const legacy = model();
  const draw = { _$IP: 2, baseOpacity: 1, _$IS: [false] };
  const drawData = {
    getOpacity: (_context, data) => data === draw ? 1 : 0,
    draw(_parameters, context, drawContext) { return this.getOpacity(context, drawContext) * drawContext.baseOpacity; },
  };
  let partOpacity = 1;
  legacy.internalModel.drawDataCount = 1;
  Object.assign(legacy.internalModel.coreModel, {
    getModelContext: () => ({ _$8b: [draw] }),
    getDrawData: () => drawData,
    getDrawDataIndex: id => id === "legacy mesh" ? 0 : -1,
    getPartsOpacity: index => index === 2 ? partOpacity : 0,
  });
  viewerRuntime.meshOverrides(legacy, {opacity: {Items: [{Ids: ["legacy mesh"], Value: 0.5}]}});
  assert.equal(viewerRuntime.drawableVisible(legacy, 0), true);
  partOpacity = 0;
  assert.equal(viewerRuntime.drawableVisible(legacy, 0), false);
  partOpacity = 0.5;
  draw.baseOpacity = 0.5;
  assert.equal(drawData.draw({}, {}, draw), 0.25);
  legacy.destroy();
});

test("Cubism authored meshes apply packed RGB and keep mesh writes after unlock", () => {
  const target = model(), internal = target.internalModel, core = internal.coreModel;
  const opacities = [0.8, 0.5];
  core._model = {drawables: {parentPartIndices: [1, -1]}, parts: {opacities, parentIndices: [-1, 0]}};
  core.getDrawableCount = () => 2;
  core.getDrawableIndex = id => ["selected", "other"].indexOf(id);
  core.getDrawableOpacity = index => index === 0 ? 0.4 : 1;
  core.getDrawableDynamicFlagIsVisible = () => true;
  let masked = false;
  const renderer = internal.renderer = {
    getClippingContextBufferForMask: () => masked,
    getModelColor: () => ({R: .75, G: .5, B: .25, A: .8}),
    drawMesh() { return Object.values(this.getModelColor()); },
  };
  const mesh = viewerRuntime.meshOverrides(target, {
    opacity: {enabled: true, items: [{name: "Hidden", ids: ["selected", "unknown"], value: 0.6, hidden: true},
      {name: "Other", ids: ["other"], value: 1}]},
    color: {Enabled: true, Items: [{Name: "Tint", Ids: ["selected"], Value: -65536}, {Ids: ["other"], Value: 0, Enabled: false}]},
  });
  const sampleColor = index => { core.getDrawableOpacity(index); return renderer.drawMesh(); };
  assert.equal(core.getDrawableOpacity(0), 0.24);
  assert.deepEqual(sampleColor(0), [.75, 0, 0, .8]);
  assert.deepEqual(sampleColor(1), [.75, .5, .25, .8]);
  assert.equal(mesh.opacityControls.length, 1);
  mesh.opacityControls[0].setValue(.75);
  assert.equal(core.getDrawableOpacity(1), .75);
  assert.equal(mesh.colorControls[0].value, 0xff0000);
  mesh.colorControls[0].setColor(0x00ff00);
  assert.deepEqual(sampleColor(0), [0, .5, 0, .8]);
  masked = true;
  assert.deepEqual(sampleColor(0), [.75, .5, .25, .8]);
  masked = false;
  mesh.command({kind: "color", op: "lock", id: "selected", value: viewerRuntime.color("255")});
  mesh.command({kind: "opacity", op: "lock", id: "selected", value: 0});
  mesh.command({kind: "color", op: "unlock", id: "selected"});
  mesh.command({kind: "opacity", op: "unlock"});
  assert.equal(mesh.colorControls[0].value, 0x0000ff);
  assert.deepEqual(sampleColor(0), [0, 0, .25, .8]);
  assert.equal(viewerRuntime.drawableVisible(target, 0), false);
  mesh.command({kind: "opacity", op: "set", id: "selected", value: 1});
  assert.equal(core.getDrawableOpacity(0), .4);
  opacities[1] = 0;
  assert.equal(viewerRuntime.drawableVisible(target, 0), false);
  assert.equal(viewerRuntime.drawableVisible(target, 1), true);
  target.destroy();
});

test("Cubism mesh commands resolve native numeric references and preserve missing targets", () => {
  const state = {
    variables: new Map([["rgb", 65535.8], ["opacity", .35], ["zero", 0]]),
    readParameter: name => name === "Tint" ? -.7 : undefined,
  };
  const resolve = (kind, value) => viewerRuntime.resolveMesh({kind, op: "lock", id: "mesh", value}, state).value;
  assert.equal(resolve("opacity", "$opacity"), .35);
  assert.equal(resolve("opacity", "$zero"), 0);
  assert.equal(resolve("opacity", "$missing"), undefined);
  assert.equal(resolve("opacity", "@Missing"), undefined);
  assert.deepEqual(Array.from(resolve("color", "$rgb")), [0, 1, 1, 1]);
  assert.deepEqual(Array.from(resolve("color", "65535.8")), [0, 1, 1, 1]);
  assert.deepEqual(Array.from(resolve("color", "@Tint")), [0, 0, 0, 1]);
  assert.deepEqual(Array.from(resolve("color", "#ff00007f")), [1, 0, 0, 127 / 255]);
  assert.equal(resolve("color", "$missing"), undefined);
  assert.equal(resolve("color", "@Missing"), undefined);
});

test("Workshop placement projects modern and legacy model coordinates through the viewport", () => {
  const modern = { internalModel: { pixelsPerUnit: 100, originalWidth: 2000, originalHeight: 2400 } };
  const legacy = { internalModel: { originalWidth: 1000, originalHeight: 2000 } };
  const aegir = viewerRuntime.workshopPlacement({ options: { ScaleFactor: .1 } }, modern, 1000);
  assert.equal(aegir.scale, .5);
  assert.equal(aegir.x, 0);
  assert.equal(aegir.y, 0);

  const raised = viewerRuntime.workshopPlacement({ options: {
    scale_factor: .36, position_x: -1.2, position_y: 2.4,
  } }, legacy, 900);
  assert.equal(raised.scale, .18);
  assert.equal(raised.x, -60);
  assert.equal(raised.y, -120);

  const offsetOnly = viewerRuntime.workshopPlacement({ options: { PositionY: 3, ScaleFactor: -1 } }, modern, 900);
  assert.equal(offsetOnly.scale, undefined);
  assert.equal(offsetOnly.y, -150);
  assert.equal(viewerRuntime.workshopPlacement({ options: { ScaleFactor: "invalid", PositionX: Infinity } }, modern, 900), undefined);
});

test("Workshop child placement uses its own SDK scale and follows the parent's pivot and rotation", () => {
  const point = (x = 0, y = 0) => ({
    x, y, set(nextX, nextY = nextX) { this.x = nextX; this.y = nextY; },
  });
  const parent = {
    x: 450, y: 500, rotation: Math.PI / 2,
    internalModel: { originalWidth: 1000, originalHeight: 2000, width: 1000, height: 2000 },
    scale: point(-.18, .18), anchor: point(.5, 1),
  };
  const child = {
    internalModel: { pixelsPerUnit: 350, originalWidth: 1400, originalHeight: 2100 },
    scale: point(), position: point(), anchor: point(),
  };
  const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  viewerRuntime.positionWorkshopChild(parent, { scale_factor: .36, position_y: 2.4 }, child,
    { ScaleFactor: .45, PositionX: 1.2, PositionY: 3.6 });
  close(child.scale.x, -900 / 700 * .45);
  close(child.scale.y, 900 / 700 * .45);
  close(child.position.x, 690);
  close(child.position.y, 440);
  assert.equal(child.rotation, parent.rotation);
  assert.equal(child.anchor.y, .5);

  parent.rotation = 0;
  parent.anchor.set(.5);
  parent.scale.set(.36);
  viewerRuntime.positionWorkshopChild(parent, { scale_factor: .36 }, child, { Scale: .5 });
  close(child.scale.x, .18);
  close(child.position.x, parent.x);
  close(child.position.y, parent.y);
});

const motion = name => ({ motion: name, layer: 0, priority: 2 });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("native Cubism trigger items apply their direction when crossing a threshold", async () => {
  for (const modern of [true, false]) {
    const target = model();
    const config = modern ? { ParamTrigger: { Enabled: true, Items: [{ Id: "Angle", Items: [
      { Value: 0, Direction: 0, Motion: "Forward" },
      { Value: 0, Direction: 1, Motion: "Reverse" },
      { Value: 0, Direction: 2, Motion: "Both" },
    ] }] } } : { param_trigger: { enabled: true, items: [{ id: "Angle", items: [
      { value: 0, direction: 0, motion: "Forward" },
      { value: 0, direction: 1, motion: "Reverse" },
      { value: 0, direction: 2, motion: "Both" },
    ] }] } };
    const events = [];
    let angle = -1;
    viewerRuntime.triggers(target, {}, { state: { readParameter: () => angle } }, config, () => true,
      group => events.push(group));
    for (const sample of [0, 0, 1, 0, 0, -1]) {
      angle = sample;
      target.internalModel.emit("beforeModelUpdate");
      await tick();
    }
    assert.deepEqual(events, ["Forward", "Both", "Reverse", "Both"]);
  }
});

test("area triggers detect an overlap that lasts for one rendered frame", async () => {
  const target = model();
  const areas = {
    target: { name: "target", box: [0, 0, 10, 10] },
    moving: { name: "moving", id: "moving" },
  };
  let x = 14;
  target.internalModel.hitAreas = { moving: { index: 0 } };
  target.internalModel.getDrawableBounds = () => ({ x, y: 0, width: 4, height: 4 });
  const events = [];
  viewerRuntime.triggers(target, { area: name => areas[name] }, { canHit: () => true }, {
    AreaTrigger: { Items: [{
      TargetArea: "target", TriggerAreas: ["moving"], EnterMtn: "Enter", ExitMtn: "Exit",
    }] },
  }, () => true, group => events.push(group));
  for (const sample of [14, 6, 14, 14]) {
    x = sample;
    target.internalModel.emit("beforeModelUpdate");
  }
  await tick();
  assert.deepEqual(events, ["Enter", "Exit"]);
});

test("area triggers track each source and resume its saved overlap after enabling", async () => {
  const target = model();
  const areas = {
    target: { name: "target", box: [0, 0, 10, 10] },
    first: { name: "first", id: "first" },
    second: { name: "second", id: "second" },
  };
  const positions = [1, 4];
  target.internalModel.hitAreas = {};
  target.internalModel.coreModel.getDrawDataIndex = id => Object.keys(areas).indexOf(id) - 1;
  target.internalModel.drawDataCount = positions.length;
  target.internalModel.getDrawableBounds = index => ({ x: positions[index], y: 0, width: 3, height: 3 });
  const events = [];
  const disabled = new Set();
  viewerRuntime.triggers(target, { area: name => areas[name] }, { canHit: area => !disabled.has(area.name) }, {
    AreaTrigger: { Items: [{
      TargetArea: "target", TriggerAreas: ["first", "second"], EnterMtn: "Enter", ExitMtn: "Exit",
    }] },
  }, () => true, group => events.push(group));
  const frame = async () => {
    target.internalModel.emit("beforeModelUpdate");
    await tick();
  };
  await frame();
  assert.deepEqual(events, ["Enter", "Enter"]);
  disabled.add("first");
  positions[0] = 10;
  await frame();
  assert.deepEqual(events, ["Enter", "Enter"]);
  disabled.delete("first");
  await frame();
  assert.deepEqual(events, ["Enter", "Enter", "Exit"]);
  positions[0] = 9;
  await frame();
  await frame();
  assert.deepEqual(events, ["Enter", "Enter", "Exit", "Enter"]);
});

test("forced transitions replace pending manual playback and held poses, while idle waits", async () => {
  const target = model();
  const player = viewerRuntime.motionLayers(target, {});
  const base = target.internalModel.motionManager;
  const ordinary = { manual: true, holdEnd: true };
  const idle = { ...motion("Idle"), priority: 1 };
  const force = { ...motion("forced"), priority: 9 };
  try {
    for (let i = 0; i < 240; i++) {
      assert.equal(await player.play(motion("manual"), ordinary), true);
      assert.equal(player.accepts(idle), false);
      if (i % 2) {
        base.finish();
        assert.equal(player.accepts(idle), false);
      }
      assert.equal(await player.play(force), true);
      base.finish();
      assert.equal(player.accepts(idle), true);
    }
  } finally {
    base.destroy();
  }
  assert.equal(base.listenerCount("motionStart") + base.listenerCount("motionFinish"), 0);
});

test("declared Cubism lip sync ids replace a default controller target", async () => {
  const record = {
    id: "unzen", modern: true, model: { Moc: "model.moc3", Textures: ["model.png"] },
    controllers: { LipSync: { Enabled: true, Gain: 7, Items: [{ Id: "ParamMouthOpenY" }] } },
    nativeOptions: { Groups: [{ Target: "Parameter", Name: "LipSync", Ids: ["ParamMouthOpenY2"] }] },
    resources: {}, groups: {},
  };
  browser.fetch = async () => ({ ok: true, json: async () => ({ root: "root", initial: "root", models: { root: record } }) });
  const packed = await (await viewerInteraction.load("viewer.json")).prepare("root");
  assert.equal(packed.metadata.pageMouthIds.join(), "ParamMouthOpenY2");
  assert.equal(packed.lipSyncProfile.items.map(item => item.Id).join(), "ParamMouthOpenY2");
  assert.equal(packed.metadata.Groups.find(group => group.Name === "LipSync").Ids.join(), "ParamMouthOpenY2");
  assert.equal(packed.lipSyncGain, 7);
});

test("forced native call and idle switches run through the Windows player", async () => {
  const target = model(), errors = [];
  let menuOpened = 0;
  browser.window.viewerMenu = { render() { menuOpened++; } };
  const config = {
    root: "root", initial: "root", models: { root: {
      id: "test", modern: true, model: { Moc: "model.moc3", Textures: ["model.png"] },
      controllers: { LipSync: { Enabled: false, Gain: 7, Items: [{ Parameter: "Mouth" }, { Id: "Mouth" }] } },
      nativeOptions: { Groups: [{ Target: "Parameter", Name: "EyeBlink", Ids: ["Eye", "Eye"] }] },
      resources: { idle: "idle.json", outer: "outer.json", final: "final.json" }, groups: {
        Idle: [{ File: "idle" }],
        Outer: [{ File: "outer" }],
        Force: [{ Command: "start_mtn Final; motions disable Idle" }],
        Final: [{ File: "final", VarFloats: [{ Name: "finished", Code: "assign 1" }] }],
        Restore: [{ Command: "motions enable Idle" }],
        Clear: [{ Command: "clear_exp", VarFloats: [{ Name: "decimal", Code: "round 2" }] }],
        Speak: [{ Command: "lip_sync enforce" }],
        Listen: [{ Command: "lip_sync enable" }],
        Tap: [{ Choices: [{ Text: "Continue", NextMtn: "Restore" }],
          VarFloats: [{ Name: "show", Code: "equal 1" }] }],
      },
    } },
  };
  browser.fetch = async () => ({ ok: true, json: async () => config });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const player = viewerPlayer.create(target, packed, graph, {
    current: () => true, playing: () => true,
    stage: () => ({width: 800, height: 600, left: 0, top: 0}),
    loops: () => [], error: error => errors.push(error),
  });
  const manager = target.internalModel.motionManager;
  try {
    assert.equal(packed.metadata.pageMouthIds.join(), "Mouth");
    assert.equal(packed.eyeBlink.ids.join(), "Eye");
    assert.equal(packed.metadata.Groups.find(group => group.Name === "EyeBlink").Ids.join(), "Eye");
    assert.equal(packed.lipSyncGain, 7);
    assert.equal(player.parameters.state.lipSync, false);
    player.trigger("Speak");
    await tick();
    assert.equal(player.parameters.state.lipSync, true);
    assert.equal(player.parameters.state.forceLipSync, true);
    player.trigger("Listen");
    await tick();
    assert.equal(player.parameters.state.forceLipSync, false);
    await manager.startMotion("Idle");
    assert.equal(player.trigger("Outer"), true);
    await tick();
    assert.equal(player.trigger("Force"), true);
    await tick();
    assert.equal(manager.events.length, 3);
    assert.equal(graph.variables.get("finished"), 1);
    assert.equal(manager.groups.idle, "");
    assert.equal(player.trigger("Restore"), true);
    await tick();
    assert.equal(manager.groups.idle, "Idle");
    const initial = { id: "default" };
    const expression = {
      currentExpression: { id: "previous" }, defaultExpression: initial, reserveExpressionIndex: 2,
      resetExpression() { this.displayed = this.defaultExpression; },
    };
    manager.expressionManager = expression;
    graph.variables.set("decimal", 1.237);
    assert.equal(player.trigger("Clear"), true);
    await tick();
    assert.equal(expression.reserveExpressionIndex, -1);
    assert.equal(expression.currentExpression, initial);
    assert.equal(expression.displayed, initial);
    assert.equal(graph.variables.get("decimal"), 1.24);
    player.handlePointer(undefined, true, true);
    await tick();
    assert.equal(menuOpened, 0);
    graph.variables.set("show", 1);
    player.handlePointer(undefined, true, true);
    await tick();
    assert.equal(menuOpened, 1);
    assert.deepEqual(errors, []);
  } finally {
    player.stop();
    target.destroy();
  }
});

test("an auxiliary timed command does not delay its main Cubism motion", async () => {
  const target = model(), errors = [], scheduled = [];
  const previousTimeout = browser.setTimeout;
  const config = { root: "root", initial: "root", models: { root: {
    id: "test", modern: true, model: { Moc: "model.moc3", Textures: ["model.png"] },
    resources: { main: "main.json" }, groups: {
      Tap: [{ File: "main", Command: "start_mtn timer#8:wait" }],
      "timer#8": [
        { Name: "wait", MotionDuration: 137, NextMtn: "timer#8:apply" },
        { Name: "apply", VarFloats: [{ Name: "timerRan", Code: "assign 1" }] },
      ],
    },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => config });
  browser.setTimeout = (callback, ms) => {
    if (ms === 137) return scheduled.push(callback);
    return previousTimeout(callback, ms);
  };
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const player = viewerPlayer.create(target, packed, graph, {
    current: () => true, playing: () => true,
    stage: () => ({width: 800, height: 600, left: 0, top: 0}),
    loops: () => [], error: error => errors.push(error),
  });
  try {
    assert.equal(player.trigger("Tap"), true);
    await tick();
    assert.equal(target.internalModel.motionManager.events.length, 1);
    assert.equal(scheduled.length, 1);
    assert.equal(graph.variables.get("timerRan"), undefined);
    scheduled[0]();
    await tick();
    assert.equal(graph.variables.get("timerRan"), 1);
    assert.deepEqual(errors, []);
  } finally {
    player.stop();
    target.destroy();
    browser.setTimeout = previousTimeout;
  }
});

test("native lip sync can blend into the current pose or override it", () => {
  const core = {
    value: .3,
    addParameterValueById(_, value) { this.value += value; },
    setParameterValueById(_, value) { this.value = value; },
  };
  viewerRuntime.applyMouth(core, ["Mouth"], .2, false);
  assert.equal(core.value, .5);
  viewerRuntime.applyMouth(core, ["Mouth"], .2, true);
  assert.equal(core.value, .2);
});

test("workshop voice samples honor the configured range, blending, smoothing and force mode", () => {
  const clock = browser.performance;
  let now = 0;
  browser.performance = { now: () => now };
  const target = model();
  const values = [.1, .3, .8];
  target.internalModel.coreModel = {
    getParameterCount: () => 3,
    getParameterIndex: id => ["open", "shape", "strength"].indexOf(id),
    getParameterMinimumValue: () => 0,
    getParameterMaximumValue: () => 1,
    getParameterValueByIndex: index => values[index],
    setParameterValueByIndex: (index, value) => { values[index] = value; },
  };
  const forced = [];
  let ownsMouth = false;
  const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined, undefined, undefined, {
    config: { Gain: 2, SmoothTime: .2 },
    items: [
      { Id: "open", Min: .2, Max: .8, Weight: .5 },
      { Id: "shape", Min: 0, Max: .2, BlendMode: 1, Inverted: true },
      { Id: "strength", Min: 0, Max: .5, BlendMode: 2 },
    ],
    blocked: () => ownsMouth,
    override: enabled => forced.push(enabled),
  });
  function sample(time) {
    now = time;
    values.splice(0, values.length, .1, .3, .8);
    return controls.applyLipSync(Uint8Array.from([96, 160]));
  }
  try {
    assert(sample(0) > 0 && sample(16) < .2);
    assert(Math.abs(sample(1000) - .5) < .001);
    assert.deepEqual(values.map(value => +value.toFixed(3)), [.3, .4, .2]);
    ownsMouth = true;
    assert.equal(sample(1100), 0);
    assert.deepEqual(values, [.1, .3, .8]);
    controls.controllerCommand({ name: "lip_sync", enabled: true, enforce: true });
    assert(sample(1200) > 0);
    controls.controllerCommand({ name: "lip_sync", enabled: false });
    assert.equal(sample(1300), 0);
    assert.deepEqual(forced, [true, false]);
  } finally {
    target.destroy();
    browser.performance = clock;
  }
});

test("workshop blinks respect interval, authored range, blend and controller mode", () => {
  const originalClock = browser.performance;
  let now = 0;
  browser.performance = { now: () => now };
  const target = model();
  const internal = target.internalModel;
  let value = 0;
  let ownsEyes = false;
  const forced = [];
  internal.coreModel = {
    getParameterCount: () => 1,
    getParameterIndex: id => id === "CustomEye" ? 0 : -1,
    getParameterMinimumValue: () => 0,
    getParameterMaximumValue: () => 1,
    getParameterValueByIndex: () => value,
    setParameterValueByIndex: (_, next) => { value = next; },
  };
  const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined, undefined, {
    config: { enabled: true, min_interval: 700, max_interval: 700 },
    items: [{ id: "CustomEye", min: .2, max: 1, blend_mode: 2, weight: .5 }],
    blocked: () => ownsEyes,
    override: mode => forced.push(mode),
  });
  function sample(time, base = .8) {
    now = time;
    value = base;
    internal.emit("beforeModelUpdate");
    return Math.round(value * 100) / 100;
  }
  try {
    assert.equal(sample(0), .8);
    assert.equal(sample(699), .8);
    assert.equal(sample(780), .48);
    assert.equal(sample(860), .8);
    ownsEyes = true;
    assert.equal(sample(2000), .8);
    controls.controllerCommand({ name: "eye_blink", enabled: true, enforce: true });
    assert.equal(sample(2200), .8);
    assert.equal(sample(2980), .48);
    controls.controllerCommand({ name: "eye_blink", enabled: false });
    assert.equal(sample(3000), .8);
    assert.deepEqual(forced, [true, false]);
  } finally {
    target.destroy();
    browser.performance = originalClock;
  }
});

test("Workshop natural movement keeps breath and sway independent and honors parameter locks", () => {
  for (const modern of [true, false]) {
    const target = model(), internal = target.internalModel;
    const ids = modern ? ["ParamBreath", "ParamAngleX"] : ["PARAM_BREATH", "PARAM_ANGLE_X"];
    const bounds = [[0, 1], [-30, 30]];
    const values = [0, 0];
    const min = i => bounds[i][0], max = i => bounds[i][1];
    const read = i => values[i], write = (i, next) => { values[i] = next; };
    internal.coreModel = modern ? {
      getParameterCount: () => ids.length, getParameterIndex: id => ids.indexOf(id),
      getParameterMinimumValue: min, getParameterMaximumValue: max,
      getParameterValueByIndex: read, setParameterValueByIndex: write,
    } : {
      getModelContext: () => ({ _$pb: ids.map(id => ({ id })), getParamMin: min, getParamMax: max }),
      getParamFloat: read, setParamFloat: write,
    };
    internal.updateNaturalMovements = () => assert.fail("Workshop actors use the authored natural movement settings");
    const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined, undefined,
      undefined, undefined, { breathing: false, extraMotion: false });
    const frame = (elapsed = 808.625) => {
      values[0] = .2;
      values[1] = 3;
      internal.updateNaturalMovements(16, elapsed);
      internal.emit("beforeModelUpdate");
      return values.slice();
    };
    const toggle = (name, enabled) => controls.controllerCommand({ name, enabled });
    try {
      assert.deepEqual(frame(), [.2, 3]);
      toggle("auto_breath", true);
      assert.deepEqual(frame(0), [.5, 3]);
      assert.deepEqual(frame(), [1, 3]);
      toggle("extra_motion", true);
      assert(frame()[1] > 3);
      controls.command({ op: "lock", id: ids[0], value: .25 });
      assert.equal(frame()[0], .25);
      controls.command({ op: "unlock", id: ids[0] });
      assert.equal(frame()[0], 1);
      toggle("auto_breath", false);
      assert.equal(frame()[0], .2);
      assert(frame()[1] > 3);
      toggle("extra_motion", false);
      assert.deepEqual(frame(), [.2, 3]);
    } finally {
      target.destroy();
    }
  }
});

test("Workshop natural movement resolves nested controller flags, legacy root flags, and motion commands", async () => {
  const prepare = async (modern, controllers, nativeOptions) => {
    const key = "model";
    const descriptor = { root: key, initial: key, models: { model: {
      id: "natural-movement", modern, controllers, nativeOptions, resources: {},
      model: modern ? { Moc: "model.moc3", Textures: ["model.png"] }
        : { model: "model.moc", textures: ["model.png"] },
      groups: { Switch: [{ [modern ? "Command" : "command"]:
        "auto_breath enable;extra_motion disable;extra_motion enforce" }] },
    } } };
    browser.fetch = async () => ({ ok: true, json: async () => descriptor });
    return (await viewerInteraction.load("viewer.json")).prepare(key);
  };
  const nested = await prepare(true, { AutoBreath: {}, ExtraMotion: { Enabled: true } }, { AutoBreath: true });
  assert.equal(nested.naturalMovement.breathing, false);
  assert.equal(nested.naturalMovement.extraMotion, true);
  const cached = await prepare(true, {}, { Controllers: { AutoBreath: { Enabled: true }, ExtraMotion: {} } });
  assert.equal(cached.naturalMovement.breathing, true);
  assert.equal(cached.naturalMovement.extraMotion, false);
  const legacy = await prepare(false, {}, { auto_breath: false });
  assert.equal(legacy.naturalMovement.breathing, false);
  assert.equal(legacy.naturalMovement.extraMotion, true);
  const commands = legacy.menuChoice(legacy.key, "Switch", {
    variables: new Map(), previous: new Map(), motionEnabled: new Map(),
  })
    .map(step => step.modelController).filter(Boolean);
  assert.deepEqual(Array.from(commands, cmd => [cmd.name, cmd.enabled]),
    [["auto_breath", true], ["extra_motion", false]]);
});

test("forced automatic blink yields SDK eye curves temporarily without changing other motion effects", () => {
  const target = model();
  const internal = target.internalModel;
  const manager = internal.motionManager;
  const eye = ["ParamEyeLOpen"], mouth = ["ParamMouthOpenY"];
  const motion = {
    _motionData: { curveCount: 2, curves: [{ type: 0, id: "EyeBlink" }, { type: 0, id: "LipSync" }] },
    _eyeBlinkParameterIds: eye,
    _lipSyncParameterIds: mouth,
  };
  let eyeValue = .25;
  const core = internal.coreModel = {
    getParameterCount: () => 1,
    getParameterIndex: () => 0,
    getParameterDefaultValue: () => 1,
    setParameterValueByIndex: (_, value) => { eyeValue = value; },
  };
  manager.queueManager = { _motions: [{ _motion: motion, isFinished: () => false }] };
  manager.updateParameters = () => [motion._eyeBlinkParameterIds.length, motion._lipSyncParameterIds.length];
  const player = viewerRuntime.motionLayers(target, {});
  assert.equal(player.authorsBlink(), true);
  assert.deepEqual(manager.updateParameters(core), [1, 1]);
  player.overrideMotionBlink(true);
  assert.deepEqual(manager.updateParameters(core), [0, 1]);
  assert.equal(eyeValue, 1);
  eyeValue = .8;
  manager.updateParameters(core);
  assert.equal(eyeValue, .8);
  assert.equal(motion._eyeBlinkParameterIds, eye);
  player.overrideMotionBlink(false);
  assert.deepEqual(manager.updateParameters(core), [1, 1]);
  assert.equal(player.authorsLipSync(), true);
  player.overrideMotionLipSync(true);
  assert.deepEqual(manager.updateParameters(core), [1, 0]);
  assert.equal(motion._lipSyncParameterIds, mouth);
  target.destroy();
});

test("workshop events honor their language even when addressed by name", async () => {
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "localized", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] }, resources: {},
    groups: { Voice: [
      { Name: "Default", Text: "default" },
      { Name: "English", Language: "en", Text: "english" },
      { Name: "Simplified", Language: "zhs", Text: "simplified" },
      { Name: "Traditional", Language: "zht", Text: "traditional" },
    ] },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const root = await graph.prepare("root");
  const select = (language, event = "Voice") => root.menuChoice("root", event, {
    language, variables: new Map(), previous: new Map(), motionEnabled: new Map(),
  });
  assert.equal(select("en-US").find(step => step.caption)?.caption, "english");
  assert.equal(select("fr-FR").find(step => step.caption)?.caption, "default");
  assert.equal(select("zh-Hant-TW").find(step => step.caption)?.caption, "traditional");
  assert.equal(select("zh-Hans-CN").find(step => step.caption)?.caption, "simplified");
  assert.equal(select("en-US", "Voice:English").find(step => step.caption)?.caption, "english");
  assert.equal(select("ja-JP", "Voice:English").length, 0);
});

test("workshop events sharing a motion file preserve their own fades", async () => {
  for (const modern of [true, false]) {
    const key = (a, b) => modern ? a : b;
    const source = key("shared.motion3.json", "shared.mtn");
    const file = key("File", "file"), fadeIn = key("FadeIn", "fade_in"), fadeOut = key("FadeOut", "fade_out");
    const config = { root: "root", initial: "root", models: {
      root: { id: "actor", modern, model: modern ? { Moc: "model.moc3", Textures: ["atlas.png"] }
        : { model: "model.moc", textures: ["atlas.png"] },
        resources: { shared: source }, expressions: [], groups: {
          Original: [{ [file]: "shared" }],
          Immediate: [{ [file]: "shared", [fadeIn]: 0, [fadeOut]: 0 }],
          Deliberate: [{ [file]: "shared", [fadeIn]: 600, [fadeOut]: 400 }],
          SameTiming: [{ [file]: "shared", [fadeIn]: 600, [fadeOut]: 400 }],
        } },
    } };
    browser.fetch = async () => ({ ok: true, json: async () => config });
    const graph = await viewerInteraction.load("viewer.json");
    const packed = await graph.prepare("root");
    const state = { previous: new Map(), motionEnabled: new Map(), variables: graph.variables };
    const plan = name => packed.menuChoice("root", name, state).find(action => action.motion).motion;
    const [original, immediate, deliberate] = ["Original", "Immediate", "Deliberate"].map(plan);
    assert.equal(new Set([original, immediate, deliberate]).size, 3);
    assert.equal(plan("SameTiming"), deliberate);
    const definitions = modern ? packed.metadata.FileReferences.Motions : packed.metadata.motions;
    assert.equal(definitions[original][0][file], definitions[immediate][0][file]);

    const target = model();
    if (modern) target.internalModel.coreModel.getParameterCount = () => 0;
    const manager = target.internalModel.motionManager;
    viewerRuntime.motionLayers(target, definitions);
    const motion = {
      [key("setFadeInTime", "setFadeIn")](value) { this.in = value; },
      [key("setFadeOutTime", "setFadeOut")](value) { this.out = value; },
      in: 123, out: 321,
    };
    manager.emit("motionLoaded", original, 0, motion);
    assert.deepEqual([motion.in, motion.out], [123, 321]);
    manager.emit("motionLoaded", immediate, 0, motion);
    assert.deepEqual([motion.in, motion.out], [0, 0]);
    manager.emit("motionLoaded", deliberate, 0, motion);
    assert.deepEqual([motion.in, motion.out], modern ? [.6, .4] : [600, 400]);
    target.destroy();
  }
});

test("timed workshop loops complete only for the current motion on the layer", async () => {
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "legacy-loop", modern: false, model: { model: "character.moc", textures: ["texture.png"] },
    resources: { shared: "shared.mtn" }, groups: {
      Rotate: [{ file: "shared", wrap_mode: 1, motion_duration: 1500, next_mtn: "Next" }],
      End: [{ file: "shared", file_loop: true, motion_duration: 200 }],
      Untimed: [{ file: "shared", file_loop: true, next_mtn: "Next" }],
      Next: [{ file: "shared" }],
    },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const root = await graph.prepare("root");
  const choose = name => root.menuChoice("root", name, {
    variables: graph.variables, previous: new Map(), motionEnabled: new Map(),
  });
  const steps = choose("Rotate");
  const rotate = steps.find(step => step.motion);
  const end = choose("End").find(step => step.motion);
  assert.equal(rotate.motionLoop, true);
  assert.equal(rotate.waitForCompletion, true);
  assert.equal(rotate.motionDuration, 1500);
  assert.equal(steps.some(step => step.delay), false);
  assert.equal(steps.find(step => step.invoke)?.invoke.group, "Next");
  assert.equal(end.motionDuration, 200);
  assert.equal(choose("Untimed").some(step => step.invoke), false);
  assert.notEqual(choose("Next").find(step => step.motion).motion, rotate.motion);

  const target = model();
  const { motionManager } = target.internalModel;
  const loaded = { _$aL(value) { this.loop = value; } };
  const player = viewerRuntime.motionLayers(target, root.metadata.motions);
  motionManager.emit("motionLoaded", rotate.motion, 0, loaded);
  assert.equal(loaded.loop, true);
  const scheduled = new Map();
  browser.setTimeout = (callback, duration) => {
    const token = Symbol();
    scheduled.set(token, { callback, duration });
    return token;
  };
  browser.clearTimeout = token => scheduled.delete(token);
  try {
    const rotated = player.play(rotate, { manual: true });
    await Promise.resolve();
    const [old] = scheduled.values();
    assert.equal(old.duration, 1500);
    assert.equal(await player.play({ ...end, priority: 9 }, { manual: true }), true);
    assert.equal(await rotated, false);
    old.callback();
    assert.equal(player.group(0), "end");
    const [latest] = scheduled.values();
    assert.equal(latest.duration, 200);
    latest.callback();
    assert.equal(player.isPlaying(0), false);
    assert.equal(motionManager.playing, false);
    assert.equal(scheduled.size, 0);
  } finally {
    target.destroy();
    browser.setTimeout = setTimeout;
    browser.clearTimeout = clearTimeout;
  }
});

test("workshop playback speed retimes curve keys and user events once per loaded clip", async () => {
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "tempo", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] },
    resources: { shared: "shared.motion3.json" }, groups: {
      Base: [{ File: "shared", FadeIn: 350 }],
      Slow: [{ File: "shared", FadeIn: 350, Speed: .5 }],
      Fast: [{ File: "shared", FadeIn: 350, Speed: 2 }],
      Invalid: [{ File: "shared", FadeIn: 350, Speed: 0 }],
    },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const root = await graph.prepare("root");
  const pick = name => root.menuChoice("root", name).find(step => step.motion).motion;
  const [base, slow, fast] = ["Base", "Slow", "Fast"].map(pick);
  assert.equal(new Set([base, slow, fast]).size, 3);
  assert.equal(pick("Invalid"), base);
  const target = model();
  const { coreModel, motionManager } = target.internalModel;
  coreModel.getParameterCount = () => 0;
  const definitions = root.metadata.FileReferences.Motions;
  viewerRuntime.motionLayers(target, definitions);
  for (const [group, duration] of [[base, 4], [slow, 8], [fast, 2]]) {
    const motion = {
      _loopDurationSeconds: 4,
      _motionData: { duration: 4, points: [{ time: 1, value: .3 }], events: [{ fireTime: 2 }] },
      setFadeInTime(value) { this.fade = value; },
    };
    motionManager.emit("motionLoaded", group, 0, motion);
    motionManager.emit("motionLoaded", group, 0, motion);
    assert.equal(motion._loopDurationSeconds, duration);
    assert.equal(motion._motionData.duration, duration);
    assert.deepEqual(motion._motionData.points, [{ time: duration / 4, value: .3 }]);
    assert.deepEqual(motion._motionData.events, [{ fireTime: duration / 2 }]);
    assert.equal(motion.fade, .35);
  }
  target.destroy();
});

test("changing a locked motion target resumes its fade from the last sampled pose", () => {
  const target = model();
  const { coreModel, motionManager } = target.internalModel;
  let start = 0, clock = 0;
  const entry = {
    _motion: { getLoopDuration: () => 10, isLoop: () => false },
    isFinished: () => false, isStarted: () => true,
    getStartTime: () => start, setStartTime: value => { start = value; },
    getLastCheckEventSeconds: () => 0, setLastCheckEventSeconds() {}, setEndTime() {},
  };
  motionManager.queueManager = { _motions: [entry] };
  motionManager.updateParameters = (_, time) => (time - start) / 10;
  browser.performance = { now: () => clock };
  const player = viewerRuntime.motionLayers(target, {});
  try {
    player.motionProgress({ op: "lock", layer: 0, value: .4, duration: 0 });
    assert.equal(motionManager.updateParameters(coreModel, 4), .4);
    player.motionProgress({ op: "lock", layer: 0, value: .7, duration: 400 });
    player.motionProgress({ op: "lock", layer: 0, value: .2, duration: 400 });
    clock = 3000;
    assert.equal(motionManager.updateParameters(coreModel, 7), .4);
    clock = 3200;
    assert.ok(Math.abs(motionManager.updateParameters(coreModel, 7.2) - .3) < 1e-9);
    clock = 3400;
    assert.ok(Math.abs(motionManager.updateParameters(coreModel, 7.4) - .2) < 1e-9);
  } finally {
    target.destroy();
    browser.performance = performance;
  }
});

test("workshop expressions are composed and cleared per layer", async () => {
  const target = model();
  const core = target.internalModel.coreModel;
  core.getParameterCount = () => 0;
  core.getParameterIndex = () => -1;
  const base = target.internalModel.motionManager;
  class ExpressionManager {
    static instances = [];
    defaultExpression = {};
    currentExpression = this.defaultExpression;
    definitions = ["Left", "Right"];
    expressions = [{ left: 1, shared: 1 }, { right: 3, shared: 3 }];
    reserveExpressionIndex = -1;
    constructor() { ExpressionManager.instances.push(this); }
    getExpressionIndex(name) { return this.definitions.indexOf(name); }
    async setExpression(index) {
      this.reserveExpressionIndex = index;
      await this.pendingLoad;
      if (this.reserveExpressionIndex !== index) return;
      this.reserveExpressionIndex = -1;
      this.currentExpression = this.expressions[index];
    }
    resetExpression() {}
    update(coreModel) { Object.assign(coreModel.values, this.currentExpression); }
    destroy() { this.destroyed = true; }
  }
  base.expressionManager = new ExpressionManager();
  const config = {
    root: "root", models: { root: {
      id: "expression-test", modern: true, model: { Moc: "model.moc3", Textures: ["model.png"] },
      resources: { left: "left.exp3.json", right: "right.exp3.json", unlisted: "unlisted.exp3.json" },
      expressions: [{ Name: "Left", File: "left" }, { Name: "Right", File: "right" }],
      groups: {
        "Right#3": [{ Expression: "Right" }],
        "Left#1": [{ Expression: "Left" }],
        LeftBase: [{ Expression: "Left" }],
        RightBase: [{ Expression: "Right" }],
        LeftWithPath: [{ Expression: "left" }],
        UnlistedAsName: [{ Expression: "unlisted.exp3.json" }],
        LeftByFile: [{ Command: "set_exp left" }],
        UnlistedByFile: [{ Command: "set_exp unlisted", PostCommand: "set_exp left" }],
        NextBase: [{ Command: "next_exp" }],
        ClearRight: [{ Command: "clear_exp 3" }],
        ClearBase: [{ Command: "clear_exp" }],
        Invalid: [{ Command: "clear_exp -1; clear_exp 32; clear_exp typo" }],
        "Ui_Reset#6": [{ Command: "clear_exp 1", VarFloats: [{ Name: "packageReset", Code: "assign 1" }] }],
      },
    } },
  };
  browser.fetch = async () => ({ ok: true, json: async () => config });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  assert.deepEqual(Array.from(packed.metadata.FileReferences.Expressions, row => row.Name),
    ["Left", "Right", "unlisted.exp3.json"]);
  const fallbackControls = [];
  const player = viewerPlayer.create(target, packed, graph, {
    current: () => true, playing: () => true, loops: () => [],
    control: action => fallbackControls.push(action.type),
  });
  async function render(group) {
    player.trigger(group);
    await tick();
    core.values = {};
    base.expressionManager.update(core);
    target.internalModel.emit("beforeModelUpdate");
    return core.values;
  }
  try {
    assert.deepEqual(await render("Right#3"), { right: 3, shared: 3 });
    assert.deepEqual(await render("Left#1"), { left: 1, right: 3, shared: 3 });
    assert.deepEqual(await render("Invalid"), { left: 1, right: 3, shared: 3 });
    assert.deepEqual(await render("ClearBase"), { left: 1, right: 3, shared: 3 });
    assert.deepEqual(await render("ClearRight"), { left: 1, shared: 1 });
    assert.deepEqual(await render("ui_reset#6"), {});
    assert.equal(graph.variables.get("packageReset"), 1);
    assert.deepEqual(fallbackControls, []);
    assert.deepEqual(await render("ws_reset#6"), {});
    assert.deepEqual(fallbackControls, ["reset"]);
    assert.deepEqual(await render("Left#1"), { left: 1, shared: 1 });
    player.clearLayerExpressions();
    core.values = {};
    base.expressionManager.update(core);
    target.internalModel.emit("beforeModelUpdate");
    assert.deepEqual(core.values, {});

    const expression = base.expressionManager;
    await render("LeftWithPath");
    assert.equal(expression.currentExpression, expression.defaultExpression);
    await render("UnlistedAsName");
    assert.equal(expression.currentExpression, expression.defaultExpression);
    await render("LeftByFile");
    assert.equal(expression.currentExpression, expression.expressions[0]);
    let finishLoad;
    expression.pendingLoad = new Promise(resolve => { finishLoad = resolve; });
    player.trigger("RightBase");
    await tick();
    assert.equal(expression.reserveExpressionIndex, 1);
    player.trigger("LeftBase");
    await tick();
    finishLoad();
    await tick();
    assert.equal(expression.currentExpression, expression.expressions[0]);

    expression.pendingLoad = new Promise(resolve => { finishLoad = resolve; });
    player.trigger("NextBase");
    await tick();
    player.trigger("NextBase");
    await tick();
    finishLoad();
    await tick();
    assert.equal(expression.currentExpression, expression.expressions[0]);
  } finally {
    player.stop();
    target.destroy();
  }
  assert.equal(ExpressionManager.instances.length, 3);
  assert.ok(ExpressionManager.instances.slice(1).every(manager => manager.destroyed));
});

test("Cubism 2 workshop expression selection and clear share the model queue", async () => {
  const commands = { Bare: "clear_exp", Numbered: "clear_exp 40", Invalid: "clear_exp none", Negative: "clear_exp -1" };
  const groups = Object.fromEntries(Object.entries(commands).map(([name, command]) => [name, [{ command }]]));
  const config = { root: "root", models: { root: {
    id: "legacy-expression", modern: false, model: { model: "body.moc", textures: ["body.png"] }, resources: {}, groups,
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => config });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const clearAction = group => packed.menuChoice("root", group).find(step => step.clearExpression);
  assert.equal(clearAction("Negative"), undefined);
  for (const group of ["Bare", "Numbered", "Invalid"]) assert.equal(clearAction(group)?.clearExpression, true);

  const target = model();
  const base = target.internalModel.motionManager;
  const defaultExpression = {};
  const left = { x: 1 }, right = { y: 1 };
  const manager = {
    defaultExpression, currentExpression: defaultExpression, expressions: [left, right],
    definitions: ["Left", "Right"], reserveExpressionIndex: -1, stops: 0,
    getExpressionIndex(name) { return this.definitions.indexOf(name); },
    async setExpression(index) {
      this.reserveExpressionIndex = index;
      await this.loadGate;
      if (this.reserveExpressionIndex !== index) return false;
      this.reserveExpressionIndex = -1;
      this.currentExpression = this.expressions[index];
      return true;
    },
    stopAllExpressions() { this.stops++; },
  };
  base.expressionManager = manager;
  const player = viewerRuntime.motionLayers(target, {});
  try {
    await player.expression({ expression: "Left", expressionLayer: 1 });
    assert.equal(manager.currentExpression, left);
    await player.expression({ expression: "Right", expressionLayer: 3 });
    assert.equal(manager.currentExpression, right);
    let finishLoad;
    manager.loadGate = new Promise(resolve => { finishLoad = resolve; });
    const pending = player.expression({ expression: "Left" });
    player.expression(clearAction("Numbered"));
    assert.equal(manager.currentExpression, defaultExpression);
    assert.equal(manager.stops, 1);
    finishLoad();
    assert.equal(await pending, false);
    assert.equal(manager.currentExpression, defaultExpression);
    await player.expression({ expression: "Left" });
    player.expression(clearAction("Bare"));
    assert.equal(manager.currentExpression, defaultExpression);
    assert.equal(manager.stops, 2);
  } finally {
    target.destroy();
  }
});

test("Cubism 2 workshop expressions blend with the current motion pose", async () => {
  const target = model();
  class OverlayMotion extends Manager {
    update(core) { core.values = { x: .4, y: .3, z: .5 }; }
  }
  target.internalModel.motionManager = new OverlayMotion();
  const { coreModel: core, motionManager: base } = target.internalModel;
  core.addToParamFloat = (id, val, weight) => { core.values[id] += val * weight; };
  core.multParamFloat = (id, val, weight) => { core.values[id] *= 1 + (val - 1) * weight; };
  core.setParamFloat = (id, val, weight) => { core.values[id] += (val - core.values[id]) * weight; };
  const pose = {
    params: [{ id: "x", calc: "mult", val: .5 }, { id: "y", calc: "add", val: .6 }, { id: "z", calc: "set", val: .9 }],
    updateParamExe() { assert.fail("Expected native expression blending"); },
  };
  base.expressionManager = {
    definitions: ["blend"], expressions: [pose],
    getExpressionIndex: () => 0,
    async loadExpression() { return pose; },
    async setExpression(index) { this.currentExpression = await this.loadExpression(index); return true; },
    update(model) { this.currentExpression.updateParamExe(model, 0, .5); },
  };
  const player = viewerRuntime.motionLayers(target, {});
  try {
    assert.equal(await player.play({ motion: "pose", layer: 2, motionLoop: true }), true);
    assert.equal(await player.expression({ expression: "blend", expressionLayer: 3 }), true);
    base.expressionManager.update(core);
    target.internalModel.emit("beforeModelUpdate");
    for (const [id, expected] of Object.entries({ x: .3, y: .6, z: .7 })) {
      assert.ok(Math.abs(core.values[id] - expected) < 1e-9, id);
    }
  } finally {
    target.destroy();
  }
});

test("Cubism 3 workshop expression clears fade on their own layers", async () => {
  const target = model();
  class LayerMotion extends Manager {
    update(core) { core.setParameterValueById("x", 4); }
  }
  target.internalModel.motionManager = new LayerMotion();
  const { coreModel: core, motionManager: base } = target.internalModel;
  const expression = (apply, seconds = .8) => ({
    getFadeOutTime: () => seconds,
    doUpdateParameters: (model, _time, weight) => apply(model, weight),
  });
  const definitions = {
    base: expression((model, w) => model.setParameterValueById("y", 12, w)),
    lower: expression((model, w) => {
      model.setParameterValueById("x", 12, w);
      model.setParameterValueById("z", 10, w);
    }),
    overwrite: expression((model, w) => model.setParameterValueById("x", -12, w)),
    add: expression((model, w) => model.addParameterValueById("x", -8, w), .4),
    multiply: expression((model, w) => model.multiplyParameterValueById("x", .5, w)),
  };
  class ExpressionManager {
    defaultExpression = expression(() => {});
    currentExpression = this.defaultExpression;
    definitions = Object.keys(definitions);
    expressions = Object.values(definitions);
    getExpressionIndex(name) { return this.definitions.indexOf(name); }
    async setExpression(index) { this.currentExpression = this.expressions[index]; return true; }
    resetExpression() { this.currentExpression = this.defaultExpression; }
    stopAllExpressions() {}
    update(core) { this.currentExpression.doUpdateParameters(core, 0, 1); }
    destroy() {}
  }
  core.getParameterCount = () => 0;
  core.setParameterValueById = (id, value, weight = 1) => {
    core.values[id] += (value - core.values[id]) * weight;
  };
  core.addParameterValueById = (id, value, weight) => { core.values[id] += value * weight; };
  core.multiplyParameterValueById = (id, value, weight) => { core.values[id] *= 1 + (value - 1) * weight; };
  base.expressionManager = new ExpressionManager();
  let now = 0;
  browser.performance = { now: () => now };
  const player = viewerRuntime.motionLayers(target, {});
  const select = (name, layer) => player.expression({ expression: name, expressionLayer: layer });
  const clear = layer => player.expression({ clearExpression: true, expressionLayer: layer });
  function frame(ms, x, y = 12, z = 10) {
    now = ms;
    core.values = { x: 0, y: 0, z: 0 };
    base.expressionManager.update(core);
    target.internalModel.emit("beforeModelUpdate");
    assert.deepEqual(core.values, { x, y, z });
  }
  try {
    await select("base", 0);
    assert.equal(await player.play({ motion: "pose", layer: 2, motionLoop: true }), true);
    frame(0, 4, 12, 0);
    await select("lower", 1);
    frame(0, 12);
    await select("overwrite", 3);
    frame(0, -12);
    clear(3);
    frame(200, -9);
    clear(3);
    frame(400, -6);
    frame(800, 12);
    await select("add", 3);
    frame(800, 4);
    clear(3);
    frame(1000, 8);
    frame(1200, 12);
    await select("multiply", 3);
    frame(1200, 6);
    clear(3);
    clear();
    frame(1600, 9, 6);
    frame(2000, 12, 0);
  } finally {
    target.destroy();
    browser.performance = performance;
  }
});

test("Cubism 3 workshop replacements use the authored linear weights", async () => {
  const target = model();
  const { coreModel: core, motionManager: base } = target.internalModel;
  core.getParameterCount = () => 0;
  core.setParameterValueById = (id, value, weight = 1) => {
    core.values[id] += (value - core.values[id]) * weight;
  };
  const motion = (values, fadeIn) => ({
    getFadeInTime: () => fadeIn, getFadeOutTime: () => .8, getWeight: () => 1,
    doUpdateParameters(core, _time, weight) {
      for (const [id, value] of Object.entries(values)) core.setParameterValueById(id, value, weight);
    },
  });
  const expressions = [motion({ x: 12, z: 10 }, 0), motion({ x: -12 }, 1.2),
    motion({ z: -8 }, .9), motion({ y: -6 }, .8)];
  let now = 0;
  class ExpressionManager {
    definitions = ["lower", "first", "second", "third"];
    expressions = expressions.map(expression => ({ ...expression }));
    queueManager = { _motions: [] };
    getExpressionIndex(name) { return this.definitions.indexOf(name); }
    async loadExpression(index) { return this.expressions[index]; }
    async setExpression(index) {
      const expression = await this.loadExpression(index);
      this.currentExpression = expression;
      this._setExpression(expression);
      return true;
    }
    _setExpression(expression) {
      const queue = this.queueManager._motions;
      for (const entry of queue) entry.setFadeOut(entry.expression.getFadeOutTime());
      queue.push({
        expression, _motion: expression, start: now, end: -1, triggered: false,
        getFadeInStartTime() { return this.start; }, getEndTime() { return this.end; },
        isTriggeredFadeOut() { return this.triggered; },
        setFadeOut(seconds) { this.seconds = seconds; this.triggered = true; },
        getFadeOutSeconds() { return this.seconds; },
        release() {},
      });
    }
    update(model, time) {
      for (const entry of this.queueManager._motions) {
        entry.expression.doUpdateParameters(model, time, .25, entry);
        if (entry.triggered && entry.end < 0) entry.end = time + entry.getFadeOutSeconds();
      }
    }
    destroy() {}
  }
  base.expressionManager = new ExpressionManager();
  browser.performance = { now: () => now * 1000 };
  const player = viewerRuntime.motionLayers(target, {});
  const select = (expression, expressionLayer) => player.expression({ expression, expressionLayer });
  function frame(time, x, z, y = 0) {
    now = time;
    core.values = { x: 0, y: 0, z: 0 };
    base.expressionManager.update(core, 0);
    assert.ok(Math.abs(core.values.x - x) < 1e-9, JSON.stringify(core.values));
    assert.ok(Math.abs(core.values.z - z) < 1e-9, JSON.stringify(core.values));
    assert.ok(Math.abs(core.values.y - y) < 1e-9, JSON.stringify(core.values));
  }
  try {
    await select("lower", 1);
    await select("first", 3);
    frame(.2, -2, 10);
    await select("second", 3);
    frame(.2, -12, 0);
    frame(.4, -12 * (1 - .2 / .9), -8 * .2 / .9);
    frame(1, -12 * (1 - .8 / .9), -8 * .8 / .9);
    frame(1.2, 12, -8);
    await select("first", 3);
    frame(1.2, 0, -8);
    frame(1.4, -2, -8 * (1 - .2 / 1.2));
    await select("third", 3);
    frame(1.4, -12, 10);
    frame(1.8, -6, 10, -3);
    const baseQueue = base.expressionManager;
    await select("lower", 0);
    baseQueue._setExpression(baseQueue.currentExpression);
    assert.equal(baseQueue.queueManager._motions.length, 1);
  } finally {
    target.destroy();
    browser.performance = performance;
  }
});

test("a cached carrier record can still select and switch its visible outfits", async () => {
  const record = id => ({ id, modern: true, model: { Moc: "model.moc3", Textures: ["model.png"] } });
  const config = {
    root: "root", initial: "root", menuModels: ["menu"], models: {
      root: record("qa_l2d_carrier_test"),
      menu: record("qa_l2d_carrier_test_menu"),
      second: record("qa_l2d_carrier_test_costume_002"),
      first: record("qa_l2d_carrier_test_costume_001"),
    },
  };
  browser.fetch = async () => ({ ok: true, json: async () => config });
  const graph = await viewerInteraction.load("viewer.json");
  assert.equal(graph.select(), "first");
  assert.equal(graph.select("root"), "first");
  assert.equal(graph.select("second"), "second");
});

test("Cubism 2 parameter controls read the model context without creating missing parameters", () => {
  const target = model();
  let value = .25;
  target.internalModel.coreModel = {
    getModelContext: () => ({ _$pb: [{ id: "PARAM_BROW_L_Y" }], getParamMin: () => -1, getParamMax: () => 1 }),
    getParamFloat: () => value,
    setParamFloat(index, next) { assert.equal(index, 0); value = next; },
  };
  const controls = browser.window.viewerParameters.attach(target, () => {});
  try {
    assert.equal(controls.state.readParameter("PARAM_BROW_L_Y"), .25);
    assert.equal(controls.state.readParameter("UNKNOWN"), undefined);
    controls.command({ op: "set", id: "PARAM_BROW_L_Y", value: 3 });
    target.internalModel.emit("beforeModelUpdate");
    assert.equal(value, 1);
  } finally {
    target.destroy();
  }
});

test("Workshop parameter and part transitions honor duration, interruption, and one-shot completion", () => {
  const originalClock = browser.performance;
  let now = 0, value, opacity;
  browser.performance = { now: () => now };
  const target = model(), internal = target.internalModel;
  internal.coreModel = {
    getParameterCount: () => 1, getParameterIndex: () => 0,
    getParameterMinimumValue: () => 0, getParameterMaximumValue: () => 1,
    getParameterValueByIndex: () => value, setParameterValueByIndex: (_, next) => { value = next; },
    getPartCount: () => 1, getPartIndex: () => 0,
    getPartOpacityByIndex: () => opacity, setPartOpacityByIndex: (_, next) => { opacity = next; },
  };
  const controller = browser.window.viewerParameters.attach(target, () => {});
  const variables = new Map([["fadeTime", 400]]);
  const resolve = (op, id, value, fade) => viewerInteraction.resolveOverride({ op, id, value, fade }, { variables });
  const frame = time => {
    now = time;
    value = .2;
    opacity = 1;
    internal.emit("beforeModelUpdate");
    return [value, opacity].map(item => Math.round(item * 1000) / 1000);
  };
  try {
    controller.command(resolve("lock", "Param", 1));
    controller.partCommand(resolve("set", "Part", 0, "$fadeTime"));
    assert.deepEqual(frame(0), [.2, 1]);
    assert.deepEqual(frame(150), [.6, .691]);
    assert(Math.abs(controller.state.readParameter("Param") - .6) < 1e-9);
    controller.command(resolve("lock", "Param", 0));
    assert.deepEqual(frame(150), [.6, .691]);
    assert.deepEqual(frame(300), [.3, .146]);
    assert.deepEqual(frame(400), [.04, 0]);
    assert.deepEqual(frame(450), [0, 1]);
    assert.deepEqual(frame(800), [0, 1]);
    controller.command(resolve("lock", "Param", .9, "0"));
    assert.deepEqual(frame(800), [.9, 1]);
    controller.command(resolve("unlock", "Param"));
    assert.deepEqual(frame(800), [.2, 1]);
  } finally {
    target.destroy();
    browser.performance = originalClock;
  }
});

test("Cubism fixed parameter and part controllers take priority on their declared IDs", () => {
  const target = model(), {internalModel: internal} = target;
  const parameters = [0, 0];
  const parts = [1, 1];
  internal.coreModel = {
    getParameterCount: () => parameters.length,
    getParameterIndex: id => ["ParamRing", "ParamOther"].indexOf(id),
    getParameterMinimumValue: () => 0, getParameterMaximumValue: () => 1,
    getParameterValueByIndex: index => parameters[index],
    setParameterValueByIndex: (index, value) => { parameters[index] = value; },
    getPartCount: () => parts.length,
    getPartIndex: id => ["PartHat", "PartOther"].indexOf(id),
    getPartOpacityByIndex: index => parts[index],
    setPartOpacityByIndex: (index, value) => { parts[index] = value; },
  };
  const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined,
    undefined, undefined, undefined, undefined, {
      parameter: {Enabled: true, Items: [{Name: "Ring", Ids: ["ParamRing", "unknown"], Value: .4,
        KeyValues: [{Key: "On", Value: 1}, {Key: "Off", Value: 0}]},
        {Name: "Disabled", Ids: ["ParamOther"], Value: .5, Enabled: false}]},
      part: {enabled: true, items: [{name: "Hat", ids: ["PartHat", "unknown"], value: .4}]},
    });
  assert.deepEqual(parameters, [1, 0]);
  assert.deepEqual(parts, [.4, 1]);
  controls.command({op: "lock", id: "ParamRing", value: 0});
  controls.partCommand({op: "lock", id: "PartHat", value: .1});
  controls.command({op: "lock", id: "ParamOther", value: .5});
  controls.partCommand({op: "lock", id: "PartOther", value: .2});
  internal.emit("beforeModelUpdate");
  assert.deepEqual(parameters, [1, .5]);
  assert.deepEqual(parts, [.4, .2]);
  assert.equal(controls.state.readParameter("ParamRing"), 1);
  controls.command({op: "unlock", id: "ParamRing"});
  controls.partCommand({op: "unlock", id: "PartHat"});
  internal.emit("beforeModelUpdate");
  assert.deepEqual(parameters, [1, .5]);
  assert.deepEqual(parts, [.4, .2]);
  controls.partCommand({op: "lock", id: "PartOther", value: .3});
  internal.emit("beforeModelUpdate");
  assert.deepEqual(parts, [.4, .3]);
  controls.partCommand({op: "unlock"});
  internal.emit("beforeModelUpdate");
  assert.deepEqual(parts, [.4, 1]);
  const [ring] = controls.parameterControls;
  assert.equal(controls.parameterControls.length, 1);
  assert.equal(ring.chosen, 0);
  ring.select(1);
  assert.equal(ring.choices[ring.chosen].label, "Off");
  controls.partControls[0].setValue(.75);
  internal.emit("beforeModelUpdate");
  assert.deepEqual(parameters, [0, .5]);
  assert.deepEqual(parts, [.75, 1]);
  target.destroy();
});

test("workshop mouse tracking uses authored ranges and blend modes and can be disabled", () => {
  const target = model();
  const internal = target.internalModel;
  const ids = ["ParamAngleX", "ParamEyeBallY", "ParamAngleZ"];
  const values = [2, 1, 3];
  internal.focusController = { targetX: .5, targetY: -.5 };
  internal.updateFocus = () => assert.fail("SDK focus would apply extra parameters");
  internal.coreModel = {
    getParameterCount: () => ids.length,
    getParameterIndex: id => ids.indexOf(id),
    getParameterMinimumValue: () => -10,
    getParameterMaximumValue: () => 10,
    getParameterDefaultValue: () => 0,
    getParameterValueByIndex: index => values[index],
    setParameterValueByIndex: (index, value) => { values[index] = value; },
  };
  const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined, {
    Enabled: true,
    Items: [
      { Id: ids[0], Input: 1, Min: -4, Max: 8, DefaultValue: 2, Weight: .5, Inverted: true },
      { id: ids[1], input: 2, min: -4, max: 4, blend_mode: 1 },
      { Id: ids[2], Enabled: false },
    ],
  });
  assert.equal(controls.gazePending(), true);
  internal.updateFocus();
  assert.deepEqual(values, [.5, -1, 3]);
  assert.equal(controls.gazePending(), false);
  controls.state.mouseTracking = false;
  internal.updateFocus();
  assert.deepEqual(values, [.5, -1, 3]);
  target.destroy();
});

test("default workshop gaze honors modern and legacy smoothing without changing SDK focus", () => {
  const originalClock = browser.performance;
  let now = 0;
  browser.performance = { now: () => now };
  try {
    for (const config of [{ Enabled: true, SmoothTime: 1 }, { enabled: true, smooth_time: 1, items: [] }]) {
      const target = model();
      const internal = target.internalModel;
      const focus = internal.focusController = { targetX: 0, targetY: 0, x: .8, y: .2 };
      let appliedX;
      internal.updateFocus = () => { appliedX = focus.x; };
      const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined, config);
      internal.updateFocus();
      focus.targetX = 1;
      now += 100;
      internal.updateFocus();
      assert(Math.abs(appliedX - (1 - Math.exp(-.1))) < 1e-6);
      assert.equal(focus.x, .8);
      assert.equal(controls.gazePending(), true);
      now += 5000;
      internal.updateFocus();
      assert.equal(controls.gazePending(), false);
      focus.targetX = 0;
      now += 100;
      internal.updateFocus();
      assert(appliedX > .8 && appliedX < 1);
      target.destroy();
    }
    const target = model();
    const internal = target.internalModel;
    internal.focusController = { x: 0, y: 0, targetX: .8, targetY: 0 };
    internal.updateFocus = () => assert.equal(internal.focusController.x, .8);
    const controls = browser.window.viewerParameters.attach(target, () => {}, undefined, undefined,
      { Enabled: true, Items: [], SmoothTime: 0 });
    internal.updateFocus();
    assert.equal(controls.gazePending(), false);
    target.destroy();
  } finally {
    browser.performance = originalClock;
  }
});

test("addressed motions can continue between different workshop players", async () => {
  async function makePlayer(id, groups, send) {
    const target = model();
    browser.fetch = async () => ({ ok: true, json: async () => ({
      root: "root", initial: "root", models: { root: {
        id, modern: true, model: { Moc: "model.moc3", Textures: ["model.png"] }, resources: {}, groups,
      } },
    }) });
    const graph = await viewerInteraction.load("viewer.json");
    const packed = await graph.prepare("root");
    const player = viewerPlayer.create(target, packed, graph, {
      current: () => true, playing: () => true, loops: () => [], sceneMotion: send,
    });
    return { player, graph, dispose() { player.stop(); target.destroy(); } };
  }
  const replies = [];
  const destinations = [];
  const first = await makePlayer("scene-one", {
    Send: [{ Command: "start_mtn scene-two Receive" }],
    Reply: [{ VarFloats: [{ Name: "reply", Code: "assign 8" }] }],
  }, call => { destinations.push(call); second.player.sceneMotion(call); });
  const second = await makePlayer("scene-two", {
    Receive: [{ Command: "start_mtn scene-one Reply", VarFloats: [{ Name: "accepted", Code: "assign 7" }] }],
  }, call => { replies.push(call); first.player.sceneMotion(call); });
  try {
    assert.equal(Array.from(second.player.motionIds()).join(), "scene-two");
    assert.equal(first.player.trigger("Send"), true);
    await tick();
    assert.equal(first.graph.variables.get("reply"), 8);
    assert.equal(second.graph.variables.get("accepted"), 7);
    assert.equal(destinations[0].hops, 1);
    assert.equal(replies[0].hops, 2);
    assert.ok(replies[0].left < destinations[0].left);
    assert.equal(first.player.sceneMotion({ modelId: "missing", group: "Reply", hops: 1, left: 4 }), false);
  } finally {
    first.dispose();
    second.dispose();
  }
});

test("removing a child while it loads discards its stale drawable", async () => {
  const target = model(), errors = [], attached = [];
  const child = model();
  let resolveChild, began;
  const started = new Promise(resolve => { began = resolve; });
  browser.PIXI.live2d.Live2DModel = { from() {
    return new Promise(resolve => { resolveChild = resolve; began(); });
  } };
  const root = {
    key: "root", syncCostumeState() {}, area() {},
    menuChoice(_, group) { return [{ submodel: { key: "child", remove: group === "Remove" } }]; },
    startMotion: () => [],
  };
  const graph = { variables: new Map(), resolveKey: name => name, prepare: async () => ({}) };
  const player = viewerPlayer.create(target, root, graph, {
    current: () => true, playing: () => true, error: error => errors.push(error),
    addChild: value => attached.push(value),
  });
  try {
    player.trigger("Add");
    await started;
    player.trigger("Remove");
    resolveChild(child);
    await tick();
    assert.equal(child.destroyed, true);
    assert.equal(attached.length, 0);
    assert.deepEqual(errors, []);
  } finally {
    player.stop();
    target.destroy();
  }
});

test("workshop drags use native defaults and preserve explicit sensitivity and release values", async () => {
  const modernRows = [
    { Id: "default", HitArea: "body" },
    { Id: "legacy-default", HitArea: "body", Release: -1 },
    { Id: "zero", HitArea: "body", Factor: 0, Release: 0 },
    { Id: "reverse", HitArea: "body", Factor: -.04, Release: 480 },
    { Id: "calibrated", HitArea: "body", Factor: -.08, LuvPetFactor: -.01 },
    { Id: "invalid-calibration", HitArea: "body", Factor: .03, LuvPetFactor: "0.01" },
    { Id: "timed-press", HitArea: "body", Factor: .2, LuvPetFactor: .01, Type: 2 },
  ];
  const descriptor = { root: "modern", initial: "modern", models: {
    modern: { id: "modern", modern: true, model: { Moc: "body.moc3", Textures: ["body.png"] },
      groups: {}, resources: {}, dragParams: modernRows },
    legacy: { id: "legacy", modern: false, model: { model: "body.moc", textures: ["body.png"] },
      groups: {}, resources: {}, dragParams: modernRows.map(({ Id, HitArea, Factor, Release, LuvPetFactor, Type }) => ({
        id: Id, hit_area: HitArea, factor: Factor, release: Release, luv_pet_factor: LuvPetFactor, type: Type,
      })) },
  } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  for (const key of ["modern", "legacy"]) {
    const packed = await graph.prepare(key);
    const actual = Array.from(packed.dragDefinitions(), ({ factor, release }) => [factor, release]);
    assert.deepEqual(actual, [[.01, 100], [.01, 100], [0, 0], [-.04, 480], [-.01, 100], [.03, 100], [.2, 100]], key);
  }
  const legacy = await graph.prepare("legacy");
  const target = model();
  const { internalModel: internal } = target;
  let value = 0, now = 0;
  Object.assign(internal.coreModel, {
    getParamCount: () => 1, getParamIndex: () => 0, getParamMin: () => 0, getParamMax: () => 1,
    getParamFloat: () => value, setParamFloat(_index, next) { value = next; },
  });
  const originalClock = browser.performance;
  browser.performance = { now: () => now };
  try {
    const controller = browser.window.viewerParameters.attach(target, () => {});
    const frame = time => {
      now = time;
      value = 0;
      internal.emit("beforeModelUpdate");
      return value;
    };
    assert.equal(controller.start(legacy.dragDefinitions(null, "legacy-default")), true);
    controller.move({ x: 25, y: 0 });
    assert.equal(frame(0), .25);
    controller.finish(false);
    assert.equal(frame(50), .125);
    assert.equal(frame(100), 0);
  } finally {
    browser.performance = originalClock;
    target.destroy();
  }
});

test("drag parameters respect physics priority and only suppress EndMtn at the maximum", () => {
  const target = model(), motions = [];
  const internal = target.internalModel;
  const values = [0, 0];
  Object.assign(internal.coreModel, {
    getParamCount: () => 2,
    getParamIndex: id => id === "before" ? 0 : 1,
    getParamMin: () => -1, getParamMax: () => 1,
    getParamFloat: index => values[index],
    setParamFloat(index, value) { values[index] = value; },
  });
  internal.updateNaturalMovements = () => {};
  const controller = browser.window.viewerParameters.attach(target, group => motions.push(group));
  const property = { type: 0, axis: "x", factor: .1, weight: 1, release: 0, end: "end" };
  controller.start([{ ...property, id: "before", lowPriority: true }, { ...property, id: "after" }]);
  controller.move({ x: 5 });
  internal.updateNaturalMovements(16, 16);
  assert.deepEqual(values, [.5, 0]);
  values.fill(.25); // Physics writes after the motion and focus pass.
  internal.emit("beforeModelUpdate");
  assert.deepEqual(values, [.25, .5]);
  controller.move({ x: -100 });
  controller.finish(false);
  assert.deepEqual(motions, ["end"]);
  controller.start([{ ...property, id: "after" }]);
  controller.move({ x: 100 });
  controller.finish(false);
  assert.deepEqual(motions, ["end"]);
  target.destroy();
});

test("signed drag stays at the limit until the pointer returns inside its range", () => {
  const target = model(), values = [0];
  const internal = target.internalModel;
  Object.assign(internal.coreModel, {
    getParamCount: () => 1,
    getParamIndex: () => 0,
    getParamMin: () => -1, getParamMax: () => 1,
    getParamFloat: index => values[index],
    setParamFloat(index, value) { values[index] = value; },
  });
  const controller = browser.window.viewerParameters.attach(target, () => {});
  controller.start([{ id: "prop", type: 0, axis: "x", factor: .125, weight: 1 }]);
  for (const [delta, position] of [[24, 1], [-4, 1], [-16, .5], [-4, 0], [-24, -1], [4, -1], [20, 0]]) {
    controller.move({ x: delta });
    internal.emit("beforeModelUpdate");
    assert.equal(values[0], position);
  }
  controller.finish(false);
  target.destroy();
});

test("idle events use the configured first delay and avoid duplicate timers", () => {
  const timers = new Map(), fired = [];
  let idle = false, next = 0;
  browser.setTimeout = (callback, delay) => { timers.set(++next, {callback, delay}); return next; };
  browser.clearTimeout = timer => timers.delete(timer);
  const target = model();
  const controller = browser.window.viewerParameters.attach(target, () => {});
  const event = { group: "Leave30_15_15", after: 30000, min: 15000, max: 15000 };
  const start = () => controller.scheduleIdle([event], () => idle, group => fired.push(group));
  function advance(delay) {
    const [[id, timer]] = timers;
    assert.equal(timers.size, 1);
    assert.equal(timer.delay, delay);
    timers.delete(id);
    timer.callback();
  }
  try {
    start();
    advance(30000);
    assert.deepEqual(fired, []);
    idle = true;
    advance(1000);
    advance(15000);
    assert.deepEqual(fired, [event.group, event.group]);
    start();
    advance(30000);
    controller.cancelIdle();
    assert.equal(timers.size, 0);
  } finally {
    target.destroy();
    browser.setTimeout = setTimeout;
    browser.clearTimeout = clearTimeout;
  }
});

test("Cubism Leave keeps the one-second cadence across activity and selects the first valid group", async () => {
  const groups = {
    leave_0_2_2: [{ name: "zero threshold" }],
    leave_1_0_2: [{ name: "zero minimum" }],
    leave_1_0_0: [{ name: "zero interval" }],
    leave_1_4_2: [{ name: "inverted interval" }],
    Leave1_4_2: [{ Name: "inverted interval" }],
    leave_3_2_2: [{ name: "selected" }],
    Leave3_2_2: [{ Name: "selected" }],
    leave_1_1_1: [{ name: "later valid group" }],
    Leave1_1_1: [{ Name: "later valid group" }],
  };
  browser.fetch = async () => ({ ok: true, json: async () => ({
    root: "root", initial: "root", models: {
      root: {
        id: "legacy-leave", modern: false, model: { model: "character.moc", textures: ["texture.png"] }, resources: {}, groups,
      },
      modern: {
        id: "modern-leave", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] }, resources: {}, groups,
      },
    },
  }) });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  assert.deepEqual(Array.from(packed.idleEvents, event => event.group), ["leave_3_2_2"]);
  const modern = await graph.prepare("modern");
  assert.deepEqual(Array.from(modern.idleEvents, event => event.group), ["Leave3_2_2"]);

  const target = model(), fired = [];
  const timers = new Map();
  const controller = browser.window.viewerParameters.attach(target, () => {});
  const originalClock = browser.performance;
  const realmMath = vm.runInContext("Math", browser);
  const originalRandom = realmMath.random;
  let now = 0, idle = true;
  browser.performance = { now: () => now };
  browser.setTimeout = (callback, delay) => {
    const id = Symbol();
    timers.set(id, { callback, delay });
    return id;
  };
  browser.clearTimeout = id => timers.delete(id);
  function advance() {
    assert.equal(timers.size, 1);
    const [[id, timer]] = timers;
    assert.equal(timer.delay, 1000);
    timers.delete(id);
    now += timer.delay;
    timer.callback();
  }
  try {
    controller.scheduleIdle(packed.idleEvents, () => idle, group => fired.push([group, now]));
    for (let i = 0; i < 3; i++) advance();
    assert.deepEqual(fired, []);
    advance(); // Threshold 3 and repeat 2 become eligible on the fourth check.
    assert.deepEqual(fired, [["leave_3_2_2", 4000]]);
    advance();
    idle = false;
    advance(); // Activity at the sixth check clears the partially counted repeat.
    idle = true;
    for (let i = 0; i < 3; i++) advance();
    assert.equal(fired.length, 1);
    advance();
    assert.deepEqual(fired, [["leave_3_2_2", 4000], ["leave_3_2_2", 10000]]);
    advance();
    const [pending] = timers.keys();
    controller.resetIdleProgress(); // A short action starts and finishes between two checks.
    assert.equal(timers.has(pending), true);
    for (let i = 0; i < 3; i++) advance();
    assert.equal(fired.length, 2);
    advance();
    assert.deepEqual(fired.at(-1), ["leave_3_2_2", 15000]);
    const draws = [0, .99];
    realmMath.random = () => draws.shift() ?? 0;
    controller.scheduleIdle([{ group: "range", after: 1000, min: 1000, max: 2000, intervalGate: true }],
      () => true, group => fired.push([group, now]));
    advance();
    assert.deepEqual(fired.at(-1), ["range", 16000]);
    advance();
    assert.deepEqual(fired.at(-1), ["range", 16000]);
    advance();
    assert.deepEqual(fired.at(-1), ["range", 18000]);
    controller.cancelIdle();
    assert.equal(timers.size, 0);
  } finally {
    target.destroy();
    browser.setTimeout = setTimeout;
    browser.clearTimeout = clearTimeout;
    browser.performance = originalClock;
    realmMath.random = originalRandom;
  }
});

test("Cubism idle timing observes actions across layers while standby keeps running", async () => {
  const target = model();
  const player = viewerRuntime.motionLayers(target, {});
  const active = [];
  player.watchActionActivity(() => active.push(player.hasActiveAction()));
  try {
    await player.play({ ...motion("standby"), layer: 2, viewerGroup: "idle#2" });
    assert.equal(player.hasActiveAction(true), false);
    assert.equal(player.claimLeave(), true);
    assert.equal(player.claimLeave(), true);
    await player.play({ ...motion("base-standby"), viewerGroup: "idle" });
    assert.equal(player.claimLeave(), true);
    assert.equal(player.claimLeave(), false);
    await player.play({ ...motion("first"), layer: 1, viewerGroup: "test#1" });
    await player.play({ ...motion("second"), layer: 3, viewerGroup: "test#3" });
    assert.deepEqual(active, [true]);
    player.stop(1);
    assert.deepEqual(active, [true]);
    player.stop(3);
    assert.deepEqual(active, [true, false]);
    assert.equal(player.claimLeave(), true);
    assert.equal(player.claimLeave(), false);
    player.stop(0);
    await player.play({ ...motion("next-standby"), viewerGroup: "idle" });
    assert.equal(player.claimLeave(), true);
    assert.equal(player.claimLeave(), false);
    await player.play({ ...motion("leave"), viewerGroup: "leave_3_2_2", priority: 9 });
    assert.equal(player.hasActiveAction(), false);
    assert.equal(player.hasActiveAction(true), true);
    assert.deepEqual(active, [true, false]);
  } finally {
    target.destroy();
  }
});

test("Cubism authored duration keeps one set of completion commands per motion layer", async () => {
  const duration = 2200;
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "timed", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] },
    resources: { first: "first.motion3.json", alt: "alt.motion3.json" },
    groups: {
      First: [{ File: "first", Priority: 9, MotionDuration: duration,
        PostCommand: "start_mtn done", NextMtn: "next" }],
      Done: [{ VarFloats: [{ Name: "completed", Code: "add 1", Type: 2 }] }],
      Next: [{ VarFloats: [{ Name: "advanced", Code: "add 1", Type: 2 }] }],
      Replace: [{ File: "alt", Priority: 9 }],
      "Aside#2": [{ File: "alt", Priority: 9 }],
      Stop: [{ Command: "stop_mtn 0" }],
      Idle: [{ File: "alt", MotionDuration: 1200,
        VarFloats: [{ Name: "standby", Code: "add 1", Type: 2 }] }],
    },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const pending = new Set();
  browser.setTimeout = (callback, delay) => {
    if (delay !== duration) return setTimeout(callback, delay);
    pending.add(callback);
    return callback;
  };
  browser.clearTimeout = timer => pending.delete(timer) || clearTimeout(timer);
  try {
    for (const [interrupt, expected] of [
      ["Replace", 0], ["First", 1], ["Stop", 1], ["Aside#2", 1], ["finish", 1], ["destroy", 0],
    ]) {
      const target = model(), errors = [];
      const graph = await viewerInteraction.load("viewer.json");
      const packed = await graph.prepare("root");
      const player = viewerPlayer.create(target, packed, graph, {
        current: () => !target.destroyed, playing: () => true, error: error => errors.push(error),
      });
      try {
        player.start();
        assert.equal(player.sceneMotion({ modelId: "timed", group: "First", left: 128, hops: 1 }), true);
        await tick();
        assert.equal(pending.size, 1);
        if (interrupt === "finish") target.internalModel.motionManager.finish();
        else if (interrupt === "destroy") target.destroy();
        else assert.equal(player.trigger(interrupt), true);
        await tick();
        if (!target.destroyed) {
          target.internalModel.emit("beforeModelUpdate");
          await tick();
          assert.equal(graph.variables.get("standby") ?? 0, 0, interrupt);
        }
        const timers = [...pending];
        pending.clear();
        for (const finish of timers) finish();
        await tick();
        assert.equal(graph.variables.get("completed") ?? 0, expected, interrupt);
        assert.equal(graph.variables.get("advanced") ?? 0, expected, interrupt);
        if (interrupt === "finish" || interrupt === "Stop") {
          target.internalModel.emit("beforeModelUpdate");
          await tick();
          assert.equal(graph.variables.get("standby"), 1, interrupt);
        }
        assert.deepEqual(errors, []);
      } finally {
        player.stop();
        if (!target.destroyed) target.destroy();
      }
    }
  } finally {
    browser.setTimeout = setTimeout;
    browser.clearTimeout = clearTimeout;
  }
});

test("Cubism base standby executes eligible native rows and honors duration and group switches", async () => {
  const target = model(), errors = [];
  const manager = target.internalModel.motionManager;
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "standby", modern: true,
    model: { Moc: "character.moc3", Textures: ["texture.png"] },
    resources: { blocked: "blocked.motion3.json", standby: "standby.motion3.json" },
    groups: {
      Idle: [
        { File: "blocked", VarFloats: [{ Name: "never", Code: "greater 1", Type: 1 }] },
        { File: "standby", MotionDuration: 1200, VarFloats: [{ Name: "starts", Code: "add 1", Type: 2 }] },
      ],
      Disable: [{ Command: "motions disable Idle" }],
      Halt: [{ Command: "stop_mtn 0" }],
      Enable: [{ Command: "motions enable Idle" }],
    },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const player = viewerPlayer.create(target, packed, graph, {
    current: () => true, playing: () => true, error: error => errors.push(error),
  });
  const originalClock = browser.performance;
  let time = 10;
  browser.performance = { now: () => time };
  const frame = async () => { target.internalModel.emit("beforeModelUpdate"); await tick(); };
  try {
    player.start();
    assert.equal(manager.groups.idle, "");
    await frame();
    assert.equal(graph.variables.get("starts"), 1);
    assert.equal(manager.events.length, 1);
    const standby = packed.dragMotion("Idle", player.parameters.state).find(step => step.motion);
    assert.equal(standby.motionDuration, 1200);
    assert.equal(manager.events[0], standby.motion);
    manager.finish();
    time = 650;
    await frame();
    assert.equal(graph.variables.get("starts"), 1);
    assert.equal(player.trigger("Disable"), true);
    await tick();
    assert.equal(player.parameters.state.motionEnabled.get(packed.key + "/idle"), false);
    assert.equal(manager.state.currentGroup, standby.motion);
    assert.equal(player.trigger("Halt"), true);
    await tick();
    assert.equal(manager.state.currentGroup, undefined);
    time = 1450;
    await frame();
    assert.equal(graph.variables.get("starts"), 1);
    assert.equal(player.trigger("Enable"), true);
    await tick();
    assert.equal(player.parameters.state.motionEnabled.get(packed.key + "/idle"), true);
    time = 2050;
    await frame();
    assert.equal(graph.variables.get("starts"), 2);
    assert.deepEqual(errors, []);
  } finally {
    player.stop();
    target.destroy();
    browser.performance = originalClock;
  }
});

test("workshop timed events use a separate clock and choose one eligible action on overlap", async () => {
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "ticking", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] }, resources: {},
    groups: {
      Tick: [{ Name: "EveryMinute", Text: "one minute" }],
      tick_2: [{ Name: "EveryTwoMinutes", Text: "two minutes" }],
      Tick60: [{ Name: "EveryHour", Text: "one hour" }],
      Tick0: [{ Text: "invalid" }],
      Tick61: [{ Text: "invalid" }],
      "Tick2#3": [{ Text: "invalid" }],
    },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const root = await graph.prepare("root");
  assert.deepEqual(Array.from(root.tickEvents, ({ group, minutes }) => [group, minutes]),
    [["Tick", 1], ["tick_2", 2], ["Tick60", 60]]);
  const target = model();
  const controller = browser.window.viewerParameters.attach(target, () => {});
  const { state } = controller;
  const fired = [], timers = new Map();
  let clock = 0, visible = true;
  browser.performance = { now: () => clock };
  browser.setTimeout = (callback, duration) => {
    const id = Symbol();
    timers.set(id, { callback, duration });
    return id;
  };
  browser.clearTimeout = id => timers.delete(id);
  function advance(time, delay) {
    assert.equal(timers.size, 1);
    const [[id, scheduled]] = timers;
    assert.equal(scheduled.duration, delay);
    timers.delete(id);
    clock = time;
    scheduled.callback();
  }
  try {
    controller.scheduleTicks(root.tickEvents, () => visible, groups => {
      const steps = root.tickMotion(groups, state);
      assert.equal(steps.filter(step => step.event).length, 1);
      fired.push(steps.find(step => step.caption).caption);
    });
    advance(60000, 60000);
    state.motionEnabled.set("root/tick", false);
    advance(120000, 60000);
    assert.deepEqual(fired, ["one minute", "two minutes"]);
    visible = false;
    advance(180000, 60000);
    visible = true;
    advance(480000, 60000);
    assert.deepEqual(fired, ["one minute", "two minutes", "two minutes"]);
    assert.equal(root.tickMotion(["Tick", "tick_2"], state).length, 2);
    target.destroy();
    assert.equal(timers.size, 0);
  } finally {
    if (!target.destroyed) target.destroy();
    browser.setTimeout = setTimeout;
    browser.clearTimeout = clearTimeout;
    browser.performance = performance;
  }
});

test("Cubism selects an eligible language and time for menu, panel and tick events", async () => {
  const outside = new Date(2027, 0, 1, 0, 2).getTime();
  const inside = new Date(2027, 0, 1, 0, 1, 59).getTime();
  let time = outside;
  const fallback = {Name: "Fallback", Text: "ordinary", Ignorable: true, Weight: 999};
  const special = {Name: "Midnight", Text: "special", TimeLimit: {Month: 12, Day: 31, Hour: 23, Minute: 58, Sustain: 4}};
  const descriptor = {root: "root", initial: "root", models: {root: {
    id: "calendar", modern: true, model: {Moc: "character.moc3", Textures: ["texture.png"]},
    resources: {"timed.motion3.json": "resolved.motion3.json"},
    groups: {
      Tick: [special, fallback],
      Tick_2: [fallback, special],
      Menu: [fallback, {...special, Language: "en"}],
      Panel: [{...special, File: "timed.motion3.json"}],
    },
  }}};
  const oldDate = browser.Date;
  const target = model();
  try {
    browser.Date = class extends Date { static now() { return time; } };
    browser.Math = Object.assign(Object.create(Math), {random: () => .5});
    browser.fetch = async () => ({ok: true, json: async () => descriptor});
    const root = await (await viewerInteraction.load("viewer.json")).prepare("root");
    const {state} = browser.window.viewerParameters.attach(target, () => {});
    state.language = "en";
    const caption = steps => steps.find(step => step.caption)?.caption;
    assert.equal(caption(root.dragMotion("Menu", state)), "ordinary");
    assert.equal(caption(root.tickMotion(["Tick"], state)), "ordinary");
    assert.equal(root.panelAction("plain/resolved.motion3.json", state), null);
    time = inside;
    assert.equal(caption(root.dragMotion("Menu", state)), "special");
    assert.equal(caption(root.tickMotion(["Tick"], state)), "special");
    assert.equal(caption(root.tickMotion(["Tick_2"], state)), "ordinary");
    assert.ok(root.panelAction("plain/resolved.motion3.json", state).some(step => step.motion));
  } finally {
    target.destroy();
    browser.Date = oldDate;
    delete browser.Math;
  }
});

test("workshop parameter loops mix by frame, support named toggles and yield to locks", async () => {
  const target = model(), internal = target.internalModel;
  const ids = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
  const values = Array(ids.length).fill(0);
  const errors = [];
  Object.assign(internal.coreModel, {
    getParamCount: () => ids.length,
    getParamIndex: id => ids.indexOf(id),
    getParamMin: () => -10,
    getParamMax: () => 10,
    getParamFloat: index => values[index],
    setParamFloat: (index, value) => { values[index] = value; },
  });
  browser.fetch = async () => ({ ok: true, json: async () => ({
    root: "root", initial: "root", models: { root: {
      id: "loops", modern: true, model: { Moc: "a.moc3", Textures: ["a.png"] }, resources: {},
      nativeOptions: { controllers: { param_loop: { items: [
        { name: "Eye Loop", ids: ["A", "Missing"], duration: 100, min_value: 0, max_value: 4,
          min_interval: 20, max_interval: 20, weight: .5 },
        { Id: "B", Duration: 100, Type: 3, MinValue: 0, MaxValue: 4, BlendMode: 1 },
        { Id: "C", Duration: 100, Type: 4, MinValue: 0, MaxValue: 4, BlendMode: 2 },
        { Id: "D", Duration: 100, Type: 5, MinValue: 0, MaxValue: 4 },
        { Id: "E", Duration: 100, Type: 1, MinValue: 0, MaxValue: 4, Enabled: false, TimeSync: true },
        { Id: "F", Type: 2, MinValue: 0, MaxValue: 4 },
        { Id: "G", Duration: 100, MinValue: 0, MaxValue: 4, TimeSync: true },
        { Id: "H", Duration: 0 },
        { Id: "I", Duration: 100, Type: 4, MinValue: 0, MaxValue: 4, Enabled: false },
      ] } } },
      groups: {
        Disable: [{ Command: "param_loop disable Eye\\ Loop" }],
        Enable: [{ Command: "param_loop enable Eye\\ Loop" }],
        DisableSine: [{ Command: "param_loop disable E" }],
        EnableSine: [{ Command: "param_loop enable E" }],
        DisableSync: [{ Command: "param_loop disable G" }],
        EnableSync: [{ Command: "param_loop enable G" }],
        FirstEnable: [{ Command: "param_loop enable I" }],
        Lock: [{ Command: "parameters lock A 7 0" }],
        Unlock: [{ Command: "parameters unlock A" }],
        DisableAll: [{ Command: "param_loop disable" }],
      },
    } },
  }) });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const player = viewerPlayer.create(target, packed, graph, {
    current: () => true, playing: () => true, error: error => errors.push(error),
  });
  let time = 0;
  browser.performance = { now: () => time };
  browser.Date = { now: () => 40 };
  const random = [.25, .25, .75, .75];
  browser.Math = Object.create(Math);
  browser.Math.random = () => random.shift() ?? .25;
  function frame(at) {
    time = at;
    values.fill(2);
    internal.emit("beforeModelUpdate");
    return values.map(value => Math.round(value * 100) / 100);
  }
  try {
    assert.deepEqual(frame(0), [1, 2, 8, 4, 2, 1, 1.6, 2, 2]);
    player.trigger("EnableSine"); await tick();
    player.trigger("FirstEnable"); await tick();
    assert.deepEqual(frame(25), [1.5, 4, 6, 2, 4, 1.01, 2.6, 2, 3]);
    assert.equal(frame(75)[5], 1.12);
    assert.equal(frame(100)[5], 1.21);
    assert.equal(frame(119)[0], 3);
    assert.equal(frame(120)[0], 1);
    player.trigger("Disable"); await tick();
    player.trigger("DisableSine"); await tick();
    player.trigger("DisableSync"); await tick();
    const disabled = frame(170);
    assert.equal(disabled[0], 2);
    assert.equal(disabled[4], 2);
    player.trigger("Enable"); await tick();
    player.trigger("EnableSine"); await tick();
    player.trigger("EnableSync"); await tick();
    const resumed = frame(171);
    assert.equal(resumed[0], 2.02);
    assert.equal(resumed[4], .06);
    assert.equal(resumed[6], .44);
    player.trigger("Lock"); await tick();
    assert.equal(frame(200)[0], 7);
    player.trigger("Unlock"); await tick();
    assert.equal(frame(221)[0], 3);
    player.trigger("DisableAll"); await tick();
    assert.deepEqual(frame(222), [2, 2, 2, 2, 2, 2, 2, 2, 2]);
    assert.deepEqual(errors, []);
  } finally {
    player.stop();
    target.destroy();
    browser.performance = performance;
    delete browser.Date;
    delete browser.Math;
  }
});

test("linear parameter loops retain their chosen random intervals while output is disabled", () => {
  const target = model(), internal = target.internalModel;
  let value = 0, time = 0;
  const draws = [.2, .6, .4];
  Object.assign(internal.coreModel, {
    getParamCount: () => 1, getParamIndex: () => 0, getParamMin: () => 0, getParamMax: () => 4,
    getParamFloat: () => value, setParamFloat: (_, next) => { value = next; },
  });
  browser.performance = { now: () => time };
  browser.Math = Object.create(Math);
  browser.Math.random = () => draws.shift();
  const controller = browser.window.viewerParameters.attach(target, () => {}, undefined, { Items: [
    { Name: "Pulse", Ids: ["A"], Duration: 100, MinValue: 0, MaxValue: 4, MinInterval: 0, MaxInterval: 100, Enabled: false },
  ] });
  const frame = at => {
    time = at;
    value = 0;
    internal.emit("beforeModelUpdate");
    return Number(value.toFixed(2));
  };
  const setEnabled = enabled => controller.parameterLoopCommand({ name: "Pulse", enabled });
  try {
    assert.equal(frame(15), 0);
    assert.equal(draws.length, 3);
    setEnabled(true);
    assert.equal(frame(20), 0);
    assert.equal(frame(60), 1.6);
    setEnabled(false);
    assert.equal(frame(150), 0);
    assert.equal(draws.length, 1);
    assert.equal(frame(260), 0);
    setEnabled(true);
    assert.equal(frame(265), 4);
    assert.equal(frame(301), .04);
    assert.equal(draws.length, 0);
  } finally {
    target.destroy();
    browser.performance = performance;
    delete browser.Math;
  }
});

test("submodel variables and audio follow the actor addressed by a motion", async () => {
  const parts = (id, groups) => ({
    id, groups, modern: true, model: { Moc: "a.moc3", Textures: ["a.png"] }, resources: {},
  });
  const assign = (name, value) => [{ VarFloats: [{ Name: name, Code: "assign " + value }] }];
  const command = Command => [{ Command }];
  const config = {
    root: "root.model3.json", initial: "root.model3.json", models: {
      "root.model3.json": parts("parent-id", {
        Init: assign("score", 3),
        Add: command("add_submodel child.model3.json 1"),
        Remove: command("remove_submodel child.model3.json"),
        Send: command("start_mtn child-id ChildWrite"),
        ParentWrite: assign("parentOnly", 7),
      }),
      "child.model3.json": parts("child-id", {
        ChildWrite: [{ ...assign("score", 12)[0], Sound: "voice", PostCommand: "start_mtn parent-id ParentWrite" }],
      }),
    },
  };
  config.models["child.model3.json"].resources.voice = "child.wav";
  browser.fetch = async () => ({ ok: true, json: async () => config });
  for (const share of [true, false]) {
    const target = model(), children = [], errors = [], voiceModels = [];
    const saved = {};
    const storage = { saved, update(scope, changes) {
      saved[scope] = { ...saved[scope], ...changes };
    } };
    browser.PIXI.live2d.Live2DModel = { from: async () => model() };
    const graph = await viewerInteraction.load("viewer.json", undefined, share, storage);
    const packed = await graph.prepare(config.root);
    const player = viewerPlayer.create(target, packed, graph, {
      current: () => true, playing: () => true,
      addChild: child => children.push(child), error: error => errors.push(error),
      sound: (_, current, owner) => { if (current()) voiceModels.push(owner); },
    });
    try {
      player.trigger("Init"); await tick();
      player.trigger("Send"); await tick();
      assert.equal(graph.variables.get("score"), 3);
      assert.equal(graph.variables.has("parentOnly"), false);
      assert.deepEqual(voiceModels, []);
      player.trigger("Add"); await tick();
      assert.equal(children.length, 1);
      player.trigger("Send"); await tick();
      const child = graph.variablesForChild("child.model3.json");
      assert.equal(child.get("score"), 12);
      assert.equal(graph.variables.get("score"), share ? 12 : 3);
      assert.equal(graph.variables.get("parentOnly"), 7);
      assert.equal(child.has("parentOnly"), share);
      const reopened = await viewerInteraction.load("viewer.json", undefined, share, storage);
      assert.equal(reopened.variables.get("score"), share ? 12 : 3);
      assert.equal(reopened.variablesForChild("child.model3.json").get("score"), 12);
      const resumedState = { previous: new Map(), variables: reopened.variables };
      viewerInteraction.applyEvent(resumedState, {
        owner: config.root, name: "Resume", rules: [{ name: "score", op: "init", value: "99" }],
      }, () => {});
      assert.equal(reopened.variables.get("score"), share ? 12 : 3);
      assert.deepEqual(voiceModels, [children[0]]);
      player.trigger("Remove"); await tick();
      assert.equal(children[0].destroyed, true);
      player.trigger("Add"); await tick();
      assert.equal(children.length, 2);
      assert.equal(child.get("score"), 12);
      assert.deepEqual(errors, []);
    } finally {
      player.stop();
      target.destroy();
      for (const child of children) if (!child.destroyed) child.destroy();
    }
  }
});

test("native hit-area release uses the highest visible area and keeps its authored group", async () => {
  const descriptor = { root: "root", initial: "root", models: { root: {
    id: "release", modern: true, model: { Moc: "character.moc3", Textures: ["texture.png"] },
    resources: {},
    areas: [
      { Name: "disabled", Id: "disabled", Order: 20, UpMtn: "release", Enabled: false },
      { Name: "front", Id: "front", Order: 10 },
      { Name: "prop", Id: "prop", Order: 5, UpMtn: "release" },
    ],
    groups: { release: [{ Text: "released" }] },
  } } };
  browser.fetch = async () => ({ ok: true, json: async () => descriptor });
  const graph = await viewerInteraction.load("viewer.json");
  const packed = await graph.prepare("root");
  const target = model();
  target.hitTest = () => ["disabled", "front", "prop"];
  target.internalModel.hitAreas = {};
  const previousRoleTouch = browser.window.roleTouch;
  browser.window.roleTouch = { modelPoint: () => ({ x: 0, y: 0 }) };
  try {
    assert.equal(packed.releaseAt(target, 0, 0, () => true), undefined);
    const release = packed.releaseAt(target, 0, 0, area => area.name !== "front");
    assert.equal(release.name, "prop");
    assert.equal(release.upMotion, "release");
    assert.equal(packed.dragMotion(release.upMotion)[0].caption, "released");
  } finally {
    browser.window.roleTouch = previousRoleTouch;
    target.destroy();
  }
});
