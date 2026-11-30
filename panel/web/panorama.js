"use strict";

window.createPanoramaLayer = function createPanoramaLayer(node, video, onError) {
  const canvas = document.createElement("canvas");
  const media = document.createElement(video ? "video" : "img");
  if (video) { media.muted = true; media.loop = true; media.playsInline = true; }
  node.append(canvas);
  const options = { alpha: true, antialias: false, powerPreference: "low-power" };
  const modern = canvas.getContext("webgl2", options);
  const gl = modern || canvas.getContext("webgl", options);
  let program, texture, buffer, frame, source, loaded = false, active = false, disposed = false;
  let view, zoom, aspect, yaw = 0, pitch = 0, fieldOfView = 1;

  function shader(type, code) {
    const result = gl.createShader(type);
    if (modern) {
      code = code.replace(/\bvarying\b/g, type === gl.VERTEX_SHADER ? "out" : "in");
      if (type === gl.VERTEX_SHADER) code = code.replace(/\battribute\b/g, "in");
      else code = code.replace("precision mediump float;", "precision mediump float;\nout vec4 pixel;")
        .replace("gl_FragColor", "pixel").replace("texture2D(", "texture(");
      code = "#version 300 es\n" + code;
    }
    gl.shaderSource(result, code);
    gl.compileShader(result);
    if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
      gl.deleteShader(result);
      throw new Error("无法渲染全景背景");
    }
    return result;
  }

  if (gl) {
    const vertex = shader(gl.VERTEX_SHADER, `
      attribute vec2 position;
      varying vec2 point;
      void main() { point = position; gl_Position = vec4(position, 0.0, 1.0); }
    `);
    const fragment = shader(gl.FRAGMENT_SHADER, `
      precision mediump float;
      varying vec2 point;
      uniform sampler2D panorama;
      uniform vec2 view;
      uniform float zoom;
      uniform float aspect;
      void main() {
        vec3 ray = normalize(vec3(point.x * aspect * zoom, point.y * zoom, 1.0));
        float cp = cos(view.y), sp = sin(view.y);
        float y = ray.y * cp + ray.z * sp;
        float z = ray.z * cp - ray.y * sp;
        float u = fract(.5 + (atan(ray.x, z) + view.x) / 6.283185);
        float v = .5 - asin(clamp(y, -1.0, 1.0)) / 3.141593;
        gl_FragColor = texture2D(panorama, vec2(u, v));
      }
    `);
    program = gl.createProgram();
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    gl.deleteShader(vertex); gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("无法渲染全景背景");
    gl.useProgram(program);
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const index = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, 2, gl.FLOAT, false, 0, 0);
    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    view = gl.getUniformLocation(program, "view");
    zoom = gl.getUniformLocation(program, "zoom");
    aspect = gl.getUniformLocation(program, "aspect");
  } else {
    canvas.remove();
    node.append(media);
    media.style.cssText = "width:100%;height:100%;object-fit:cover";
  }

  function render() {
    frame = undefined;
    if (!active || !loaded || disposed || !gl || gl.isContextLost()) return;
    const width = node.clientWidth, height = node.clientHeight;
    if (width > 0 && height > 0) {
      const scale = Math.min(devicePixelRatio || 1, 1920 / Math.max(width, height));
      const targetWidth = Math.max(1, Math.round(width * scale)), targetHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width !== targetWidth) canvas.width = targetWidth;
      if (canvas.height !== targetHeight) canvas.height = targetHeight;
      gl.viewport(0, 0, targetWidth, targetHeight);
      try {
        if (video || source !== media.src) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, media);
          source = media.src;
        }
        gl.uniform2f(view, yaw, pitch);
        gl.uniform1f(zoom, fieldOfView);
        gl.uniform1f(aspect, width / height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } catch { onError(); return; }
    }
    if (video && typeof media.requestVideoFrameCallback === "function") {
      frame = { video: true, id: media.requestVideoFrameCallback(render) };
    } else if (video) schedule();
  }

  function cancel() {
    if (!frame) return;
    if (frame.video) media.cancelVideoFrameCallback(frame.id);
    else cancelAnimationFrame(frame.id);
    frame = undefined;
  }
  function schedule() {
    if (!frame && active && loaded && gl) frame = { id: requestAnimationFrame(render) };
  }
  const observer = new ResizeObserver(() => { cancel(); schedule(); });
  observer.observe(node);
  media.addEventListener(video ? "loadeddata" : "load", () => { loaded = true; schedule(); });
  media.addEventListener("error", onError);

  return {
    set src(url) {
      if (media.getAttribute("src") === url) return;
      loaded = false;
      source = null;
      media.src = url;
      if (video && active) media.play().catch(() => {});
    },
    get ready() { return loaded; },
    update(layer, visible) {
      yaw = (layer.x * 180 + layer.rotation) * Math.PI / 180;
      pitch = Math.max(-1.4, Math.min(1.4, layer.y * Math.PI));
      fieldOfView = .75 / Math.max(.3, layer.scale);
      if (active !== visible && video) {
        if (visible) media.play().catch(() => {});
        else media.pause();
      }
      active = visible;
      cancel(); schedule();
    },
    dispose() {
      disposed = true;
      cancel(); observer.disconnect();
      media.removeEventListener("error", onError);
      if (video) media.pause();
      media.removeAttribute("src");
      if (video) media.load();
      if (gl) { gl.deleteTexture(texture); gl.deleteBuffer(buffer); gl.deleteProgram(program); }
    },
  };
};
