"""Local bridge for the documented ViewerEX WebSocket message envelope."""

import base64
import json
import math
import re
import threading
import uuid
import zipfile
from pathlib import Path

from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

FILE_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".mp4": "video/mp4",
    ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv",
    ".html": "text/html", ".htm": "text/html", ".xhtml": "text/html",
}
EFFECTS = {100100: "rain", 100110: "snow"}
MAX_AUDIO = 8 * 1024 * 1024
MAX_MESSAGE = 12 * 1024 * 1024


def integer(value, label, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{label}无效")
    return value


def text(value, label, limit=4000):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f"{label}无效")
    return value


def local_file(value, suffixes):
    file = Path(text(value, "文件路径", 16000))
    if not file.is_absolute() or not re.fullmatch(r"[a-zA-Z]:", file.drive):
        raise ValueError("请输入本机文件的绝对路径")
    file = file.resolve(strict=True)
    if not re.fullmatch(r"[a-zA-Z]:", file.drive) or file.suffix.lower() not in suffixes or not file.is_file():
        raise ValueError("文件格式不受支持")
    return file


def audio_type(data):
    if data.startswith(b"RIFF") and data[8:12] == b"WAVE":
        return "audio/wav"
    if data.startswith(b"OggS"):
        return "audio/ogg"
    if data.startswith(b"ID3") or len(data) > 1 and data[0] == 255 and data[1] & 224 == 224:
        return "audio/mpeg"
    raise ValueError("请选择 MP3、OGG 或 WAV 音频")


def json_message(raw):
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError("消息必须为 JSON 对象")
    return value


class ExApi:
    def __init__(self, panel):
        self.panel = panel
        self.guard = threading.RLock()
        self.server = None
        self.port = None
        self.clients = set()
        self.listeners = set()
        self.choices = {}
        self.choices_by_target = {}
        self.media = {}
        self.screens = []

    def configure(self, enabled):
        with self.guard:
            if enabled and self.server is None:
                def request(connection, message):
                    if message.path != "/api":
                        return connection.respond(404, "Not found")

                for port in range(10086, 10106):
                    try:
                        server = serve(self.receive, "127.0.0.1", port, origins=[None], compression=None,
                                       max_size=MAX_MESSAGE, max_queue=4, open_timeout=5, close_timeout=1,
                                       process_request=request)
                        break
                    except OSError:
                        continue
                else:
                    raise ValueError("本机 ExAPI 端口暂不可用")
                self.server, self.port = server, port
                threading.Thread(target=server.serve_forever, daemon=True).start()
            if enabled:
                return self.port
            server, self.server, self.port = self.server, None, None
            clients = tuple(self.clients)
            self.choices.clear()
            self.choices_by_target.clear()
        for client in clients:
            client.close(1001)
        if server:
            server.shutdown()
        return None

    def receive(self, connection):
        with self.guard:
            if self.server is None or len(self.clients) >= 8:
                connection.close(1013)
                return
            self.clients.add(connection)
        try:
            for raw in connection:
                request = {}
                try:
                    if not isinstance(raw, str):
                        raise ValueError("请发送 JSON 文本")
                    request = json_message(raw)
                    reply = self.dispatch(connection, request)
                    if reply is not None:
                        connection.send(json.dumps(reply, ensure_ascii=False))
                except (ValueError, TypeError, KeyError, OSError, RuntimeError, zipfile.BadZipFile) as error:
                    connection.send(json.dumps({"msg": request.get("msg"), "msgId": request.get("msgId"),
                                                "error": str(error)}, ensure_ascii=False))
        except ConnectionClosed:
            pass
        finally:
            with self.guard:
                self.clients.discard(connection)
                self.listeners.discard(connection)
                for token, (target, sender, _) in tuple(self.choices.items()):
                    if sender is connection:
                        self.choices.pop(token)
                        self.choices_by_target.pop(target, None)

    def notify(self, data):
        with self.guard:
            listeners = tuple(self.listeners)
        message = json.dumps({"msg": 10002, "msgId": 0, "data": data}, ensure_ascii=False)
        for connection in listeners:
            try:
                connection.send(message)
            except ConnectionClosed:
                pass

    def choose(self, studio, token, choice):
        with self.guard:
            item = self.choices.get(token)
            if not item or item[0] is not studio:
                return
            self.choices.pop(token)
            self.choices_by_target.pop(studio, None)
        _, connection, reply = item
        try:
            connection.send(json.dumps({**reply, "data": choice}, ensure_ascii=False))
        except ConnectionClosed:
            pass

    def asset(self, key):
        with self.guard:
            return self.media.get(key)

    def add_asset(self, mime, data):
        key = uuid.uuid4().hex
        with self.guard:
            self.media[key] = (mime, data)
            while sum(len(asset[1]) for asset in self.media.values()) > 32 * 1024 * 1024:
                self.media.pop(next(iter(self.media)))
        return "/api/exapi-media/" + key

    def target(self, slot):
        studio = self.panel.studio
        if not slot and studio.pet_visible:
            return studio, "pet"
        with studio.lock:
            running = [panel for _, panel, _ in self.panel.wallpapers.values()]
            running.sort(key=lambda panel: not panel.studio.wallpaper_active)
        if slot:
            for panel in [*running, self.panel]:
                with panel.slot_lock:
                    active = panel.slots.get(slot)
                    if active:
                        return active[0].studio, "slot"
            raise ValueError("这个模型槽为空")
        return (running[0].studio, "wallpaper") if running else (studio, "manager")

    def visual(self, display=None):
        studio = self.panel.studio
        with studio.lock:
            if display is not None:
                index = integer(display, "显示器序号", 0, max(0, len(self.screens) - 1))
                identifier = self.screens[index] if self.screens else None
                target = next(((key, panel.studio) for key, (screen, panel, _) in reversed(self.panel.wallpapers.items())
                               if screen == identifier), None)
                if target:
                    return [target]
                if index:
                    raise ValueError("请先在这块显示器应用 LuvPet 壁纸")
                return [(None, studio)]
            return [(key, panel.studio) for key, (_, panel, _) in self.panel.wallpapers.items()] or [(None, studio)]

    def update_scene(self, key, target, transform):
        source = self.panel.studio
        with source.lock, target.lock:
            previous = target.library.current_scene()
            layers = previous or [
                {"id": "background", "kind": "background", "name": "默认背景", "visible": True,
                 "opacity": 1, "scale": 1, "x": 0, "y": 0, "rotation": 0, "color": "default"},
                {"id": "character", "kind": "character", "name": "Live2D 角色", "visible": True,
                 "opacity": 1, "scale": .82, "x": 0, "y": -.04, "rotation": 0},
            ]
            updated = transform(layers)
            if len(updated) > 12:
                raise ValueError("当前壁纸已达到图层上限")
            if key:
                source.library.active_scenes[key] = updated
            try:
                value = target.library.save_scene(updated, release=not key)
            except (OSError, ValueError):
                if key:
                    source.library.active_scenes[key] = previous
                raise
            if key:
                source.library.release_media(previous)
            target.emit("exapi-scene", value)

    def dispatch(self, connection, request):
        command = integer(request.get("msg"), "消息类型", 0, 99999)
        request_id = integer(request.get("msgId", 0), "消息编号", -(2 ** 31), 2 ** 31 - 1)
        reply = {"msg": command, "msgId": request_id}
        data = request.get("data", {})
        if command in {10000, 10001}:
            with self.guard:
                if command == 10000:
                    self.listeners.add(connection)
                else:
                    self.listeners.discard(connection)
            return reply
        if command in {14000, 14100, 14200}:
            effect = EFFECTS.get(data) if type(data) is int else None
            if effect is None and (command != 14200 or data != -1):
                raise ValueError("支持雨 100100 和雪 100110")

            def effects(layers):
                for_effect = [layer for layer in layers if layer.get("effect") == effect]
                layers = [layer for layer in layers if layer["kind"] != "effect" or
                          command == 14100 or (command == 14200 and data != -1 and layer.get("effect") != effect)]
                if command == 14000 or (command == 14100 and not for_effect):
                    layers.append({"id": uuid.uuid4().hex, "kind": "effect", "effect": effect,
                                   "name": "细雨" if effect == "rain" else "落雪", "visible": True,
                                   "opacity": .8, "scale": 1, "x": 0, "y": 0, "rotation": 0})
                return layers

            for key, target in self.visual():
                self.update_scene(key, target, effects)
            return reply
        if command in {13100, 13301, 13302}:
            data = {"id": data}
        if not isinstance(data, dict):
            raise ValueError("消息参数无效")
        if command in {12010, 12110}:
            key, target = self.visual(data.get("id", 0))[0]
            available = FILE_TYPES if command == 12010 else {ext for ext, mime in FILE_TYPES.items() if mime != "text/html"}
            file = local_file(data.get("file"), available)
            mime = FILE_TYPES[file.suffix.lower()]
            with file.open("rb") as stream:
                media = self.panel.studio.library.add_media(stream, file.stat().st_size, mime)
            kind = "video" if mime.startswith("video/") else "web" if mime == "text/html" else "image"
            layer = {"id": "exapi-background", "kind": kind, "panorama": command == 12110,
                     "name": file.name, "media": media, "visible": True,
                     "opacity": 1, "scale": 1, "x": 0, "y": 0, "rotation": 0}
            try:
                self.update_scene(key, target, lambda layers:
                                  [layers[0], layer, *(item for item in layers[1:] if item["id"] != layer["id"])])
            except (ValueError, OSError):
                with self.panel.studio.lock:
                    self.panel.studio.library.release_media([layer])
                raise
            return reply
        slot = integer(data.get("id", 0), "模型序号", 0, 7)
        base = self.panel.studio
        if command == 13000:
            file = local_file(data.get("file"), {".json", ".lpk", ".wpk"})
            if slot:
                self.panel.set_slot(slot, file)
            else:
                base.import_selected_model(file)
            return reply
        if command == 13100:
            if slot:
                self.panel.set_slot(slot, None)
            else:
                base.unload_model()
            return reply
        if command not in {11000, 13200, 13300, 13301, 13302, 13400, 13500, 13501}:
            raise ValueError("不支持的 ExAPI 消息")
        target, surface = self.target(slot)
        with target.lock:
            if not target.current:
                raise ValueError("请先导入一个模型")
        payload = {"command": command, "surface": surface}
        if command == 11000:
            choices = data.get("choices", [])
            if not isinstance(choices, list) or len(choices) > 16:
                raise ValueError("气泡选项无效")
            payload.update(text=text(data.get("text"), "气泡文字"), duration=integer(data.get("duration", 3500), "时长", -1, 120000),
                           choices=[text(item, "气泡选项", 100) for item in choices],
                           fg=integer(data.get("textColor", 0xffffff), "文字颜色", 0, 0xffffff),
                           bg=integer(data.get("textFrameColor", 0x3a2937), "气泡颜色", 0, 0xffffff))
            if choices:
                with self.guard:
                    previous = self.choices_by_target.get(target)
                    old = self.choices.pop(previous, None)
                    token = uuid.uuid4().hex
                    self.choices[token] = (target, connection, reply)
                    self.choices_by_target[target] = token
                if old:
                    try:
                        old[1].send(json.dumps({**old[2], "data": -1}))
                    except ConnectionClosed:
                        pass
                payload["token"] = token
                reply = None
        elif command == 13200:
            mode = integer(data.get("type", 0), "动作类型", 0, 1)
            payload["motion"] = text(data.get("mtn"), "动作", 256 if mode == 0 else 16000)
            if mode:
                file = local_file(payload["motion"], {".json", ".mtn"})
                with file.open("rb") as stream:
                    contents = stream.read(2 * 1024 * 1024 + 1)
                if len(contents) > 2 * 1024 * 1024 or (file.suffix.lower() == ".json" and not file.name.lower().endswith(".motion3.json")):
                    raise ValueError("请选择不超过 2 MB 的 Live2D 动作文件")
                payload["url"] = self.add_asset("application/json" if file.suffix.lower() == ".json" else "text/plain", contents)
                payload["modern"] = file.suffix.lower() == ".json"
        elif command == 13300:
            payload["index"] = integer(data.get("expId"), "表情编号", 0, 1023)
        elif command == 13400:
            payload.update(x=integer(data.get("posX"), "横坐标", -32768, 32768),
                           y=integer(data.get("posY"), "纵坐标", -32768, 32768))
        elif command == 13500:
            volume = data.get("volume", 1)
            if type(volume) not in (float, int) or not math.isfinite(volume) or not 0 <= volume <= 1:
                raise ValueError("音量无效")
            mode = integer(data.get("type", 0), "声音来源", 0, 1)
            if mode:
                contents = base64.b64decode(text(data.get("sound"), "声音数据", MAX_MESSAGE), validate=True)
            else:
                file = local_file(data.get("sound"), {".mp3", ".ogg", ".wav"})
                with file.open("rb") as stream:
                    contents = stream.read(MAX_AUDIO + 1)
            if not 0 < len(contents) <= MAX_AUDIO:
                raise ValueError("声音文件超过 8 MB")
            payload.update(sound=self.add_asset(audio_type(contents), contents), volume=volume,
                           delay=integer(data.get("delay", 0), "声音延迟", 0, 120000), loop=data.get("loop") is True,
                           channel=integer(data.get("channel", 0), "声音频道", 0, 2))
        elif command == 13501:
            payload["channel"] = integer(data.get("channel", 0), "声音频道", 0, 2)
        target.emit("exapi", payload)
        return reply
