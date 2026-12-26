use super::local_speech::LocalSpeech;
use crate::voice::live_speech_audio::LiveAudio;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, PartialEq)]
pub(crate) struct Speaker {
    pub name: String,
    pub color: Option<String>,
}
struct Line {
    speaker: Speaker,
    text: String,
    until: Instant,
}

#[derive(Default)]
struct State {
    settings: Value,
    address: Option<(u16, String)>,
    audio: HashMap<String, (LiveAudio, Speaker, u64)>,
    lines: HashMap<String, Line>,
    sequence: u64,
}

pub(crate) struct Captions {
    state: Mutex<State>,
    enabled: AtomicBool,
    stopped: AtomicBool,
    worker: Mutex<()>,
    model: LocalSpeech,
    start: Instant,
}

impl Default for Captions {
    fn default() -> Self {
        Self {
            state: Mutex::new(State::default()),
            enabled: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            worker: Mutex::new(()),
            model: LocalSpeech::default(),
            start: Instant::now(),
        }
    }
}

impl Captions {
    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    pub fn configure(self: &Arc<Self>, options: &Value) {
        let mut state = self.state.lock().unwrap();
        let saved = options["obsCaptionUrl"].as_str().unwrap_or("");
        if state.address.is_none() && (options["obsCaptions"] == true || !saved.is_empty()) {
            self.open(&mut state, saved);
        }
        let enable = options["obsCaptions"] == true && state.address.is_some();
        if !enable || options["obsCaptionPeers"] != state.settings["obsCaptionPeers"] {
            state.audio.clear();
            state.lines.clear();
        }
        state.settings = options.clone();
        let starting = !self.enabled.swap(enable, Ordering::AcqRel) && enable;
        self.model.set_active(enable);
        if starting {
            let owned = self.clone();
            thread::spawn(move || owned.recognize());
        }
    }

    pub fn url(&self) -> Option<String> {
        self.state
            .lock()
            .unwrap()
            .address
            .as_ref()
            .map(|(port, path)| format!("http://127.0.0.1:{port}{path}"))
    }

    pub fn status(&self) -> Value {
        let mut info = self.model.refresh_status();
        info["url"] = json!(self.url());
        info
    }

    pub fn clear(&self) {
        let mut state = self.state.lock().unwrap();
        state.audio.clear();
        state.lines.clear();
    }

    pub fn retain(&self, speakers: &HashMap<String, Speaker>) {
        if !self.enabled() {
            return;
        }
        self.state
            .lock()
            .unwrap()
            .audio
            .retain(|key, (_, speaker, _)| speakers.get(key) == Some(speaker));
    }

    pub fn push(&self, id: &str, speaker: &Speaker, pcm: impl Iterator<Item = f32>) {
        if !self.enabled() {
            return;
        }
        let mut state = self.state.lock().unwrap();
        if !self.enabled() || (id != "local" && state.settings["obsCaptionPeers"] == false) {
            return;
        }
        if !state.audio.contains_key(id) && state.audio.len() < 21 {
            state.sequence = state.sequence.wrapping_add(1);
            let sequence = state.sequence;
            state.audio.insert(
                id.to_owned(),
                (Default::default(), speaker.clone(), sequence),
            );
        }
        let Some((capture, _, _)) = state.audio.get_mut(id) else {
            return;
        };
        let mut filtered = Vec::with_capacity(320);
        let mut sum = 0.0;
        for (index, sample) in pcm.enumerate() {
            sum += sample;
            if index % 3 == 2 {
                filtered.push((sum / 3.0 * 32768.0).round().clamp(-32768.0, 32767.0) as i16);
                sum = 0.0;
            }
        }
        capture.append(&filtered, self.now());
    }

    fn now(&self) -> u64 {
        self.start.elapsed().as_millis() as u64 + 1
    }

    fn recognize(&self) {
        // A single worker remains active while the feature is enabled.
        let _guard = self.worker.lock().unwrap();
        while self.enabled() && !self.stopped.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(65));
            let job = {
                let mut state = self.state.lock().unwrap();
                let now = self.now();
                state.lines.retain(|_, line| line.until > Instant::now());
                let mut keys: Vec<_> = state
                    .audio
                    .iter()
                    .map(|(id, (capture, _, _))| (id.clone(), capture.caption_ended(now)))
                    .collect();
                keys.sort_by_key(|(_, ended)| !*ended);
                keys.into_iter().find_map(|(key, _)| {
                    let (capture, speaker, generation) = state.audio.get_mut(&key)?;
                    Some((key, speaker.clone(), *generation, capture.take_caption(now)?))
                })
            };
            let Some((id, speaker, generation, wav)) = job else {
                continue;
            };
            let Ok(Some(text)) = self.model.transcribe_caption(&wav) else {
                continue;
            };
            if text.trim().is_empty() {
                continue;
            }
            let mut state = self.state.lock().unwrap();
            if self.enabled()
                && state
                    .audio
                    .get(&id)
                    .is_some_and(|entry| entry.2 == generation)
            {
                state.lines.insert(
                    id,
                    Line {
                        speaker,
                        text: text.trim().to_owned(),
                        until: Instant::now() + Duration::from_secs(5),
                    },
                );
            }
        }
    }

    fn open(self: &Arc<Self>, state: &mut State, saved: &str) {
        let previous = saved.strip_prefix("http://127.0.0.1:").and_then(|rest| {
            let (port, key) = rest.split_once('/')?;
            let port = port.parse::<u16>().ok().filter(|value| *value >= 1024)?;
            (key.len() == 40 && key.bytes().all(|byte| byte.is_ascii_hexdigit()))
                .then(|| (port, format!("/{key}")))
        });
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, previous.as_ref().map_or(0, |v| v.0)))
                .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)));
        let Ok(listener) = listener else { return };
        let Ok(address) = listener.local_addr() else {
            return;
        };
        let path = if let Some((_, path)) = previous {
            path
        } else {
            let mut random = [0u8; 20];
            if getrandom::fill(&mut random).is_err() {
                return;
            }
            format!(
                "/{}",
                random
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>()
            )
        };
        state.address = Some((address.port(), path.clone()));
        let owned = self.clone();
        thread::spawn(move || {
            if listener.set_nonblocking(true).is_err() {
                return;
            }
            while !owned.stopped.load(Ordering::Acquire) {
                if let Ok((stream, _)) = listener.accept() {
                    let _ = owned.respond(stream, address.port(), &path);
                } else {
                    thread::sleep(Duration::from_millis(15));
                }
            }
        });
    }

    fn respond(&self, mut stream: TcpStream, port: u16, path: &str) -> std::io::Result<()> {
        let timeout = Some(Duration::from_millis(800));
        stream.set_read_timeout(timeout)?;
        stream.set_write_timeout(timeout)?;
        let mut buffer = [0; 8192];
        let mut size = 0;
        let request = loop {
            if size == buffer.len() {
                return Ok(());
            }
            let count = stream.read(&mut buffer[size..])?;
            if count == 0 {
                return Ok(());
            }
            size += count;
            if let Some(end) = buffer[..size]
                .windows(4)
                .position(|window| window == b"\r\n\r\n")
            {
                let Ok(request) = std::str::from_utf8(&buffer[..end]) else {
                    return Ok(());
                };
                break request;
            }
        };
        let mut headers = request.split("\r\n");
        let route = headers.next().and_then(|line| {
            let mut words = line.split_ascii_whitespace();
            (words.next() == Some("GET"))
                .then(|| words.next())
                .flatten()
        });
        let host = format!("127.0.0.1:{port}");
        let hosts: Vec<_> = headers
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| name.eq_ignore_ascii_case("host"))
            .collect();
        if hosts.len() != 1 || hosts[0].1.trim() != host {
            return Ok(());
        }
        let (status, mime, body) = match route {
            Some(route) if route == path => (
                "200 OK",
                "text/html",
                include_str!("obs_captions.html").to_owned(),
            ),
            Some(route) if route.strip_suffix("/captions") == Some(path) => {
                ("200 OK", "application/json", self.frame().to_string())
            }
            _ => ("404 Not Found", "text/plain", String::new()),
        };
        write!(stream, "HTTP/1.1 {status}\r\nContent-Type: {mime}; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Security-Policy: default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'\r\n\r\n{body}", body.len())
    }

    fn frame(&self) -> Value {
        let state = self.state.lock().unwrap();
        let options = &state.settings;
        let mut lines: Vec<_> = state
            .lines
            .values()
            .filter(|line| line.until > Instant::now())
            .collect();
        lines.sort_by_key(|line| line.until);
        let max_speakers = options["obsCaptionMaxSpeakers"].as_f64().unwrap_or(3.0).round().clamp(1.0, 20.0) as usize;
        let skip = lines.len().saturating_sub(max_speakers);
        let lines: Vec<_> = lines.into_iter().skip(skip).map(|line| json!({
            "name": if options["obsCaptionShowNames"] != false { &line.speaker.name } else { "" },
            "text": line.text,
            "color": line.speaker.color.as_deref().filter(|_| options["obsCaptionPlayerColors"] != false).and_then(valid_color),
        })).collect();
        let count = setting_number(&options["obsCaptionOutlineCount"], 1, 3) as usize;
        let colors: Vec<_> = ["#ffffff", "#000000", "#ffffff"]
            .iter()
            .enumerate()
            .take(count)
            .map(|(i, fallback)| {
                options[["obsCaptionInner", "obsCaptionOuter", "obsCaptionThird"][i]]
                    .as_str()
                    .and_then(valid_color)
                    .unwrap_or(fallback)
            })
            .collect();
        let widths: Vec<_> = [
            "obsCaptionInnerWidth",
            "obsCaptionOuterWidth",
            "obsCaptionThirdWidth",
        ]
        .iter()
        .take(count)
        .map(|key| setting_number(&options[*key], 0, 20))
        .collect();
        json!({
            "lines": lines,
            "fontFamily": options["obsCaptionFontFamily"].as_str().filter(|font| font.len() <= 200).unwrap_or(""),
            "fontSize": setting_number(&options["obsCaptionFontSize"], 0, 160),
            "textColor": options["obsCaptionTextColor"].as_str().and_then(valid_color).unwrap_or("#202020"),
            "outlineColors": colors,
            "outlineWidths": widths,
        })
    }

    pub fn stop(&self) {
        self.enabled.store(false, Ordering::Release);
        self.stopped.store(true, Ordering::Release);
        self.model.set_active(false);
    }
}

fn setting_number(value: &Value, min: u16, max: u16) -> u16 {
    value
        .as_f64()
        .unwrap_or(f64::from(min))
        .round()
        .clamp(f64::from(min), f64::from(max)) as u16
}

fn valid_color(value: &str) -> Option<&str> {
    (value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit))
    .then_some(value)
}

pub fn fonts() -> Vec<String> {
    use std::collections::BTreeSet;
    use windows_sys::Win32::Graphics::Gdi::{
        EnumFontFamiliesExW, GetDC, ReleaseDC, LOGFONTW, TEXTMETRICW,
    };
    unsafe extern "system" fn collect(
        font: *const LOGFONTW,
        _: *const TEXTMETRICW,
        _: u32,
        data: isize,
    ) -> i32 {
        let name = unsafe { &(*font).lfFaceName };
        let end = name
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(name.len());
        if end > 0 && name[0] != u16::from(b'@') {
            unsafe { &mut *(data as *mut BTreeSet<String>) }
                .insert(String::from_utf16_lossy(&name[..end]));
        }
        1
    }
    let mut result = BTreeSet::new();
    unsafe {
        let dc = GetDC(std::ptr::null_mut());
        if !dc.is_null() {
            let mut font: LOGFONTW = std::mem::zeroed();
            font.lfCharSet = 1;
            EnumFontFamiliesExW(
                dc,
                &mut font,
                Some(collect),
                &mut result as *mut _ as isize,
                0,
            );
            ReleaseDC(std::ptr::null_mut(), dc);
        }
    }
    result.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caption_speaker_limit_changes_without_losing_active_lines() {
        let captions = Captions::default();
        let now = Instant::now();
        for i in 0..5 {
            captions.state.lock().unwrap().lines.insert(i.to_string(), Line {
                speaker: Speaker { name: i.to_string(), color: None },
                text: i.to_string(),
                until: now + Duration::from_secs(60 + i),
            });
        }
        assert_eq!(captions.frame()["lines"].as_array().unwrap().len(), 3);
        for (limit, count) in [(1, 1), (4, 4), (20, 5), (0, 1)] {
            captions.state.lock().unwrap().settings = json!({"obsCaptionMaxSpeakers":limit});
            let frame = captions.frame();
            let lines = frame["lines"].as_array().unwrap();
            assert_eq!(lines.len(), count);
            assert_eq!(lines.last().unwrap()["text"], "4");
        }
    }
}
