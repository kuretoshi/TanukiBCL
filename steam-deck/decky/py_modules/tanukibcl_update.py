"""Download and install a published Steam Deck build as the Steam user."""

import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen


REPO = "kuretoshi/TanukiBCL"
API = f"https://api.github.com/repos/{REPO}/releases"
DOWNLOAD = f"https://github.com/{REPO}/releases/download"
TAG = re.compile(r"steam-deck-v((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2})\.([1-9]\d*)")
RELEASE_FILE = Path("resources/steam-deck/release.json")
FILES_FILE = Path("resources/steam-deck/files.json")
REQUIRED = ("TanukiBCL", "TanukiBCL.bin", "resources/app.asar")


class UpdateError(Exception):
    pass


def release_key(release):
    match = TAG.fullmatch(f"steam-deck-v{release['version']}.{release['revision']}")
    if not match:
        raise ValueError("Invalid Steam Deck version")
    return tuple(map(int, match[1].split("."))) + (int(match[2]),)


def published_release(item):
    tag = item.get("tag_name", "")
    match = TAG.fullmatch(tag)
    if not match or item.get("draft") or not item.get("published_at"):
        return None
    version, revision = match.groups()
    release = {"version": version, "revision": int(revision)}
    for field, name, limit in (
        ("app", f"TanukiBCL-SteamDeck-{version}.tar.gz", 1024**3),
        ("plugin", f"TanukiBCL-Decky-{version}.zip", 32 * 1024**2),
    ):
        url = f"{DOWNLOAD}/{tag}/{name}"
        asset = next((a for a in item.get("assets", []) if a["name"] == name), None)
        if not asset or asset.get("state") != "uploaded" or asset.get("browser_download_url") != url:
            return None
        digest = re.fullmatch(r"sha256:([0-9a-f]{64})", asset.get("digest") or "")
        size = asset.get("size", 0)
        if not digest or type(size) is not int or not 0 < size <= limit:
            return None
        release[field] = {"url": url, "sha256": digest[1], "size": size}
    return release


def latest_release():
    page = 1
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "TanukiBCL-Decky"}
    while True:
        with urlopen(Request(f"{API}?per_page=100&page={page}", headers=headers), timeout=15) as response:
            releases = [r for item in json.load(response) if (r := published_release(item))]
            if releases:
                return max(releases, key=release_key)
            if 'rel="next"' not in response.headers.get("Link", ""):
                break
            page += 1
    raise UpdateError("公開中の Steam Deck 版が見つかりませんでした。")


def install_path():
    home = Path.home().resolve()
    record = home / ".config/bettercrewlinkkai/steam-deck-install"

    def valid(path):
        return (
            path.is_relative_to(home)
            and path.is_dir()
            and path.stat().st_uid == os.getuid()
            and all((path / name).is_file() and not (path / name).is_symlink() for name in REQUIRED)
        )

    if record.is_file():
        path = Path(record.read_text().strip()).resolve()
        if valid(path):
            return path
    applications = home / "Applications"
    candidates = [
        path.resolve()
        for path in (applications / "TanukiBCL", *applications.glob("TanukiBCL-SteamDeck-*"))
        if not path.is_symlink() and valid(path)
    ]
    if len(candidates) == 1:
        return candidates[0]
    return None


def installed_release(path):
    if path is None or not (path / RELEASE_FILE).is_file():
        return None
    with (path / RELEASE_FILE).open() as source:
        release = json.load(source)
    release_key(release)
    return release


def app_running(path):
    exe = str(path / "TanukiBCL.bin")
    for process in Path("/proc").glob("[0-9]*"):
        try:
            if os.readlink(process / "exe") == exe:
                return True
        except OSError:
            continue
    return False


def download(asset, path, progress):
    sha256 = hashlib.sha256()
    received = 0
    request = Request(asset["url"], headers={"User-Agent": "TanukiBCL-Decky"})
    with urlopen(request, timeout=30) as source, path.open("xb") as target:
        while chunk := source.read(1024 * 1024):
            received += len(chunk)
            if received > asset["size"]:
                break
            sha256.update(chunk)
            target.write(chunk)
            progress(received * 100 // asset["size"])
    if received != asset["size"] or sha256.hexdigest() != asset["sha256"]:
        raise UpdateError("ダウンロードした本体の整合性を確認できませんでした。")


def extract(archive, dest, root):
    seen = set()
    expanded = 0
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            name = PurePosixPath(member.name)
            if (not name.parts or name.parts[0] != root or ".." in name.parts or name in seen
                    or not (member.isfile() or member.isdir())):
                raise UpdateError("配布ファイルの構成を確認できませんでした。")
            expanded += member.size
            if expanded > 3 * 1024**3:
                raise UpdateError("配布ファイルの展開サイズが上限を超えています。")
            seen.add(name)
            tar.extract(member, dest, filter="data")


def carry_local_files(current, replacement):
    """Preserve files added locally and drop files removed from official builds."""
    managed = set()
    if (current / FILES_FILE).is_file():
        managed = set(json.loads((current / FILES_FILE).read_text()))
    for folder, dirs, files in os.walk(current):
        relative = Path(folder).relative_to(current)
        target = replacement / relative
        for name in dirs.copy():
            source = Path(folder) / name
            if source.is_symlink():
                dirs.remove(name)
                files.append(name)
            elif (target / name).is_file():
                dirs.remove(name)
        for name in files:
            relative_file = relative / name
            target_file = replacement / relative_file
            if relative_file.as_posix() in managed or target_file.exists() or target_file.is_symlink():
                continue
            source = current / relative_file
            target_file.parent.mkdir(parents=True, exist_ok=True)
            if source.is_symlink():
                target_file.symlink_to(os.readlink(source))
            elif source.is_file():
                os.link(source, target_file)


def install(release, progress):
    if os.getuid() == 0:
        raise UpdateError("Steam ユーザーで本体を更新してください。")
    path = install_path()
    if path is None:
        raise UpdateError("本体の場所を特定できません。更新するベタクルを一度起動して終了してください。")
    asset = release["app"]
    if shutil.disk_usage(path.parent).free < asset["size"] * 4:
        raise UpdateError("本体の更新に必要な空き容量が足りません。")
    lock_path = Path(f"/run/user/{os.getuid()}/tanukibcl-update.lock")
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise UpdateError("Among Us とベタクルを終了してから更新してください。") from None
        if app_running(path):
            raise UpdateError("Among Us とベタクルを終了してから更新してください。")
        current = installed_release(path)
        if current and release_key(current) >= release_key(release):
            return
        with TemporaryDirectory(prefix=".tanukibcl-update-", dir=path.parent) as folder:
            staging = Path(folder)
            archive = staging / "app.tar.gz"
            download(asset, archive, progress)
            progress(None)
            root = f"TanukiBCL-SteamDeck-{release['version']}"
            extract(archive, staging, root)
            archive.unlink()
            replacement = staging / root
            metadata = installed_release(replacement)
            if (not metadata or release_key(metadata) != release_key(release)
                    or not (replacement / FILES_FILE).is_file()
                    or not all((replacement / name).is_file() for name in REQUIRED)
                    or not all(os.access(replacement / name, os.X_OK) for name in REQUIRED[:2])):
                raise UpdateError("展開した本体のバージョンを確認できませんでした。")
            carry_local_files(path, replacement)
            if app_running(path):
                raise UpdateError("Among Us とベタクルを終了してから更新してください。")
            # One atomic swap keeps the Steam launch path valid even if Decky stops mid-update.
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.renameat2(-100, os.fsencode(replacement), -100, os.fsencode(path), 2) != 0:
                error = ctypes.get_errno()
                raise OSError(error, os.strerror(error))
