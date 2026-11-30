(() => {
  "use strict";

  const commands = { action: "动作循环", voice: "语音循环", costume: "衣装循环",
    reset: "恢复待机", close: "关闭菜单", dismiss: "关闭菜单" };

  function render(element, page, loops, activate, dismiss) {
    const { buttons, texture, normalized } = page;
    let bounds;
    if (texture) {
      bounds = [Math.min(...buttons.map(button => button.box[0])), Math.min(...buttons.map(button => button.box[1])),
        Math.max(...buttons.map(button => button.box[2])), Math.max(...buttons.map(button => button.box[3]))];
    }
    element.classList.toggle("viewer-menu-atlas", Boolean(bounds));
    const scrollTop = element.querySelector(".viewer-menu-options")?.scrollTop ?? 0;
    element.replaceChildren();
    let options = element;
    if (!bounds) {
      const heading = document.createElement("div");
      heading.className = "viewer-menu-heading";
      if (page.title) {
        const title = document.createElement("p");
        title.textContent = page.title;
        heading.append(title);
      }
      const close = document.createElement("button");
      close.className = "viewer-menu-close";
      close.type = "button";
      close.ariaLabel = "关闭菜单";
      close.textContent = "×";
      close.onclick = dismiss;
      heading.append(close);
      options = document.createElement("div");
      options.className = "viewer-menu-options";
      element.append(heading, options);
    }
    const state = ["action", "voice", "costume"].map(kind => loops.has(kind) ? "1" : "0").join("");
    const image = page.states?.[state] ?? texture;
    for (const entry of buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.onclick = () => activate(entry);
      if (bounds) {
        const [left, top, right, bottom] = entry.box;
        const [u0, v0, u1, v1] = entry.uv;
        const width = bounds[2] - bounds[0], height = bounds[3] - bounds[1];
        const u = u1 - u0, v = v1 - v0;
        button.ariaLabel = commands[entry.id] || entry.label;
        button.style.left = (left - bounds[0]) * 100 / width + "%";
        button.style.top = (top - bounds[1]) * 100 / height + "%";
        button.style.width = (right - left) * 100 / width + "%";
        button.style.height = (bottom - top) * 100 / height + "%";
        button.style.backgroundImage = "url(" + JSON.stringify(image) + ")";
        button.style.backgroundSize = 100 / u + "% " + 100 / v + "%";
        button.style.backgroundPosition = (u < 1 ? 100 * u0 / (1 - u) : 0) + "% " +
          (v < 1 ? 100 * v0 / (1 - v) : 0) + "%";
      } else {
        button.textContent = entry.label;
      }
      options.append(button);
    }
    if (!bounds) options.scrollTop = scrollTop;
    return bounds && { box: bounds, normalized };
  }

  function hitBounds(model, area, surface, screen, modern) {
    if (!area || !screen.width || !screen.height) return;
    const internal = model.internalModel;
    const normalized = Boolean(area.box && modern);
    let box = area.box;
    if (!box) {
      const drawable = internal.hitAreas[area.name]?.index;
      if (!Number.isInteger(drawable)) return;
      const { x, y, width, height } = internal.getDrawableBounds(drawable);
      box = [x, y, x + width, y + height];
    }
    const [left, top, right, bottom] = box;
    const corners = [[left, top], [left, bottom], [right, top], [right, bottom]].map(([x, y]) => {
      const point = new PIXI.Point(
        normalized ? x * internal.pixelsPerUnit + internal.originalWidth / 2 : x,
        normalized ? y * internal.pixelsPerUnit + internal.originalHeight / 2 : y);
      internal.localTransform.apply(point, point);
      model.worldTransform.apply(point, point);
      return {
        x: surface.left + point.x * surface.width / screen.width,
        y: surface.top + point.y * surface.height / screen.height,
      };
    });
    return {
      left: Math.min(...corners.map(point => point.x)),
      right: Math.max(...corners.map(point => point.x)),
      top: Math.min(...corners.map(point => point.y)),
      bottom: Math.max(...corners.map(point => point.y)),
    };
  }

  function beside(anchor, width, height, area) {
    const margin = 4, gap = 8;
    const left = area.x + margin, right = area.x + area.width - margin;
    const top = area.y + margin, bottom = area.y + area.height - margin;
    const centerX = (anchor.left + anchor.right - width) / 2;
    const centerY = (anchor.top + anchor.bottom - height) / 2;
    const leading = anchor.left - gap - width, trailing = anchor.right + gap;
    const above = anchor.top - gap - height, below = anchor.bottom + gap;
    let x = centerX, y = centerY;
    if (trailing + width <= right) x = trailing;
    else if (leading >= left) x = leading;
    else if (below + height <= bottom) y = below;
    else if (above >= top) y = above;
    else x = right - anchor.right >= anchor.left - left ? trailing : leading;
    return { x: Math.max(left, Math.min(x, right - width)), y: Math.max(top, Math.min(y, bottom - height)) };
  }

  window.viewerMenu = { render, hitBounds, beside };
})();
