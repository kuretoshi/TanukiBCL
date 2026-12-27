"""Decky backend for the BetterCrewLink process running as the Steam user."""

import asyncio
import json
import logging
import os
from pathlib import Path

from tanukibcl_update import (
    UpdateError, app_running, download_plugin, install, install_path, installed_release, latest_release, release_key,
)


logger = logging.getLogger(__name__)


async def request_control(request):
    socket = f"/run/user/{os.getuid()}/tanukibcl-controls.sock"
    writer = None
    try:
        async with asyncio.timeout(1):
            reader, writer = await asyncio.open_unix_connection(socket, limit=1024 * 1024)
            writer.write(request + b"\n")
            await writer.drain()
            writer.write_eof()
            return json.loads(await reader.readline())
    except (OSError, TimeoutError, ValueError):
        return None
    finally:
        if writer is not None:
            writer.close()


class Plugin:
    update = None
    update_task = None
    update_status = {"phase": "idle"}

    async def get_update_status(self):
        path = install_path()
        return {
            **self.update_status,
            "appFound": path is not None,
            "appRunning": path is not None and app_running(path),
            "app": installed_release(path),
            "plugin": json.loads(Path(__file__).with_name("release.json").read_text()),
            "release": self.update,
        }

    async def check_for_updates(self):
        if self.update_task is not None and not self.update_task.done():
            return await self.get_update_status()
        self.update = None
        self.update_status = {"phase": "checking"}

        async def check():
            try:
                self.update = await asyncio.to_thread(latest_release)
                self.update_status = {"phase": "idle"}
            except UpdateError as error:
                self.update_status = {"phase": "error", "error": str(error)}
            except Exception:
                logger.exception("Unable to check for Steam Deck updates")
                self.update_status = {"phase": "error", "error": "アップデートを確認できませんでした。"}

        self.update_task = asyncio.create_task(check())
        return await self.get_update_status()

    async def update_app(self):
        if self.update is None or (self.update_task is not None and not self.update_task.done()):
            return await self.get_update_status()
        path = install_path()
        current = installed_release(path)
        if current and release_key(current) >= release_key(self.update):
            return await self.get_update_status()
        release = self.update
        self.update_status = {"phase": "downloading", "progress": 0}
        loop = asyncio.get_running_loop()

        def progress(value):
            status = {"phase": "installing"} if value is None else {"phase": "downloading", "progress": value}
            loop.call_soon_threadsafe(setattr, self, "update_status", status)

        async def apply():
            try:
                await asyncio.to_thread(install, release, progress)
                self.update_status = {"phase": "installed"}
            except UpdateError as error:
                self.update_status = {"phase": "error", "error": str(error)}
            except Exception:
                logger.exception("Unable to install Steam Deck update")
                self.update_status = {"phase": "error", "error": "本体を更新できませんでした。"}

        self.update_task = asyncio.create_task(apply())
        return await self.get_update_status()

    async def prepare_plugin_update(self):
        release = self.update
        current = json.loads(Path(__file__).with_name("release.json").read_text())
        if not release or release_key(current) >= release_key(release):
            return None
        try:
            return await asyncio.to_thread(download_plugin, release)
        except Exception:
            logger.exception("Unable to prepare Decky plugin update")
            return None

    async def speech_dictionary(self, entries=None):
        if entries is None:
            return await request_control(b"dictionary-read")
        if not isinstance(entries, list) or len(entries) > 100:
            return {"ok": False, "error": "登録辞書は100件までです。"}
        payload = json.dumps({"schema": 1, "entries": entries}, ensure_ascii=False, separators=(",", ":")).encode()
        if len(payload) > 8192:
            return {"ok": False, "error": "登録辞書の容量を超えています。"}
        return await request_control(b"dictionary-save " + payload)

    async def controls(self, action="state", value=None, player_value=None):
        if action in ("player-volume", "player-mute"):
            if type(value) is not int or not -(2**31) <= value < 2**31:
                return {"ok": False}
            if action == "player-volume" and type(player_value) is int and 0 <= player_value <= 200:
                request = f"{action} {value}:{player_value}"
            elif action == "player-mute" and type(player_value) is bool:
                request = f"{action} {value}:{str(player_value).lower()}"
            else:
                return {"ok": False}
        elif player_value is not None:
            return {"ok": False}
        elif action == "lobby-set":
            if not isinstance(value, list) or len(value) != 3:
                return {"ok": False}
            session, key, setting = value
            if not isinstance(session, str) or not isinstance(key, str) or type(setting) not in (bool, int, float, str):
                return {"ok": False}
            request = "lobby-set " + json.dumps(value, ensure_ascii=False, separators=(",", ":"))
            if len(request) > 519:
                return {"ok": False}
        elif action in ("state", "refresh", "mute") and value is None:
            request = action
        elif action == "volume" and type(value) is int and 0 <= value <= 200:
            request = f"volume {value}"
        elif action in ("voice-effect-strength", "snr-reverb-strength") and type(value) is int and 0 <= value <= 100:
            request = f"{action} {value}"
        elif action == "position" and value in ("left", "right", "top", "bottom_left", "left1", "right1", "hidden"):
            request = f"position {value}"
        elif action in ("compact", "lobby-voice-effect", "shared-speech", "impostor-radio", "speaker-mute") and type(value) is bool:
            request = f"{action} {str(value).lower()}"
        elif action == "server" and isinstance(value, str) and 0 < len(value) <= 512 and value.split() == [value]:
            request = f"server {value}"
        else:
            return {"ok": False}

        return await request_control(request.encode())
