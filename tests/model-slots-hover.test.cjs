const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

test("Scene hover follows the uppermost slot without redirecting an active press", async () => {
  const nodes = [], messages = [], primary = [];
  const host = {append: node => nodes.push(node), getBoundingClientRect: () => ({left: 100, top: 200})};
  const window = {};
  let receive;
  const table = new Map([["#model-slots-layer", host], ["#model-slots-dialog", {querySelectorAll: () => []}],
    ["#stage", {addEventListener() {}}]]);
  const document = {createElement() {
    const node = {setAttribute() {}, remove() {}, contentWindow: {postMessage(message) {
      if (message.type === "luvpet-slot-pointer") messages.push([node.title, message.action]);
    }}};
    return node;
  }};
  const script = fs.readFileSync(path.join(__dirname, "../panel/web/model-slots.js"), "utf8");
  vm.runInNewContext(script, {
    window, document, view: {state: {role: true}}, addEventListener: (_type, callback) => { receive = callback; },
    $: selector => table.get(selector) ?? {}, safely: callback => callback, api: async () => [],
    forwardSpinePointer: action => primary.push(action),
  });
  await Promise.resolve();
  const slots = window.modelSlots;
  const roles = [{slot: 1, port: 10001, name: "lower"}, {slot: 2, port: 10002, name: "upper"}];
  slots.render(roles);
  const bounds = [{left: 0, top: 0, right: 60, bottom: 60}, {left: 20, top: 10, right: 70, bottom: 50}];
  for (const [index, node] of nodes.entries()) {
    receive({origin: new URL(node.src).origin, source: node.contentWindow,
      data: {type: "luvpet-slot-bounds", regions: [bounds[index]], ready: true}});
  }
  const overlap = {x: 125, y: 220}, lower = {x: 105, y: 220};
  assert.equal(slots.hoverAt(overlap), true);
  assert.equal(slots.forward("down", overlap), true);
  assert.equal(slots.hoverAt(lower), true);
  slots.forward("move", lower);
  slots.forward("up", lower);
  assert.equal(slots.hoverAt(null), false);
  assert.deepEqual(messages, [["upper", "hover"], ["upper", "down"], ["upper", "leave"], ["lower", "hover"],
    ["upper", "move"], ["upper", "up"], ["lower", "leave"]]);
  assert.deepEqual(primary, ["leave"]);
  slots.hoverAt(overlap);
  slots.render([roles[0]]);
  assert.equal(slots.ownsHover, false);
  assert.equal(slots.hoverAt(overlap), true);
  assert.deepEqual(messages.at(-1), ["lower", "hover"]);
});
