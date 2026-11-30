"use strict";

window.sceneWidgets = {
  clocks: { clock: "数字时钟", analog: "指针时钟", calendar: "桌面日历", reminder: "便签提醒", resources: "资源监视", music: "音频播放器" },
  playing: new Map(),
  get analyser() { return [...this.playing.entries()].find(([player]) => !player.paused)?.[1]; },
  create(node, layer) {
    const sheet = document.createElement("div");
    sheet.className = `scene-widget widget-${layer.widget}`;
    node.append(sheet);
    const now = () => new Date();
    let timer, pending = false;
    const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
    const calendar = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", weekday: "long" });
    let player, play, musicSource, musicAnalyser;
    if (layer.widget === "music") {
      player = new Audio(`/api/scene-media/${encodeURIComponent(layer.media)}`);
      play = document.createElement("button");
      play.textContent = "♫ 播放";
      play.type = "button";
      play.addEventListener("click", async () => {
        if (player.paused) {
          try {
            await enableAudio();
            if (!musicSource) {
              musicSource = audioContext.createMediaElementSource(player);
              musicAnalyser = audioContext.createAnalyser();
              musicAnalyser.fftSize = 256;
              musicSource.connect(musicAnalyser).connect(audioContext.destination);
              window.sceneWidgets.playing.set(player, musicAnalyser);
            }
            await player.play();
          } catch { play.textContent = "无法播放"; return; }
        } else player.pause();
        await render();
      });
      sheet.append(play);
    }
    if (layer.widget === "analog") {
      const dial = document.createElement("span");
      dial.className = "scene-dial";
      dial.append(...["hours", "minutes", "seconds"].map(name => {
        const hand = document.createElement("i");
        hand.dataset.hand = name;
        return hand;
      }));
      sheet.append(dial);
    }
    async function render() {
      const date = now();
      if (layer.widget === "clock") sheet.textContent = clock.format(date);
      if (layer.widget === "calendar") sheet.textContent = calendar.format(date);
      if (layer.widget === "reminder") sheet.textContent = layer.text || "便签";
      if (layer.widget === "analog") {
        sheet.querySelector('[data-hand="hours"]').style.rotate = `${date.getHours() * 30 + date.getMinutes() * .5}deg`;
        sheet.querySelector('[data-hand="minutes"]').style.rotate = `${date.getMinutes() * 6}deg`;
        sheet.querySelector('[data-hand="seconds"]').style.rotate = `${date.getSeconds() * 6}deg`;
      }
      if (layer.widget === "music") {
        play.textContent = player.paused ? "♫ 播放" : `暂停 ${Math.floor(player.currentTime / 60)}:${String(Math.floor(player.currentTime % 60)).padStart(2, "0")}`;
      }
      if (layer.widget === "resources" && !pending) {
        pending = true;
        try {
          const data = await window.desktopPet?.systemMetrics();
          if (data) sheet.textContent = `CPU ${data.cpu}% · 内存 ${data.memory}%`;
        } catch { sheet.textContent = "资源数据不可用"; }
        finally { pending = false; }
      }
    }
    return {
      update(next, visible) {
        layer = next;
        if (visible) {
          if (!timer) { void render(); timer = setInterval(render, layer.widget === "resources" ? 2000 : 1000); }
          else if (layer.widget === "reminder") void render();
        } else pause();
      },
      dispose() {
        pause();
        if (player) {
          window.sceneWidgets.playing.delete(player);
          musicSource?.disconnect();
          musicAnalyser?.disconnect();
          player.removeAttribute("src");
          player.load();
        }
      },
    };
    function pause() { clearInterval(timer); timer = undefined; player?.pause(); }
  },
};
