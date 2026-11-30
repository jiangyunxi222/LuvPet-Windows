(() => {
  "use strict";

  const regions = ["menu", "expression", "voice", "left", "right", "body", "wardrobe"];
  const bands = ["menu", "left", "right"];

  function modelPoint(model, x, y, normalized) {
    const point = model.toModelPosition(new PIXI.Point(x, y));
    if (normalized) {
      const { originalWidth, originalHeight, pixelsPerUnit } = model.internalModel;
      point.x = (point.x - originalWidth / 2) / pixelsPerUnit;
      point.y = (point.y - originalHeight / 2) / pixelsPerUnit;
    }
    return point;
  }

  function create(costume, viewer, useAppMenu) {
    if (viewer) return {
      hit: (model, x, y, _opaque, controller) => viewer.hit(model, x, y, !useAppMenu(), controller?.canHit),
      boxes: (model, controller) => viewer.touchBoxes(model, controller?.canHit),
      resolve(region, opaque, state) {
        const tap = !region && viewer.hasTap && opaque();
        if (!useAppMenu() && (region || tap)) {
          const menu = viewer.nativeMenu(region);
          if (menu) return { kind: "native-menu", menu,
            steps: menu.texture ? null : viewer.nativeMenuSteps(region, state) };
        }
        if (region === "menu" && viewer.hasMenu || tap && viewer.hasTapMenu) return { kind: "menu", viewer: true };
        if (!region && !tap) return;
        const action = viewer.choose(region, state);
        if (action) return { kind: "viewer", action };
      },
    };
    const bounds = costume.hitRegions || {};
    return {
      hit(model, x, y, opaque) {
        const point = modelPoint(model, x, y, costume.cubism3);
        const region = regions.find(name => {
          const box = bounds[name];
          return box && point.x >= box[0] && point.x <= box[2] && point.y >= box[1] && point.y <= box[3];
        });
        if (region || !costume.cubism3) return region;
        // Wide sleeves and instruments can extend past the catalog rectangle.
        const band = bands.find(name => {
          const box = bounds[name];
          if (!box || point.y < box[1] || point.y > box[3]) return false;
          return name === "menu" || (name === "left" ? point.x > box[2] : point.x < box[0]);
        });
        if (band && opaque()) return band;
      },
      boxes: () => regions.map(name => ({ box: bounds[name], normalized: costume.cubism3 })),
      resolve(region) {
        if (region === "menu") return { kind: "menu", viewer: false };
        if (region) return { kind: "catalog", region };
      },
    };
  }

  window.roleTouch = { create, modelPoint };
})();
