//! File updates for the separate, per-user Tauri installation. The same
//! application binary runs as a small native helper; no installer or WebView is
//! started by the helper. All writes are journalled on the installation volume.
#[cfg(windows)]
mod platform;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command},
    time::{Duration, Instant},
};

const PRODUCT: &str = "work.kuretoshi.tanukibcl.tauri.beta";
const EXE: &str = "tanuki-bcl-tauri.exe";
const POINTER: &str = ".tanuki-update-pending.json";
const PREFIX: &str = ".tanuki-update-";
const MAX_BYTES: u64 = 512 * 1024 * 1024;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Payload {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}
#[derive(Deserialize, Serialize)]
pub struct Manifest {
    pub schema: u32,
    pub product: String,
    pub platform: String,
    pub version: String,
    pub files: Vec<Payload>,
}
#[derive(Clone, Deserialize, Serialize)]
struct Change {
    new: Payload,
    old: Option<Payload>,
}
#[derive(Deserialize, Serialize)]
struct Plan {
    schema: u32,
    product: String,
    token: String,
    root: PathBuf,
    version: String,
    parent: u32,
    parent_started: u64,
    compact: bool,
    changes: Vec<Change>,
}
#[derive(Default, Deserialize, Serialize)]
struct Journal {
    phase: String,
    percent: u32,
    message: String,
    child: Option<u32>,
    child_started: Option<u64>,
}

pub fn hash(path: &Path) -> Result<String> {
    let mut file = File::open(path).map_err(err)?;
    let mut digest = Sha256::new();
    let mut bytes = [0u8; 65536];
    loop {
        let n = file.read(&mut bytes).map_err(err)?;
        if n == 0 {
            break;
        }
        digest.update(&bytes[..n]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
fn safe_path(path: &str) -> bool {
    (path == EXE || path.starts_with("backend/"))
        && path.is_ascii()
        && path.len() < 220
        && path.split('/').all(|p| {
            let stem = p.split('.').next().unwrap_or("").to_ascii_uppercase();
            !p.is_empty()
                && !p.ends_with(['.', ' '])
                && !p
                    .chars()
                    .any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
                && p != "."
                && p != ".."
                && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !(stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit())
        })
}
fn ordinary(path: &Path) -> Result<()> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("更新先にリンクがあります".into());
            }
        }
        if meta.file_type().is_symlink() {
            return Err("更新先にリンクがあります".into());
        }
    }
    Ok(())
}
fn target(root: &Path, relative: &str) -> Result<PathBuf> {
    if !safe_path(relative) {
        return Err("更新ファイルのパスが不正です".into());
    }
    let mut path = root.to_owned();
    ordinary(&path)?;
    for component in relative.split('/') {
        path.push(component);
        ordinary(&path)?;
    }
    Ok(path)
}
fn json_read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(err)?
        .take(262145)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > 262144 {
        return Err("更新情報が大きすぎます".into());
    }
    serde_json::from_slice(&bytes).map_err(err)
}
fn json_write(path: &Path, value: &impl Serialize) -> Result<()> {
    let temporary = path.with_extension("tmp");
    ordinary(path)?;
    ordinary(&temporary)?;
    let mut file = File::create(&temporary).map_err(err)?;
    file.write_all(&serde_json::to_vec(value).map_err(err)?)
        .map_err(err)?;
    file.sync_all().map_err(err)?;
    drop(file);
    #[cfg(windows)]
    platform::move_file(&temporary, path, true)?;
    #[cfg(not(windows))]
    fs::rename(&temporary, path).map_err(err)?;
    Ok(())
}
fn nonce() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(err)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
fn matches(file: &Path, payload: &Payload) -> bool {
    fs::metadata(file).is_ok_and(|m| m.is_file() && m.len() == payload.size)
        && hash(file).is_ok_and(|h| h == payload.sha256)
}
fn validate(manifest: &Manifest, version: &str) -> Result<()> {
    if manifest.schema != 1
        || manifest.product != PRODUCT
        || manifest.platform != "windows-x86_64"
        || manifest.version != version
        || manifest.files.is_empty()
        || manifest.files.len() > 256
    {
        return Err("このアプリ用の更新データではありません".into());
    }
    let mut names = BTreeSet::new();
    let mut size = 0u64;
    for file in &manifest.files {
        if !safe_path(&file.path)
            || !valid_hash(&file.sha256)
            || !names.insert(file.path.to_ascii_lowercase())
        {
            return Err("更新ファイルの一覧が不正です".into());
        }
        size = size
            .checked_add(file.size)
            .filter(|n| *n <= MAX_BYTES)
            .ok_or("更新サイズが大きすぎます")?;
    }
    if !names.contains(EXE) {
        return Err("更新プログラムがありません".into());
    }
    Ok(())
}

/// Stage only changed files; unchanged speech models are hashed, never copied.
pub fn prepare(
    archive: &Path,
    version: &str,
    mut progress: impl FnMut(u32, &str),
) -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(err)?;
    let root = exe
        .parent()
        .ok_or("アプリの保存先が不明です")?
        .canonicalize()
        .map_err(err)?;
    prepare_at(archive, version, &root, &exe, &mut progress)
}
fn prepare_at(
    archive: &Path,
    version: &str,
    root: &Path,
    exe: &Path,
    progress: &mut impl FnMut(u32, &str),
) -> Result<PathBuf> {
    if !exe.file_name().is_some_and(|v| v.eq_ignore_ascii_case(EXE)) {
        return Err("インストール済みのTauri版から更新してください".into());
    }
    ordinary(root)?;
    if root.join(POINTER).exists() {
        return Err("前回の更新処理が残っています。アプリを再起動してください".into());
    }
    progress(70, "更新データを検証しています");
    let entries = crate::native::mods::zip::index(archive)?;
    let mut names = BTreeMap::new();
    for entry in &entries {
        if names
            .insert(entry.name.to_ascii_lowercase(), entry)
            .is_some()
        {
            return Err("更新ZIPに重複があります".into());
        }
    }
    let entry = names
        .get("update-manifest.json")
        .ok_or("更新ファイル一覧がありません")?;
    let mut bytes = Vec::new();
    entry.copy_to(&mut bytes, 262144, |_| {})?;
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(err)?;
    validate(&manifest, version)?;
    if names.len() != manifest.files.len() + 1 {
        return Err("更新ZIPのファイル数が一致しません".into());
    }
    let token = nonce()?;
    let stage = root.join(format!("{PREFIX}{token}"));
    fs::create_dir(&stage).map_err(err)?;
    let mut pointer_owned = false;
    let result = (|| {
        fs::create_dir(stage.join("new")).map_err(err)?;
        fs::create_dir(stage.join("old")).map_err(err)?;
        let total: u64 = manifest.files.iter().map(|f| f.size).sum();
        let mut done = 0u64;
        let mut changes = Vec::new();
        for payload in manifest.files {
            let entry = names
                .get(&format!("payload/{}", payload.path).to_ascii_lowercase())
                .ok_or("更新ZIPの内容が一致しません")?;
            if entry.size() as u64 != payload.size {
                return Err("更新ファイルのサイズが不正です".into());
            }
            let destination = target(root, &payload.path)?;
            let old = if destination.exists() {
                let size = fs::metadata(&destination).map_err(err)?.len();
                if size > MAX_BYTES {
                    return Err("更新前のファイルが大きすぎます".into());
                }
                Some(Payload {
                    path: payload.path.clone(),
                    size,
                    sha256: hash(&destination)?,
                })
            } else {
                None
            };
            if old
                .as_ref()
                .is_none_or(|v| v.sha256 != payload.sha256 || v.size != payload.size)
            {
                let output = target(&stage.join("new"), &payload.path)?;
                fs::create_dir_all(output.parent().unwrap()).map_err(err)?;
                let mut file = OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&output)
                    .map_err(err)?;
                entry.copy_to(&mut file, payload.size, |n| {
                    progress(
                        70 + ((done + n) * 24 / total.max(1)) as u32,
                        "更新ファイルを準備しています",
                    )
                })?;
                file.sync_all().map_err(err)?;
                drop(file);
                if !matches(&output, &payload) {
                    return Err("更新ファイルのSHA-256が一致しません".into());
                }
                if payload.path == EXE {
                    crate::native::updater::validate_executable(&output)?;
                }
                changes.push(Change {
                    new: payload.clone(),
                    old,
                });
            }
            done += payload.size;
            progress(
                70 + (done * 24 / total.max(1)) as u32,
                "更新ファイルを準備しています",
            );
        }
        changes.sort_by_key(|c| c.new.path != EXE);
        let plan = Plan {
            schema: 1,
            product: PRODUCT.into(),
            token,
            root: root.to_owned(),
            version: version.into(),
            parent: std::process::id(),
            parent_started: process_stamp(std::process::id())?,
            compact: std::env::args().any(|s| s == "--compact"),
            changes,
        };
        fs::copy(exe, stage.join("helper.exe")).map_err(err)?;
        json_write(&stage.join("plan.json"), &plan)?;
        journal(&stage, "prepared", 95, "アプリの終了を待っています", None)?;
        let mut pointer = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(root.join(POINTER))
            .map_err(err)?;
        pointer_owned = true;
        pointer
            .write_all(
                &serde_json::to_vec(&stage.file_name().unwrap().to_string_lossy()).map_err(err)?,
            )
            .map_err(err)?;
        pointer.sync_all().map_err(err)?;
        Ok(stage.join("plan.json"))
    })();
    if result.is_err() {
        // Includes a partially written pointer after disk-full/write failure.
        // Only the file exclusively created by this attempt may be removed.
        if pointer_owned {
            let _ = fs::remove_file(root.join(POINTER));
        }
        remove_stage(&stage, root)?;
    }
    result
}
fn load(path: &Path) -> Result<(Plan, PathBuf)> {
    load_plan(path, true)
}
fn load_plan(path: &Path, require_pointer: bool) -> Result<(Plan, PathBuf)> {
    ordinary(path)?;
    let plan: Plan = json_read(path)?;
    let stage = path
        .parent()
        .ok_or("Invalid update stage")?
        .canonicalize()
        .map_err(err)?;
    let root = stage.parent().ok_or("Invalid update root")?;
    if plan.schema != 1
        || plan.product != PRODUCT
        || plan.token.len() != 32
        || !plan.token.bytes().all(|b| b.is_ascii_hexdigit())
        || stage.file_name().unwrap() != format!("{PREFIX}{}", plan.token).as_str()
        || plan.root != root
        || root.canonicalize().map_err(err)? != root
        || path.file_name().unwrap_or_default() != "plan.json"
        || plan.changes.len() > 256
    {
        return Err("Invalid update plan".into());
    }
    ordinary(&stage)?;
    ordinary(root)?;
    if require_pointer {
        ordinary(&root.join(POINTER))?;
        let pointer: String = json_read(&root.join(POINTER))?;
        if pointer != stage.file_name().unwrap().to_string_lossy() {
            return Err("Invalid update pointer".into());
        }
    }
    let mut names = BTreeSet::new();
    for change in &plan.changes {
        for p in std::iter::once(&change.new).chain(change.old.iter()) {
            if !safe_path(&p.path)
                || p.size > MAX_BYTES
                || !valid_hash(&p.sha256)
                || p.path != change.new.path
            {
                return Err("Invalid update file".into());
            }
        }
        if !names.insert(change.new.path.to_ascii_lowercase()) {
            return Err("Duplicate update file".into());
        }
        target(root, &change.new.path)?;
        target(&stage.join("new"), &change.new.path)?;
        target(&stage.join("old"), &change.new.path)?;
    }
    Ok((plan, stage))
}
fn journal(
    stage: &Path,
    phase: &str,
    percent: u32,
    message: &str,
    child: Option<&Child>,
) -> Result<()> {
    json_write(
        &stage.join("state.json"),
        &Journal {
            phase: phase.into(),
            percent,
            message: message.into(),
            child: child.map(Child::id),
            child_started: child.map(|c| process_stamp(c.id()).unwrap_or(0)),
        },
    )
}
fn remove_stage(stage: &Path, root: &Path) -> Result<()> {
    // The only recursive removal in the updater: checked absolute sibling,
    // generated nonce name, and no reparse points anywhere in the tree.
    let actual = stage.canonicalize().map_err(err)?;
    if actual.parent() != Some(root)
        || !actual
            .file_name()
            .unwrap()
            .to_string_lossy()
            .strip_prefix(PREFIX)
            .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Unsafe update cleanup path".into());
    }
    fn check(path: &Path) -> Result<()> {
        ordinary(path)?;
        for item in fs::read_dir(path).map_err(err)? {
            let item = item.map_err(err)?;
            ordinary(&item.path())?;
            if item.file_type().map_err(err)?.is_dir() {
                check(&item.path())?;
            }
        }
        Ok(())
    }
    check(&actual)?;
    // A process may release its lock just before Windows unmaps helper.exe.
    // Try that file first so a retry never leaves a half-deleted journal.
    if actual.join("helper.exe").exists() {
        fs::remove_file(actual.join("helper.exe")).map_err(err)?;
    }
    // Unlink the pointer before reclaiming files. Interrupted cleanup must
    // never leave normal startup pointing at a deleted plan/journal.
    let pointer = root.join(POINTER);
    ordinary(&pointer)?;
    if json_read::<String>(&pointer)
        .is_ok_and(|s| s == actual.file_name().unwrap().to_string_lossy())
    {
        fs::remove_file(pointer).map_err(err)?;
    }
    // Retain recovery metadata until all large files have been removed. A
    // locked file can then be retried by the bounded startup janitor.
    for entry in fs::read_dir(&actual).map_err(err)? {
        let entry = entry.map_err(err)?;
        let name = entry.file_name();
        if name == "plan.json" || name == "state.json" {
            continue;
        }
        if entry.file_type().map_err(err)?.is_dir() {
            fs::remove_dir_all(entry.path()).map_err(err)?;
        } else {
            fs::remove_file(entry.path()).map_err(err)?;
        }
    }
    for name in ["state.json", "plan.json"] {
        if actual.join(name).exists() {
            fs::remove_file(actual.join(name)).map_err(err)?;
        }
    }
    fs::remove_dir(actual).map_err(err)
}

fn cleanup_orphans(root: &Path) {
    for entry in fs::read_dir(root).into_iter().flatten().flatten().take(256) {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name
            .strip_prefix(PREFIX)
            .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            continue;
        }
        let Ok((plan, stage)) = load_plan(&entry.path().join("plan.json"), false) else {
            continue;
        };
        if plan.root != root {
            continue;
        }
        let Ok(state) = json_read::<Journal>(&stage.join("state.json")) else {
            continue;
        };
        if !matches!(state.phase.as_str(), "complete" | "rolled-back") {
            continue;
        }
        let consistent = plan.changes.iter().all(|c| {
            let Ok(path) = target(root, &c.new.path) else {
                return false;
            };
            if state.phase == "complete" {
                matches(&path, &c.new)
            } else {
                c.old
                    .as_ref()
                    .map(|old| matches(&path, old))
                    .unwrap_or(!path.exists())
            }
        });
        if !consistent {
            continue;
        }
        #[cfg(windows)]
        if let Ok(lock) = platform::lock(&stage.join("active.lock")) {
            drop(lock);
            let _ = remove_stage(&stage, root);
        }
    }
}

pub fn launch(path: &Path) -> Result<()> {
    let (plan, stage) = load(path)?;
    if plan.parent != std::process::id() || plan.parent_started != process_stamp(plan.parent)? {
        return Err("Invalid update owner".into());
    }
    let current = std::env::current_exe().map_err(err)?;
    if hash(&current)? != hash(&stage.join("helper.exe"))? {
        return Err("更新ヘルパーが変更されました".into());
    }
    let mut child = command(&stage.join("helper.exe"));
    child.arg("--apply-update").arg(path);
    child.spawn().map_err(err)?;
    let until = Instant::now() + Duration::from_secs(30);
    while Instant::now() < until {
        if json_read::<serde_json::Value>(&stage.join("ready.json"))
            .is_ok_and(|s| s["token"] == plan.token)
        {
            return Ok(());
        }
        if json_read::<Journal>(&stage.join("state.json")).is_ok_and(|s| s.phase == "failed") {
            return Err("更新の開始に失敗しました。アプリは終了していません".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err("更新ヘルパーの起動を確認できませんでした".into())
}
fn command(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}
fn restart(plan: &Plan, stage: &Path, acknowledge: bool) -> Result<Child> {
    let mut cmd = command(&plan.root.join(EXE));
    cmd.current_dir(&plan.root);
    cmd.env_remove("TANUKI_UPDATE_PLAN")
        .env_remove("TANUKI_UPDATE_TOKEN")
        .env_remove("TANUKI_UPDATE_ROLLBACK");
    if acknowledge {
        cmd.env("TANUKI_UPDATE_PLAN", stage.join("plan.json"))
            .env("TANUKI_UPDATE_TOKEN", &plan.token);
    } else {
        cmd.env("TANUKI_UPDATE_PLAN", stage.join("plan.json"))
            .env("TANUKI_UPDATE_ROLLBACK", &plan.token);
    }
    cmd.env("TANUKI_UPDATE_RESTART", "1");
    if plan.compact {
        cmd.arg("--compact");
    }
    cmd.spawn().map_err(err)
}
fn verify_originals(plan: &Plan, stage: &Path) -> Result<()> {
    for c in &plan.changes {
        let destination = target(&plan.root, &c.new.path)?;
        if c.old
            .as_ref()
            .map(|old| matches(&destination, old))
            .unwrap_or(!destination.exists())
            == false
            || !matches(&target(&stage.join("new"), &c.new.path)?, &c.new)
        {
            return Err("更新前のファイルが変更されました。もう一度更新してください".into());
        }
    }
    Ok(())
}
fn apply(plan: &Plan, stage: &Path, mut progress: impl FnMut(u32)) -> Result<()> {
    verify_originals(plan, stage)?;
    journal(
        stage,
        "applying",
        95,
        "アプリのファイルを更新しています",
        None,
    )?;
    for (index, c) in plan.changes.iter().enumerate() {
        let dest = target(&plan.root, &c.new.path)?;
        let new = target(&stage.join("new"), &c.new.path)?;
        let old = target(&stage.join("old"), &c.new.path)?;
        fs::create_dir_all(dest.parent().unwrap()).map_err(err)?;
        fs::create_dir_all(old.parent().unwrap()).map_err(err)?;
        #[cfg(windows)]
        platform::replace(&dest, &new, if c.old.is_some() { Some(&old) } else { None })?;
        #[cfg(not(windows))]
        {
            if c.old.is_some() {
                fs::rename(&dest, &old).map_err(err)?;
            }
            fs::rename(&new, &dest).map_err(err)?;
        }
        if !matches(&dest, &c.new) {
            return Err("更新後のファイルを確認できませんでした".into());
        }
        let percent = 95 + ((index + 1) * 3 / plan.changes.len().max(1)) as u32;
        progress(percent);
        journal(
            stage,
            "applying",
            percent,
            "アプリのファイルを更新しています",
            None,
        )?;
        if index == 0
            && probe()
            && std::env::var("TANUKI_UPDATE_FIXTURE").as_deref() == Ok("pause-apply")
        {
            std::thread::sleep(Duration::from_secs(15));
        }
    }
    journal(stage, "restarting", 99, "アプリを再起動しています", None)
}
fn rollback(plan: &Plan, stage: &Path) -> Result<()> {
    for c in plan.changes.iter().rev() {
        let dest = target(&plan.root, &c.new.path)?;
        let backup = target(&stage.join("old"), &c.new.path)?;
        if let Some(old) = &c.old {
            if matches(&dest, old) {
                continue;
            }
            if !matches(&backup, old) || (dest.exists() && !matches(&dest, &c.new)) {
                return Err(format!(
                    "元のファイルを安全に復元できません: {}",
                    c.new.path
                ));
            }
            #[cfg(windows)]
            platform::move_file(&backup, &dest, true)?;
            #[cfg(not(windows))]
            fs::rename(&backup, &dest).map_err(err)?;
        } else if dest.exists() {
            if !matches(&dest, &c.new) {
                return Err("復元先のファイルが変更されました".into());
            }
            fs::remove_file(dest).map_err(err)?;
        }
    }
    Ok(())
}
#[cfg(windows)]
fn process_stamp(pid: u32) -> Result<u64> {
    platform::process_stamp(pid)
}
#[cfg(not(windows))]
fn process_stamp(_: u32) -> Result<u64> {
    Ok(1)
}

/// Called after the main UI has loaded settings, native services and rendered.
pub fn acknowledge() -> Result<()> {
    let Some(path) = std::env::var_os("TANUKI_UPDATE_PLAN") else {
        return Ok(());
    };
    let (plan, stage) = load(Path::new(&path))?;
    if std::env::var("TANUKI_UPDATE_ROLLBACK").ok().as_ref() == Some(&plan.token) {
        schedule_cleanup(stage, plan.root);
        return Ok(());
    }
    if std::env::var("TANUKI_UPDATE_TOKEN").ok().as_ref() != Some(&plan.token)
        || plan.version != env!("CARGO_PKG_VERSION")
        || std::env::current_exe()
            .map_err(err)?
            .canonicalize()
            .map_err(err)?
            != plan.root.join(EXE)
    {
        return Err("Invalid update restart".into());
    }
    for c in &plan.changes {
        if !matches(&target(&plan.root, &c.new.path)?, &c.new) {
            return Err("更新後のファイルが一致しません".into());
        }
    }
    json_write(
        &stage.join("ack.json"),
        &serde_json::json!({"token":plan.token,"pid":std::process::id(),"started":process_stamp(std::process::id())?}),
    )?;
    schedule_cleanup(stage, plan.root);
    Ok(())
}

fn schedule_cleanup(stage: PathBuf, root: PathBuf) {
    // The helper holds the exclusive lock until its native window and process
    // are closed. Keep backups until startup is acknowledged and committed.
    std::thread::spawn(move || {
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(200));
            #[cfg(windows)]
            if let Ok(lock) = platform::lock(&stage.join("active.lock")) {
                let complete = json_read::<Journal>(&stage.join("state.json"))
                    .is_ok_and(|s| matches!(s.phase.as_str(), "complete" | "rolled-back"));
                drop(lock);
                if complete && remove_stage(&stage, &root).is_ok() {
                    break;
                }
            }
        }
    });
}

pub fn focus_on_creation(label: &str) -> bool {
    static CREATED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    !(label == "main"
        && std::env::var_os("TANUKI_UPDATE_RESTART").is_some()
        && !CREATED.swap(true, std::sync::atomic::Ordering::Relaxed))
}

pub fn rollback_message() -> Option<String> {
    let path = std::env::var_os("TANUKI_UPDATE_PLAN")?;
    let (plan, stage) = load(Path::new(&path)).ok()?;
    if std::env::var("TANUKI_UPDATE_ROLLBACK").ok().as_ref() != Some(&plan.token) {
        return None;
    }
    let state: Journal = json_read(&stage.join("state.json")).ok()?;
    (state.phase == "rolled-back").then_some(state.message)
}

#[cfg(windows)]
fn helper(path: &Path, recovery: bool) -> Result<()> {
    let (plan, stage) = load(path)?;
    if std::env::current_exe()
        .map_err(err)?
        .canonicalize()
        .map_err(err)?
        != stage.join("helper.exe")
    {
        return Err("Invalid helper location".into());
    }
    let _lock = platform::lock(&stage.join("active.lock"))?;
    let mut ui = platform::Progress::new();
    let execute: Result<()> = (|| {
        if recovery {
            if let (Ok(pid), Ok(stamp)) = (
                std::env::var("TANUKI_UPDATE_RECOVER_PID"),
                std::env::var("TANUKI_UPDATE_RECOVER_STAMP"),
            ) {
                platform::wait_process(
                    pid.parse().map_err(err)?,
                    stamp.parse().map_err(err)?,
                    Duration::from_secs(45),
                )?;
            }
            // A crashed helper leaves its journal and backups. Recovery always
            // restores the complete previous version before starting the app.
            if let Ok(state) = json_read::<Journal>(&stage.join("state.json")) {
                if let (Some(pid), Some(stamp)) = (state.child, state.child_started) {
                    platform::wait_process(pid, stamp, Duration::from_secs(45))?;
                }
            }
            rollback(&plan, &stage)?;
            journal(
                &stage,
                "rolled-back",
                100,
                "前のバージョンに戻しました",
                None,
            )?;
            restart(&plan, &stage, false)?;
            return Ok(());
        }
        verify_originals(&plan, &stage)?;
        json_write(
            &stage.join("ready.json"),
            &serde_json::json!({"token":plan.token,"pid":std::process::id(),"started":process_stamp(std::process::id())?}),
        )?;
        ui.set(95, "アプリの終了を待っています");
        platform::wait_process(plan.parent, plan.parent_started, Duration::from_secs(45))?;
        apply(&plan, &stage, |n| {
            ui.set(n, "アプリのファイルを更新しています")
        })?;
        ui.set(99, "アプリを再起動しています");
        let mut child = restart(&plan, &stage, true)?;
        if let Err(error) = journal(
            &stage,
            "restarting",
            99,
            "アプリを再起動しています",
            Some(&child),
        ) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        let until = Instant::now() + Duration::from_secs(if probe() { 8 } else { 75 });
        while Instant::now() < until {
            if let Ok(ack) = json_read::<serde_json::Value>(&stage.join("ack.json")) {
                if ack["token"] == plan.token
                    && ack["pid"].as_u64() == Some(child.id() as u64)
                    && ack["started"].as_u64() == Some(process_stamp(child.id()).unwrap_or(0))
                {
                    platform::update_registration(&plan.root, &plan.version);
                    journal(
                        &stage,
                        "complete",
                        100,
                        "アップデートが完了しました",
                        Some(&child),
                    )?;
                    ui.set(100, "アップデートが完了しました");
                    return Ok(());
                }
            }
            if child.try_wait().map_err(err)?.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        // Only the child created by this helper is terminated on failed startup.
        let _ = child.kill();
        let _ = child.wait();
        Err("更新後の起動を確認できなかったため、前のバージョンに戻しました".into())
    })();
    if let Err(error) = execute {
        let state: Journal = json_read(&stage.join("state.json")).unwrap_or_default();
        if state.phase == "prepared" {
            journal(&stage, "failed", 95, &error, None)?;
        } else {
            rollback(&plan, &stage)?;
            journal(&stage, "rolled-back", 100, &error, None)?;
            restart(&plan, &stage, false)?;
        }
        ui.set(100, &error);
        return Err(error);
    }
    Ok(())
}
fn probe() -> bool {
    std::env::var_os("TANUKI_STARTUP_PROBE").is_some()
}

/// Before Tauri opens any file handles, finish recovery or clean completed work.
pub fn early() -> bool {
    let args: Vec<_> = std::env::args_os().collect();
    if args
        .get(1)
        .is_some_and(|s| s == "--apply-update" || s == "--recover-update")
    {
        #[cfg(windows)]
        if let Some(path) = args.get(2) {
            if let Err(e) = helper(Path::new(path), args[1] == "--recover-update") {
                eprintln!("update: {e}");
            }
        }
        return true;
    }
    if probe() && args.get(1).is_some_and(|s| s == "--probe-file-update") && probe_entry(&args) {
        return true;
    }
    let result = (|| -> Result<bool> {
        let exe = std::env::current_exe().map_err(err)?;
        let root = exe.parent().unwrap().canonicalize().map_err(err)?;
        let pointer = root.join(POINTER);
        if !pointer.exists() {
            cleanup_orphans(&root);
            return Ok(false);
        }
        let name: String = json_read(&pointer)?;
        if !name
            .strip_prefix(PREFIX)
            .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("Invalid update pointer".into());
        }
        let path = root.join(&name).join("plan.json");
        let (plan, stage) = load(&path)?;
        let state: Journal = json_read(&stage.join("state.json"))?;
        let rollback_child = std::env::var("TANUKI_UPDATE_ROLLBACK").ok().as_ref()
            == Some(&plan.token)
            && hash(&stage.join("helper.exe"))
                .is_ok_and(|old| hash(&exe).is_ok_and(|current| current == old));
        let child = (std::env::var("TANUKI_UPDATE_TOKEN").ok().as_ref() == Some(&plan.token)
            && plan.version == env!("CARGO_PKG_VERSION"))
            || rollback_child;
        #[cfg(windows)]
        {
            match platform::lock(&stage.join("active.lock")) {
                Err(_) => return Ok(!child),
                Ok(lock) => {
                    if matches!(
                        state.phase.as_str(),
                        "prepared" | "failed" | "complete" | "rolled-back"
                    ) {
                        drop(lock);
                        // The transaction is complete or was never applied;
                        // a transient cleanup failure must not block startup.
                        let _ = remove_stage(&stage, &root);
                        return Ok(false);
                    }
                    drop(lock);
                    let mut cmd = command(&stage.join("helper.exe"));
                    cmd.arg("--recover-update")
                        .arg(path)
                        .env("TANUKI_UPDATE_RECOVER_PID", std::process::id().to_string())
                        .env(
                            "TANUKI_UPDATE_RECOVER_STAMP",
                            process_stamp(std::process::id())?.to_string(),
                        );
                    cmd.spawn().map_err(err)?;
                    return Ok(true);
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = child;
            Ok(false)
        }
    })();
    match result {
        Ok(exit) => exit || (probe() && probe_entry(&args)),
        Err(e) => {
            eprintln!("update recovery: {e}");
            // Do not initialize services against a partially applied version.
            #[cfg(windows)]
            if !probe() {
                let mut ui = platform::Progress::new();
                ui.set(100, &format!("更新の復旧が必要です: {e}"));
                std::thread::sleep(Duration::from_secs(8));
            }
            true
        }
    }
}

// Isolated on-disk fixtures run this exact helper, including real process exit,
// replacement, restart and rollback. Never touches a live app/config/audio.
fn probe_entry(args: &[std::ffi::OsString]) -> bool {
    #[cfg(windows)]
    {
        if args.get(1).is_some_and(|s| s == "--probe-file-update") {
            let result = (|| -> Result<()> {
                let archive = Path::new(args.get(2).ok_or("Missing fixture ZIP")?);
                let plan = prepare(archive, env!("CARGO_PKG_VERSION"), |_, _| {})?;
                launch(&plan)?;
                Ok(())
            })();
            if let Err(e) = result {
                eprintln!("update probe: {e}");
                std::process::exit(2);
            }
            return true;
        }
        if matches!(
            std::env::var("TANUKI_UPDATE_FIXTURE").as_deref(),
            Ok("ack") | Ok("fail-start") | Ok("pause-apply")
        ) && args.len() == 1
        {
            if std::env::var_os("TANUKI_UPDATE_PLAN").is_some() {
                if std::env::var("TANUKI_UPDATE_FIXTURE").as_deref() != Ok("fail-start") {
                    let _ = acknowledge();
                    std::thread::sleep(Duration::from_millis(600));
                }
            }
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn cleanup_interruption_preserves_recovery_metadata_and_cannot_block_next_start() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(format!("tanuki-update-unit-{}", nonce().unwrap()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let token = nonce().unwrap();
        let stage = root.join(format!("{PREFIX}{token}"));
        fs::create_dir(&stage).unwrap();
        fs::create_dir(stage.join("old")).unwrap();
        fs::create_dir(stage.join("new")).unwrap();
        fs::write(root.join(EXE), b"unchanged application").unwrap();
        fs::write(stage.join("helper.exe"), b"owned helper").unwrap();
        let plan = Plan {
            schema: 1,
            product: PRODUCT.into(),
            token,
            root: root.clone(),
            version: env!("CARGO_PKG_VERSION").into(),
            parent: std::process::id(),
            parent_started: 0,
            compact: false,
            changes: Vec::new(),
        };
        json_write(&stage.join("plan.json"), &plan).unwrap();
        journal(&stage, "complete", 100, "complete", None).unwrap();
        json_write(
            &root.join(POINTER),
            &stage.file_name().unwrap().to_string_lossy(),
        )
        .unwrap();
        let held = stage.join("old/held.bin");
        fs::write(&held, b"temporary backup").unwrap();
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&held)
            .unwrap();
        assert!(remove_stage(&stage, &root).is_err());
        assert!(!root.join(POINTER).exists());
        assert!(stage.join("plan.json").exists());
        assert!(stage.join("state.json").exists());
        assert_eq!(fs::read(root.join(EXE)).unwrap(), b"unchanged application");
        drop(lock);
        cleanup_orphans(&root);
        assert!(!stage.exists());
        assert_eq!(fs::read(root.join(EXE)).unwrap(), b"unchanged application");
        fs::remove_file(root.join(EXE)).unwrap();
        fs::remove_dir(root).unwrap();
    }
    #[test]
    fn payload_paths_cannot_escape_or_alias_managed_files() {
        for p in [
            "../a",
            "backend/../x",
            "backend/a:b",
            "backend/a\\b",
            "backend/CON.txt",
            "backend/nul",
            "backend/LPT1.log",
            "backend/foo.",
            "backend/x ",
            "backend//x",
            "backend/./x",
            "/backend/x",
            "Electron.exe",
            EXE_SLASH,
        ] {
            assert!(!safe_path(p), "{p}");
        }
        for p in [EXE, "backend/rust-speech/model.onnx", "backend/LICENSE"] {
            assert!(safe_path(p));
        }
    }
    const EXE_SLASH: &str = "tanuki-bcl-tauri.exe/other";
    #[test]
    fn manifest_requires_correct_product_platform_version_and_unique_files() {
        let p = Payload {
            path: EXE.into(),
            size: 100,
            sha256: "a".repeat(64),
        };
        let mut m = Manifest {
            schema: 1,
            product: PRODUCT.into(),
            platform: "windows-x86_64".into(),
            version: "1.0.0-tauri-beta.1".into(),
            files: vec![p.clone()],
        };
        assert!(validate(&m, &m.version).is_ok());
        assert!(validate(&m, "2.0.0").is_err());
        m.files.push(p);
        assert!(validate(&m, &m.version).is_err());
        m.files.pop();
        m.product = "Electron".into();
        assert!(validate(&m, &m.version).is_err());
    }
}
