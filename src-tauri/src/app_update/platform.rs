use super::{err, Result};
use std::{
    fs::{File, OpenOptions},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::Path,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::*,
    Storage::FileSystem::*,
    System::Threading::*,
    UI::{Controls::*, WindowsAndMessaging::*},
};
fn wide(value: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}
pub fn move_file(from: &Path, to: &Path, replace: bool) -> Result<()> {
    if unsafe {
        MoveFileExW(
            wide(from).as_ptr(),
            wide(to).as_ptr(),
            MOVEFILE_WRITE_THROUGH
                | if replace {
                    MOVEFILE_REPLACE_EXISTING
                } else {
                    0
                },
        )
    } == 0
    {
        Err(err(std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}
pub fn replace(destination: &Path, new: &Path, backup: Option<&Path>) -> Result<()> {
    if let Some(backup) = backup {
        if unsafe {
            ReplaceFileW(
                wide(destination).as_ptr(),
                wide(new).as_ptr(),
                wide(backup).as_ptr(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        } == 0
        {
            return Err(err(std::io::Error::last_os_error()));
        }
        Ok(())
    } else {
        move_file(new, destination, false)
    }
}
pub fn lock(path: &Path) -> Result<File> {
    super::ordinary(path)?;
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(path)
        .map_err(err)
}
struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

pub fn update_registration(root: &Path, version: &str) {
    if super::probe() {
        return;
    }
    use windows_sys::Win32::System::Registry::*;
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        let name =
            wide("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TanukiBCL Tauri Beta");
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            name.as_ptr(),
            0,
            KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_WOW64_64KEY,
            &mut key,
        ) != ERROR_SUCCESS
        {
            return;
        }
        let mut data = [0u16; 2048];
        let mut size = std::mem::size_of_val(&data) as u32;
        let mut kind = 0;
        let ok = RegQueryValueExW(
            key,
            wide("InstallLocation").as_ptr(),
            std::ptr::null(),
            &mut kind,
            data.as_mut_ptr().cast(),
            &mut size,
        ) == ERROR_SUCCESS
            && kind == REG_SZ;
        if ok {
            let text = String::from_utf16_lossy(
                &data[..data.iter().position(|c| *c == 0).unwrap_or(data.len())],
            );
            if Path::new(text.trim_matches('"'))
                .canonicalize()
                .is_ok_and(|p| p == root)
            {
                let value = wide(version);
                let _ = RegSetValueExW(
                    key,
                    wide("DisplayVersion").as_ptr(),
                    0,
                    REG_SZ,
                    value.as_ptr().cast(),
                    (value.len() * 2) as u32,
                );
            }
        }
        RegCloseKey(key);
    }
}
fn stamp(handle: HANDLE) -> Result<u64> {
    unsafe {
        let mut created: FILETIME = std::mem::zeroed();
        let mut exited = created;
        let mut kernel = created;
        let mut user = created;
        if GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) == 0 {
            return Err(err(std::io::Error::last_os_error()));
        }
        Ok((created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64)
    }
}
pub fn process_stamp(pid: u32) -> Result<u64> {
    unsafe {
        let handle = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
        if handle.0.is_null() {
            return Err(err(std::io::Error::last_os_error()));
        }
        stamp(handle.0)
    }
}
pub fn wait_process(pid: u32, created: u64, timeout: Duration) -> Result<()> {
    unsafe {
        let handle = Handle(OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,
            0,
            pid,
        ));
        if handle.0.is_null() {
            return if GetLastError() == ERROR_INVALID_PARAMETER {
                Ok(())
            } else {
                Err(err(std::io::Error::last_os_error()))
            };
        }
        if stamp(handle.0)? != created {
            return Ok(());
        }
        if WaitForSingleObject(handle.0, timeout.as_millis() as u32) == WAIT_OBJECT_0 {
            Ok(())
        } else {
            Err("アプリの終了を確認できませんでした".into())
        }
    }
}

// A native progress bar, on its own message-loop thread. Showing/updating it
// never activates a window; tests suppress it entirely. No browser is created.
pub struct Progress {
    sender: std::sync::mpsc::Sender<Option<(u32, String)>>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Progress {
    pub fn new() -> Self {
        let (sender, receiver) = std::sync::mpsc::channel::<Option<(u32, String)>>();
        let hidden = super::probe();
        let thread = std::thread::spawn(move || unsafe {
            let mut window = std::ptr::null_mut();
            let mut label = window;
            let mut bar = window;
            if !hidden {
                let controls = INITCOMMONCONTROLSEX {
                    dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32,
                    dwICC: ICC_PROGRESS_CLASS,
                };
                InitCommonControlsEx(&controls);
                // STATIC is a built-in top-level class; omit close/minimize to
                // keep an in-flight file transaction from being interrupted.
                window = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    wide("STATIC").as_ptr(),
                    wide("ベタクルを更新しています").as_ptr(),
                    WS_CAPTION | WS_BORDER,
                    (GetSystemMetrics(SM_CXSCREEN) - 440) / 2,
                    (GetSystemMetrics(SM_CYSCREEN) - 150) / 2,
                    440,
                    150,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                );
                label = CreateWindowExW(
                    0,
                    wide("STATIC").as_ptr(),
                    wide("更新を準備しています").as_ptr(),
                    WS_CHILD | WS_VISIBLE,
                    22,
                    22,
                    390,
                    26,
                    window,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                );
                bar = CreateWindowExW(
                    0,
                    PROGRESS_CLASSW,
                    wide("").as_ptr(),
                    WS_CHILD | WS_VISIBLE | PBS_SMOOTH as u32,
                    22,
                    62,
                    390,
                    24,
                    window,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                );
                SendMessageW(bar, PBM_SETRANGE32, 0, 100);
                ShowWindow(window, SW_SHOWNOACTIVATE);
            }
            loop {
                match receiver.recv_timeout(Duration::from_millis(30)) {
                    Ok(Some((percent, message))) => {
                        if !hidden {
                            SetWindowTextW(label, wide(format!("{message}　{percent}%")).as_ptr());
                            SendMessageW(bar, PBM_SETPOS, percent.min(100) as usize, 0);
                        }
                    }
                    Ok(None) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                }
                if !hidden {
                    let mut message: MSG = std::mem::zeroed();
                    while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                        TranslateMessage(&message);
                        DispatchMessageW(&message);
                    }
                }
            }
            if !window.is_null() {
                DestroyWindow(window);
            }
        });
        Self {
            sender,
            thread: Some(thread),
        }
    }
    pub fn set(&mut self, percent: u32, message: &str) {
        let _ = self.sender.send(Some((percent, message.into())));
    }
}
impl Drop for Progress {
    fn drop(&mut self) {
        let _ = self.sender.send(None);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
