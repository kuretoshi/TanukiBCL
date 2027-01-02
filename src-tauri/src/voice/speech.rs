//! Vosk runs on its own bounded worker. No decoder/model work takes place in
//! WASAPI, the mixer, or the signaling event loop.
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    ffi::{c_char, c_void, CStr, CString},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};
use unicode_normalization::UnicodeNormalization;
pub fn valid_stone_word(word: &str, maximum: usize) -> bool {
    static WORD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    (1..=12).contains(&maximum)
        && word.encode_utf16().count() <= 64
        && (1..=maximum).contains(&word.chars().count())
        && word.nfkc().eq(word.chars())
        && WORD
            .get_or_init(|| regex::Regex::new(r"^[\p{L}\p{Nd}ー々]+$").unwrap())
            .is_match(word)
}
fn recognised_stone_word(tokens: &Value, final_result: bool, maximum: usize) -> Option<String> {
    let text = crate::native::stone_dictionary::matching::confident_transcript(tokens, final_result)?;
    crate::native::stone_dictionary::matching::text_prefix(&text, maximum)
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn normalise(text: &str) -> String {
    text.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| !c.is_whitespace() && !"、。！!？?・".contains(*c))
        .map(|c| {
            if ('ァ'..='ヶ').contains(&c) {
                char::from_u32(c as u32 - 0x60).unwrap()
            } else {
                c
            }
        })
        .collect()
}
fn forbidden_spelling(text: &str) -> String {
    static INITIALISM: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    // No lookahead: keep the non-Latin suffix in the replacement.
    let normal = normalise(text);
    INITIALISM.get_or_init(|| regex::Regex::new(r"(^|[^a-z])ng($|[^a-z])").unwrap())
        .replace_all(&normal, "${1}えぬじー${2}").into_owned()
}
fn expand_long_vowels(reading: &str) -> String {
    const GROUPS: [&str; 5] = ["ぁあかがさざただなはばぱまゃやらゎわゕ", "ぃいきぎしじちぢにひびぴみりゐ", "ぅうくぐすずつづぬふぶぷむゅゆるゔ", "ぇえけげせぜてでねへべぺめれゑゖ", "ぉおこごそぞとどのほぼぽもょよろを"];
    let mut output = String::new();
    for c in reading.chars() {
        let vowel = output.chars().next_back().and_then(|previous| GROUPS.iter().position(|group| group.contains(previous)));
        output.push(match (c, vowel) { ('ー', Some(v)) => ['あ','い','う','え','お'][v], ('う', Some(4)) => 'お', _ => c });
    }
    output
}
fn contains_forbidden<'a>(text: &str, words: impl Iterator<Item = &'a str>) -> bool {
    let spelling = forbidden_spelling(text);
    let normal = expand_long_vowels(&spelling);
    words.map(forbidden_spelling).any(|word| {
        // In そのうた, the preceding の must not absorb the initial う of うた.
        word.encode_utf16().count() >= 2
            && (spelling.contains(&word) || normal.contains(&expand_long_vowels(&word)))
    })
}
fn matches_forbidden(text: &str, words: &[Value], dictionary: &crate::native::stone_dictionary::Dictionary) -> bool {
    if !(1..=3).contains(&words.len()) { return false; }
    let words = words.iter().filter_map(Value::as_str);
    // Check the original sentence before a compound or contextual IME reading can hide a hit.
    if contains_forbidden(text, words.clone()) { return true; }
    let readings: Vec<_> = std::iter::once(text).chain(words)
        .map(|s| normalise(&dictionary.replace(s, true))).collect();
    if contains_forbidden(&readings[0], readings[1..].iter().map(String::as_str)) { return true; }
    static KANJI: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let kanji = KANJI.get_or_init(|| regex::Regex::new(r"[\p{Han}々〆]").unwrap());
    if !readings.iter().any(|t| kanji.is_match(t)) { return false; }
    let Some(converted) = super::japanese_reading::read(readings) else { return false; };
    contains_forbidden(&converted[0], converted[1..].iter().map(String::as_str).filter(|t| !kanji.is_match(t)))
}
pub fn matches(text: &str, job: &Value, final_result: bool) -> bool {
    matches_dictionary(text, job, final_result, &crate::native::stone_dictionary::Dictionary::default())
}
pub fn matches_dictionary(text:&str,job:&Value,final_result:bool,dictionary:&crate::native::stone_dictionary::Dictionary)->bool{
    if text.encode_utf16().count()>4096{return false;}
    if job["kind"] == "ng" {
        return final_result && job["words"].as_array()
            .is_some_and(|words| matches_forbidden(text, words, dictionary));
    }
    let text=dictionary.replace(text,false);
    // TopMaker alone sends these three spellings. Never correct partial or NG results.
    if final_result && job["kind"] == "hero" && job["words"] == json!(["GOシュート", "ゴーシュート", "Go shoot"]) {
        static SHOT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let shot = SHOT.get_or_init(|| regex::Regex::new(
            r"^(?:(?:ご[ーう]?|go|5|五|号)しゅ[ーう]?と|(?:ご|5|五|合|豪|剛|う|うぉ|ぉ)州ゅ?ー?と|5しゅ途|(?:りお|[利理][お王]|うぉー)しゅーと)$"
        ).unwrap());
        if shot.is_match(&normalise(&text)) { return true; }
    }
    let mut job=job.clone();
    if let Some(words)=job["words"].as_array(){job["words"]=json!(words.iter().filter_map(Value::as_str).map(|word|dictionary.replace(word,false)).collect::<Vec<_>>());}
    matches_plain(&text,&job,final_result)
}
fn matches_plain(text: &str, job: &Value, final_result: bool) -> bool {
    if text.encode_utf16().count() > 4096 {
        return false;
    }
    let words = job["words"].as_array();
    let default = words.is_none_or(Vec::is_empty)
        || words.and_then(|ws| ws.first()).is_some_and(|v| v == "変身");
    if default {
        let n: String = text
            .nfkc()
            .filter(|c| !c.is_whitespace() && !"、。！!？?・".contains(*c))
            .collect();
        if n.contains("変身")
            || n.contains("へんしん")
            || n.contains("ヘンシン")
            || (final_result && matches!(n.as_str(), "返信" | "変信" | "返身"))
        {
            return true;
        }
    }
    let n = normalise(text);
    let literal = words
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .any(|w| {
            let w = normalise(w);
            w.encode_utf16().count() >= 2 && n.contains(&w)
        });
    if literal { return true; }
    // SenseVoice can transcribe the custom trigger 蒸着 as 乗着. Like the
    // default 変身/返信 correction, accept only the whole final utterance and
    // only when that trigger (or its reading) was configured. Never apply to NG.
    final_result && job["kind"] == "hero" && n == "乗着"
        && words.into_iter().flatten().filter_map(Value::as_str)
            .any(|w| matches!(normalise(w).as_str(), "蒸着" | "じょうちゃく"))
}
#[derive(Clone, Default)]
struct Config {
    dictionary: crate::native::stone_dictionary::Dictionary,
    local_neural: bool,
    session: String,
    inputs: HashMap<String, (u64, Vec<Value>)>,
}
pub enum Event {
    Ready(String, u64, bool),
    Word(String, u64, u64, String, String, Arc<AtomicU8>),
    Audio(String, u64, u64, Vec<u8>, Arc<AtomicU8>),
    LiveAudio(String, u64, Vec<Value>, u64, Vec<u8>, Arc<AtomicBool>),
    Error(String),
}
struct Input {
    at: u64,
    session: String,
    signature: String,
    key: String,
    pcm: Vec<f32>,
}
struct Worker {
    config: Arc<Mutex<Config>>,
    audio: mpsc::SyncSender<Input>,
    events: mpsc::Receiver<Event>,
    stop: Arc<AtomicBool>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
#[derive(Default)]
pub struct Speech {
    worker: Option<Worker>,
    path: PathBuf,
}
impl Speech {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            ..Default::default()
        }
    }
    pub fn configure(&mut self,state:&Value,inputs:Vec<(String,u64)>) {
        let mut config = Config {
            session: state["session"].as_str().unwrap_or("").into(),
            local_neural: state["localNeuralConfigured"]==true,
            dictionary: crate::native::stone_dictionary::Dictionary::from_room(&state["stoneDictionary"]),
            ..Default::default()
        };
        for (key,id) in inputs {
            let jobs:Vec<_>=state["players"].as_array().into_iter().flatten().filter(|p|p["playerId"]==id&&(p["recognizer"]!="local-neural"||config.local_neural)).cloned().collect();
            if !jobs.is_empty(){config.inputs.insert(key,(id,jobs));}
        }
        if config.inputs.is_empty() {
            if let Some(w) = self.worker.take() {
                *w.config.lock().unwrap() = config;
            }
            return;
        }
        if self.worker.is_none() {
            let shared = Arc::new(Mutex::new(Config::default()));
            let owned = shared.clone();
            let (audio, rx) = mpsc::sync_channel::<Input>(32);
            let (tx, events) = mpsc::sync_channel(64);
            let stop = Arc::new(AtomicBool::new(false));
            let cancel = stop.clone();
            let path = self.path.clone();
            std::thread::Builder::new()
                .name("native-speech".into())
                .spawn(move || run(path, owned, rx, tx, cancel))
                .expect("speech worker");
            self.worker = Some(Worker {
                config: shared,
                audio,
                events,
                stop,
            });
        }
        *self.worker.as_ref().unwrap().config.lock().unwrap() = config;
    }
    pub fn sender(&self) -> Option<Sender> {
        self.worker.as_ref().map(|w| Sender {
            config: w.config.clone(),
            audio: w.audio.clone(),
        })
    }
    pub fn events(&self) -> Vec<Event> {
        self.worker
            .as_ref()
            .map(|w| w.events.try_iter().take(64).collect())
            .unwrap_or_default()
    }
}
#[derive(Clone)]
pub struct Sender {
    config: Arc<Mutex<Config>>,
    audio: mpsc::SyncSender<Input>,
}
impl Sender {
    pub fn accepts(&self, key: &str) -> bool {
        self.config.lock().unwrap().inputs.contains_key(key)
    }
    pub fn push(&self, key: &str, pcm: &[f32]) {
        let config = self.config.lock().unwrap();
        let Some((_,jobs)) = config.inputs.get(key) else { return; };
        if pcm.len() > 5760 { return; }
        let _ = self.audio.try_send(Input {
            at: now().saturating_sub(pcm.len() as u64/48), session: config.session.clone(), signature: job_signature(jobs), key: key.into(),
            pcm: pcm
                .iter()
                .map(|v| (v * 32768.).clamp(-32768., 32767.))
                .collect(),
        });
    }
}
type Ptr = *mut c_void;
// Tauri resolves Windows resources through a canonical (verbatim) path.
// Vosk/Kaldi's narrow file APIs do not accept that prefix, even though the
// same model opens successfully through the ordinary drive/UNC spelling.
fn model_c_path(path: &Path) -> Result<CString, String> {
    let path = path.join("model");
    let text = path.to_str().ok_or("音声認識モデルのパスを変換できません")?;
    let ordinary = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(drive) = text.strip_prefix(r"\\?\") {
        let bytes = drive.as_bytes();
        if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
            return Err("音声認識モデルのパス形式に対応していません".into());
        }
        drive.to_owned()
    } else {
        text.to_owned()
    };
    CString::new(ordinary).map_err(|e| e.to_string())
}

struct Api {
    module: windows_sys::Win32::Foundation::HMODULE,
    model_new: unsafe extern "C" fn(*const c_char) -> Ptr,
    model_free: unsafe extern "C" fn(Ptr),
    new: unsafe extern "C" fn(Ptr, f32) -> Ptr,
    free: unsafe extern "C" fn(Ptr),
    accept: unsafe extern "C" fn(Ptr, *const f32, i32) -> i32,
    result: unsafe extern "C" fn(Ptr) -> *const c_char,
    partial: unsafe extern "C" fn(Ptr) -> *const c_char,
    final_result: unsafe extern "C" fn(Ptr) -> *const c_char,
    set_words: unsafe extern "C" fn(Ptr, i32),
}
impl Api {
    fn load(path: &Path) -> Result<Self, String> {
        use windows_sys::Win32::System::LibraryLoader::*;
        let file = path.join("libvosk.dll");
        let wide: Vec<_> = file
            .as_os_str()
            .to_string_lossy()
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let module = unsafe {
            LoadLibraryExW(
                wide.as_ptr(),
                std::ptr::null_mut(),
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            )
        };
        if module.is_null() {
            return Err(format!(
                "音声認識ライブラリを読み込めません: {}",
                std::io::Error::last_os_error()
            ));
        }
        macro_rules! load {
            ($name:literal) => {{
                let p = unsafe { GetProcAddress(module, concat!($name, "\0").as_ptr()) }
                    .ok_or(concat!("Missing ", $name))?;
                unsafe { std::mem::transmute(p) }
            }};
        }
        let log: unsafe extern "C" fn(i32) = load!("vosk_set_log_level");
        unsafe { log(-1) };
        Ok(Self {
            module,
            model_new: load!("vosk_model_new"),
            model_free: load!("vosk_model_free"),
            new: load!("vosk_recognizer_new"),
            free: load!("vosk_recognizer_free"),
            accept: load!("vosk_recognizer_accept_waveform_f"),
            result: load!("vosk_recognizer_result"),
            partial: load!("vosk_recognizer_partial_result"),
            final_result: load!("vosk_recognizer_final_result"),
            set_words: load!("vosk_recognizer_set_words"),
        })
    }
}
impl Drop for Api {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::FreeLibrary(self.module);
        }
    }
}
struct Decoder {
    ptr: Ptr,
    signature: String,
    jobs: Vec<Value>,
    partial_at: Option<Instant>,
}
fn job_signature(jobs: &[Value]) -> String {
    let mut signatures: Vec<_> = jobs.iter().map(|job| {
        let mut identity = job.clone();
        if let Some(fields) = identity.as_object_mut() { fields.remove("expires"); }
        identity.to_string()
    }).collect();
    signatures.sort();
    serde_json::to_string(&signatures).unwrap()
}
fn buffered(j:&Value)->bool { j["recognizer"]=="local-neural" }
// Protocol 2 shares the hero channel with authentication and radio tasks above one billion.
fn is_transformation(job: &Value) -> bool {
    job["kind"] == "hero" && job["request"].as_u64().is_some_and(|r| (1..1_000_000_000).contains(&r))
}
struct LiveSignature {
    current: String,
    remaining_ng: Option<String>,
}
impl LiveSignature {
    fn new(jobs: &[Value]) -> Self {
        // A hero preview can finish before the regular NG pass. Keep that audio
        // only when the very same NG job remains, never when a new hero arms.
        let remaining_ng = if jobs.iter().any(is_transformation) {
            jobs.iter().find(|j| j["kind"] == "ng").map(|ng| job_signature(std::slice::from_ref(ng)))
        } else { None };
        Self { current: job_signature(jobs), remaining_ng }
    }
    fn retain(&mut self, jobs: &[Value]) -> bool {
        let next = job_signature(jobs);
        if self.current == next { return true; }
        if self.remaining_ng.as_ref() != Some(&next) { return false; }
        self.current = next;
        self.remaining_ng = None;
        true
    }
}
fn shared_live(j:&Value,local_neural:bool)->bool {local_neural && j["kind"]!="stone"}
fn buffered_or_warm(j:&Value,local_neural:bool)->bool {buffered(j) || shared_live(j,local_neural) || local_neural && j["kind"]=="stone" && j["request"]==0}
fn append_recording(job: &Value, pcm: &mut Vec<i16>, activity: &mut super::live_speech_audio::LiveAudio, samples: &[i16], at: u64) {
    let start = job["recordStarted"].as_u64().unwrap_or(u64::MAX).saturating_sub(at).saturating_mul(16).min(samples.len() as u64) as usize;
    let end = job["recordUntil"].as_u64().unwrap_or(0).saturating_sub(at).saturating_mul(16).min(samples.len() as u64) as usize;
    if end > start {
        let end = end.min(start + 160000usize.saturating_sub(pcm.len()));
        pcm.extend_from_slice(&samples[start..end]);
        activity.append(&samples[start..end], at + start as u64 / 16);
    }
}
fn run(
    path: PathBuf,
    config: Arc<Mutex<Config>>,
    audio: mpsc::Receiver<Input>,
    events: mpsc::SyncSender<Event>,
    stop: Arc<AtomicBool>,
) {
    let mut api: Option<Api> = None;
    let mut model: Ptr = std::ptr::null_mut();
    let mut warm: HashMap<String, VecDeque<(u64, Vec<i16>)>> = HashMap::new();
    let mut recordings: HashMap<String, (Value, Vec<i16>, super::live_speech_audio::LiveAudio, Arc<AtomicU8>)> = HashMap::new();
    let mut live: HashMap<String, (LiveSignature, super::live_speech_audio::LiveAudio, Arc<AtomicBool>)> = HashMap::new();
    let mut decoders: HashMap<String, Decoder> = HashMap::new();
    let mut session = String::new();
    let mut handled = HashSet::new();
    let mut pending_words: HashMap<String, Arc<AtomicU8>> = HashMap::new();
    let mut retry = Instant::now();
    let mut ready = HashSet::new();
    let mut last_ready = Instant::now() - Duration::from_secs(1);
    while !stop.load(Ordering::Relaxed) {
        let c = config.lock().unwrap().clone();
        let t = now();
        let enabled = !c.inputs.is_empty();
        let changed = session != c.session;
        if changed || !enabled {
            recordings.clear(); warm.clear(); live.clear();
            if let Some(a) = &api {
                for (_, d) in decoders.drain() {
                    unsafe { (a.free)(d.ptr) }
                }
            }
            handled.clear();
            pending_words.clear();
            ready.clear();
            session = c.session.clone();
            if !enabled {
                if let Some(a) = &api {
                    if !model.is_null() {
                        unsafe { (a.model_free)(model) }
                        model = std::ptr::null_mut();
                    }
                }
                api = None;
            }
        }
        // A single full transcript can satisfy both hero and NG jobs. A renewed
        // NG deadline does not reset the audio, but a new request/word does.
        let live_jobs: HashMap<_,_> = c.inputs.iter().filter_map(|(key,(id,jobs))| {
            let jobs: Vec<_> = jobs.iter().filter(|j| shared_live(j,c.local_neural) && j["request"].as_u64().is_some_and(|r|r>0) && j["expires"].as_u64().unwrap_or(0)>t).cloned().collect();
            (!jobs.is_empty()).then_some((key.clone(),(*id,jobs)))
        }).collect();
        live.retain(|key,(signature,_,_)|live_jobs.get(key).is_some_and(|(_,jobs)|signature.retain(jobs)));
        // Leave other speakers' audio buffered until a live worker slot is free.
        let mut in_flight = live.values().filter(|(_, _, busy)| busy.load(Ordering::Acquire)).count();
        for (key,(id,jobs)) in &live_jobs {
            let (_,audio,busy)=live.entry(key.clone()).or_insert_with(||(LiveSignature::new(jobs),super::live_speech_audio::LiveAudio::default(),Arc::new(AtomicBool::new(false))));
            if in_flight < 4 && !busy.load(Ordering::Acquire) {
                if let Some(clip) = audio.take_live(t, jobs.iter().any(is_transformation)) {
                    busy.store(true,Ordering::Release);
                    let refs = jobs.iter().filter(|j| !clip.hero_only || is_transformation(j))
                        .map(|j| json!({"kind": j["kind"], "request": j["request"], "partial": !clip.ended && is_transformation(j)}))
                        .collect();
                    if events.try_send(Event::LiveAudio(c.session.clone(),*id,refs,t,clip.wav,busy.clone())).is_err(){
                        busy.store(false,Ordering::Release);
                    } else {
                        in_flight += 1;
                    }
                }
            }
        }
        let needs_vosk = c.inputs.values().any(|(_,jobs)|jobs.iter().any(|j|!buffered_or_warm(j,c.local_neural)));
        if !needs_vosk {
            if let Some(a)=&api {
                for (_,d) in decoders.drain(){unsafe{(a.free)(d.ptr)}}
                if !model.is_null(){unsafe{(a.model_free)(model)}model=std::ptr::null_mut();}
            }
            api=None;
        }
        if needs_vosk && model.is_null() && Instant::now() >= retry {
            let loaded = (|| {
                let a = Api::load(&path)?;
                let model_path = model_c_path(&path)?;
                let m = unsafe { (a.model_new)(model_path.as_ptr()) };
                if m.is_null() {
                    return Err("日本語音声認識モデルを読み込めません".to_string());
                }
                Ok((a, m))
            })();
            match loaded {
                Ok((a, m)) => {
                    api = Some(a);
                    model = m;
                }
                Err(e) => {
                    let _ = events.try_send(Event::Error(e));
                    retry = Instant::now() + Duration::from_secs(10);
                }
            }
        }
        let active_recordings: HashMap<_,_> = c.inputs.iter().filter_map(|(key,(id,jobs))| {
            if jobs.iter().any(|j|buffered_or_warm(j,c.local_neural)) && last_ready.elapsed() >= Duration::from_millis(200) { let _ = events.try_send(Event::Ready(c.session.clone(),*id,c.local_neural&&jobs.iter().any(|j|j["kind"]=="stone"))); }
            jobs.iter().find(|j|buffered(j) && j["request"].as_u64().is_some_and(|r|r>0) && j["expires"].as_u64().unwrap_or(0)>t && !handled.contains(&format!("{}:{}:{}",j["playerId"],j["kind"],j["request"]))).map(|job|(key.clone(),job.clone()))
        }).collect();
        recordings.retain(|key,(job,_,_,_)|active_recordings.get(key).is_some_and(|live|live["request"] == job["request"]));
        for (key, job) in active_recordings {
            let capture = recordings.entry(key.clone()).or_insert_with(|| {
                let mut pcm = Vec::new();
                let mut activity = super::live_speech_audio::LiveAudio::default();
                if let Some(parts) = warm.get(&key) { for (at, samples) in parts { append_recording(&job, &mut pcm, &mut activity, samples, *at); } }
                (job.clone(),pcm,activity,Arc::new(AtomicU8::new(0)))
            });
            let identity = format!("{}:{}:{}",job["playerId"],job["kind"],job["request"]);
            if capture.3.load(Ordering::Acquire) == 2 { handled.insert(identity); continue; }
            if capture.3.load(Ordering::Acquire) == 1 { continue; }
            let final_attempt = job["recordUntil"].as_u64().unwrap_or(0) <= t;
            if !final_attempt && !capture.2.ended(t) { continue; }
            let Some(wav) = crate::native::speech_audio::wav(&capture.1) else { if final_attempt { handled.insert(identity); } continue; };
            let _ = capture.2.take(t);
            capture.3.store(1,Ordering::Release);
            let event = Event::Audio(c.session.clone(),job["playerId"].as_u64().unwrap_or(256),job["request"].as_u64().unwrap_or(0),wav,capture.3.clone());
            if events.try_send(event).is_err() { capture.3.store(0,Ordering::Release); }
            else if final_attempt { handled.insert(identity); }
        }
        if api.is_none() && last_ready.elapsed() >= Duration::from_millis(200) { last_ready = Instant::now(); }
        if let Some(a) = &api {
            if last_ready.elapsed() >= Duration::from_millis(200) {
                ready.clear();
                last_ready = Instant::now();
            }
            let active: HashMap<_, _> = c
                .inputs
                .iter()
                .map(|(key, (id, jobs))| {
                    if ready.insert(*id) {
                        let _ = events.try_send(Event::Ready(c.session.clone(), *id,c.local_neural&&jobs.iter().any(|j|j["kind"]=="stone")));
                    }
                    let jobs: Vec<_> = jobs
                        .iter()
                        .filter(|j| {
                            !buffered_or_warm(j,c.local_neural) && j["request"].as_u64().is_some_and(|r| r > 0)
                                && j["expires"].as_u64().unwrap_or(0) > t
                                && !handled.contains(&format!(
                                    "{}:{}:{}",
                                    j["playerId"], j["kind"], j["request"]
                                ))
                        })
                        .cloned()
                        .collect();
                    (key.clone(), (*id, jobs))
                })
                .filter(|(_, (_, jobs))| !jobs.is_empty())
                .collect();
            decoders.retain(|key, d| {
                let keep = active.get(key).is_some_and(|(_, jobs)| {
                    if d.signature != job_signature(jobs) { return false; }
                    // Refresh live deadlines without throwing away buffered
                    // speech, including a continuously renewed NG-word job.
                    d.jobs.clone_from(jobs);
                    true
                });
                if !keep {
                    unsafe { (a.free)(d.ptr) }
                }
                keep
            });
            for (key, (_, jobs)) in &active {
                if !decoders.contains_key(key) {
                    let ptr = unsafe { (a.new)(model, 48000.) };
                    if !ptr.is_null() {
                        unsafe { (a.set_words)(ptr, 1) };
                        decoders.insert(
                            key.clone(),
                            Decoder {
                                ptr,
                                signature: job_signature(jobs),
                                jobs: jobs.clone(),
                                partial_at: None,
                            },
                        );
                    }
                }
            }
        }
        match audio.recv_timeout(Duration::from_millis(20)) {
            Ok(input) => {
                let current = config.lock().unwrap();
                if current.session != input.session || !current.inputs.get(&input.key).is_some_and(|(_,jobs)|job_signature(jobs)==input.signature) { continue; }
                drop(current);
                if input.at + input.pcm.len() as u64 / 48 + 250 < now() { continue; }
                if let Some((_,audio,_))=live.get_mut(&input.key) {
                    let samples:Vec<i16>=input.pcm.chunks_exact(3).map(|f|(f.iter().sum::<f32>()/3.).clamp(-32768.,32767.) as i16).collect();
                    audio.append(&samples,input.at);
                }
                if c.inputs.get(&input.key).is_some_and(|(_,jobs)|jobs.iter().any(|j|j["kind"]=="stone"&&buffered_or_warm(j,c.local_neural))) {
                    let samples: Vec<i16> = input.pcm.chunks_exact(3).map(|frame|(frame.iter().sum::<f32>()/3.).clamp(-32768.,32767.) as i16).collect();
                    let parts = warm.entry(input.key.clone()).or_default();
                    parts.push_back((input.at,samples.clone()));
                    while parts.front().is_some_and(|(at,_)|*at+1000<input.at) { parts.pop_front(); }
                    if let Some((job,pcm,activity,_)) = recordings.get_mut(&input.key) { append_recording(job,pcm,activity,&samples,input.at); }
                }
                let Some(a) = &api else { continue };
                let Some(d) = decoders.get_mut(&input.key) else {
                    continue;
                };
                let current = config.lock().unwrap();
                if current.session != c.session || !current.inputs.contains_key(&input.key) {
                    continue;
                }
                drop(current);
                let final_result =
                    unsafe { (a.accept)(d.ptr, input.pcm.as_ptr(), input.pcm.len() as i32) } > 0;
                let result = unsafe {
                    if final_result {
                        (a.result)(d.ptr)
                    } else {
                        (a.partial)(d.ptr)
                    }
                };
                if result.is_null() {
                    continue;
                }
                let bytes = unsafe { CStr::from_ptr(result) }.to_bytes();
                if bytes.len() > 32768 {
                    continue;
                }
                let value: Value = serde_json::from_slice(bytes).unwrap_or(Value::Null);
                let text = value[if final_result { "text" } else { "partial" }]
                    .as_str()
                    .unwrap_or("");
                for j in &d.jobs {
                    if j["expires"].as_u64().unwrap_or(0) <= now() {
                        continue;
                    }
                    let key = format!("{}:{}:{}", j["playerId"], j["kind"], j["request"]);
                    pending_words.retain(|key, status| match status.load(Ordering::Acquire) {
                        2 => { handled.insert(key.clone()); false },
                        0 => false,
                        _ => true,
                    });
                    if handled.contains(&key) || pending_words.contains_key(&key) {
                        continue;
                    }
                    let word = if j["kind"] == "stone" {
                        let maximum=j["maxCharacters"].as_u64().unwrap_or(0) as usize;
                        crate::native::stone_dictionary::matching::confident_transcript(&value["result"],final_result)
                            .and_then(|text|c.dictionary.stone_text(&text,maximum))
                    } else {
                        None
                    };
                    if if j["kind"] == "stone" {
                        word.is_none()
                    } else {
                        !matches_dictionary(text, j, final_result, &c.dictionary)
                    } {
                        if j["kind"] == "hero" {
                            d.partial_at = None;
                        }
                        continue;
                    }
                    if !final_result && !is_transformation(j) {
                        let at = d.partial_at.get_or_insert(Instant::now());
                        if at.elapsed() < Duration::from_millis(180) {
                            continue;
                        }
                    }
                    let status = Arc::new(AtomicU8::new(1));
                    if events.try_send(Event::Word(
                        c.session.clone(),
                        j["playerId"].as_u64().unwrap_or(256),
                        j["request"].as_u64().unwrap_or(0),
                        j["kind"].as_str().unwrap_or("").into(),
                        word.unwrap_or_default(),
                        status.clone(),
                    )).is_ok() { pending_words.insert(key, status); }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(_) => {}
        }
    }
    if let Some(a) = &api {
        for (_, d) in decoders {
            unsafe { (a.free)(d.ptr) }
        }
        if !model.is_null() {
            unsafe { (a.model_free)(model) }
        }
    }
}
pub fn probe(path: &Path, pcm_path: Option<&Path>) -> Result<Value, String> {
    let api = Api::load(path)?;
    let model_path = model_c_path(path)?;
    let model = unsafe { (api.model_new)(model_path.as_ptr()) };
    if model.is_null() {
        return Err("Model did not load".into());
    }
    let decoder = unsafe { (api.new)(model, 48000.) };
    if decoder.is_null() {
        unsafe { (api.model_free)(model) }
        return Err("Recognizer did not initialize".into());
    }
    let mut texts = Vec::new();
    if let Some(path) = pcm_path {
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        if bytes.len() > 2 * 1024 * 1024 || bytes.len() % 4 != 0 {
            return Err("Speech fixture exceeds its limit".into());
        }
        let samples: Vec<f32> = bytes
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        if samples.iter().any(|v| !v.is_finite() || v.abs() > 1.) {
            return Err("Invalid speech fixture samples".into());
        }
        for block in samples.chunks(960) {
            let pcm: Vec<_> = block.iter().map(|v| v * 32768.).collect();
            let complete = unsafe { (api.accept)(decoder, pcm.as_ptr(), pcm.len() as i32) } > 0;
            if complete {
                let value: Value = serde_json::from_slice(
                    unsafe { CStr::from_ptr((api.result)(decoder)) }.to_bytes(),
                )
                .unwrap_or(Value::Null);
                if let Some(s) = value["text"].as_str() {
                    texts.push(s.to_string());
                }
            }
        }
        let value: Value = serde_json::from_slice(
            unsafe { CStr::from_ptr((api.final_result)(decoder)) }.to_bytes(),
        )
        .unwrap_or(Value::Null);
        if let Some(s) = value["text"].as_str() {
            texts.push(s.to_string());
        }
    }
    for _ in 0..20 {
        let silence = [0.; 960];
        unsafe {
            (api.accept)(decoder, silence.as_ptr(), 960);
        }
    }
    let result = unsafe { (api.partial)(decoder) };
    let value: Value = if result.is_null() {
        Value::Null
    } else {
        serde_json::from_slice(unsafe { CStr::from_ptr(result) }.to_bytes()).unwrap_or(Value::Null)
    };
    unsafe {
        (api.free)(decoder);
        (api.model_free)(model)
    }
    Ok(
        json!({"passed":if pcm_path.is_some(){texts.iter().any(|s|!s.is_empty())}else{value["partial"]==""},"nativeModelLoaded":true,"recognizers":1,"silenceSeconds":0.4,"recognizedText":texts.join(" ")}),
    )
}
#[cfg(test)]
mod tests {
    #[test]
    fn shared_dictionary_is_used_by_all_speech_jobs_without_relaxing_final_or_trigger_rules(){
        let dictionary=crate::native::stone_dictionary::Dictionary::parse(br#"{"schema":1,"entries":[]}"#).unwrap();
        assert!(!super::matches_dictionary("しお",&serde_json::json!({"kind":"ng","words":["しょうゆ"]}),true,&dictionary));
        let dictionary=crate::native::stone_dictionary::Dictionary::parse(serde_json::json!({"schema":1,"entries":[
            {"word":"醤油","readings":["しょうゆ","しょーゆ"]},
            {"word":"変身","readings":["へんちん"]},
            {"word":"蒸着","readings":["ちゃくそう"]},
            {"word":"承認","readings":["しょうにんです"]}
        ]}).to_string().as_bytes()).unwrap();
        let ng=serde_json::json!({"kind":"ng","words":["醤油"]});
        assert!(super::matches_dictionary("いまからショーユです",&ng,true,&dictionary));
        assert!(!super::matches_dictionary("いまからショーユです",&ng,false,&dictionary));
        assert!(super::matches_dictionary("へんちん",&serde_json::json!({"kind":"hero","words":[]}),true,&dictionary));
        assert!(super::matches_dictionary("ちゃくそう",&serde_json::json!({"kind":"hero","words":["蒸着"]}),true,&dictionary));
        assert!(super::matches_dictionary("ショウニンデス",&serde_json::json!({"kind":"hero","words":["承認"]}),true,&dictionary));
        assert!(!super::matches_dictionary("へんちん",&serde_json::json!({"kind":"hero","words":["蒸着"]}),true,&dictionary));
        assert_eq!(dictionary.replace("しょーゆと醤油",true),"しょうゆとしょうゆ");
    }

    #[test]
    fn forbidden_word_survives_sentence_context() {
        for (words, text) in [
            (json!(["タスク"]), "今から、タ ス クを終わらせます！"),
            (json!(["一日"]), "今日は一日中タスクです"),
            (json!(["うた"]), "そのうたがいい"),
            (json!(["歌声", "うたごえ"]), "そのウタゴエが好きです"),
        ] {
            let job = json!({"kind":"ng","words":words});
            assert!(matches(text, &job, true), "{words} did not match {text}");
            assert!(!matches(text, &job, false));
        }
        assert!(!matches("今日は一回だけです", &json!({"kind":"ng","words":["一日"]}), true));
        let dictionary = crate::native::stone_dictionary::Dictionary::parse(json!({
            "schema":1,"entries":[{"word":"緊急会議","readings":["ぼたん"]}]
        }).to_string().as_bytes()).unwrap();
        let job = json!({"kind":"ng","words":["会議"]});
        assert!(matches_dictionary("今から緊急会議を開きます", &job, true, &dictionary));
        assert!(!matches(&("あ".repeat(4095) + "会議"), &job, true));
        let job = json!({"kind":"ng","words":["緊急会議"]});
        assert!(matches_dictionary("今からぼたんを押します", &job, true, &dictionary));
    }
    #[test]
    fn forbidden_words_use_real_japanese_readings_and_long_vowels() {
        for (word, text) in [("とりにく", "これは鶏肉です"), ("鶏肉", "とりにくです"),
            ("醤油", "しょーゆです"), ("ジイル", "ジールと申します"), ("NGワード", "エヌジーワードです")] {
            let job = json!({"kind":"ng","words":[word]});
            assert!(matches(text, &job, true), "{word} did not match {text}");
            assert!(!matches(text, &job, false));
        }
        for text in ["豚肉です", "鶏です"] { assert!(!matches(text, &json!({"kind":"ng","words":["とりにく"]}), true)); }
        for text in ["エムジーワード", "エヌワード", "songワード"] { assert!(!matches(text, &json!({"kind":"ng","words":["NGワード"]}), true)); }
        assert!(!matches("ジール", &json!({"kind":"hero","words":["ジイル"]}), true));
    }
    #[test]
    fn absent_jobs_never_start_speech_and_removal_stops_existing_worker() {
        let mut speech = Speech::default();
        for _ in 0..1000 {
            speech.configure(&Value::Null, vec![("local".into(), 0)]);
        }
        assert!(speech.worker.is_none());
        assert!(speech.sender().is_none());
        let config = Arc::new(Mutex::new(Config {
            session: "current".into(),
            inputs: HashMap::from([("local".into(), (0, vec![json!({"kind":"hero","request":1})]))]),
            ..Default::default()
        }));
        let (audio, received) = mpsc::sync_channel(1);
        let (_, events) = mpsc::sync_channel(1);
        let stop = Arc::new(AtomicBool::new(false));
        speech.worker = Some(Worker { config: config.clone(), audio, events, stop: stop.clone() });
        let previous_sender = speech.sender().unwrap();
        assert!(previous_sender.accepts("local"));
        assert!(!previous_sender.accepts("not-a-speech-input"));
        speech.configure(&Value::Null, Vec::new());
        assert!(speech.worker.is_none(), "inactive speech retained its worker");
        assert!(speech.sender().is_none(), "inactive speech retained its audio sender");
        assert!(stop.load(Ordering::Relaxed));
        assert!(!previous_sender.accepts("local"));
        previous_sender.push("local", &[0.2; 480]);
        assert!(received.try_recv().is_err(), "a stale sender queued inactive microphone PCM");
        assert!(config.lock().unwrap().inputs.is_empty());
    }
    #[test] fn shared_buffer_respects_ability_window() {
        let job = serde_json::json!({"recordStarted":9500,"recordUntil":10500});
        let mut activity = super::super::live_speech_audio::LiveAudio::default();
        let mut pcm = Vec::new(); super::append_recording(&job,&mut pcm,&mut activity,&vec![1000;16000],9000);
        assert_eq!(pcm.len(),8000); // Half-second first syllable, excluding the preceding half-second.
        super::append_recording(&job,&mut pcm,&mut activity,&vec![1000;16000],11000); assert_eq!(pcm.len(),8000);
        assert!(!activity.ended(10200) && activity.ended(10350), "speech endpoint can submit before the configured 10500 deadline");
        let mut other = Vec::new(); super::append_recording(&job,&mut other,&mut activity,&vec![1000;16000],8000); assert!(other.is_empty());
    }

    use super::*;
    #[test]
    fn ending_a_hero_preview_keeps_only_the_original_ng_audio() {
        let hero = json!({"playerId":1,"kind":"hero","request":1,"words":["変身"]});
        let ng = json!({"playerId":1,"kind":"ng","request":2,"words":["タスク"]});
        let mut signature = LiveSignature::new(&[hero.clone(), ng.clone()]);
        let mut changed = ng.clone();
        changed["request"] = json!(3);
        assert!(!signature.retain(&[changed]));
        assert!(signature.retain(std::slice::from_ref(&ng)));
        assert!(!signature.retain(&[hero, ng]));
    }
    #[test]
    fn first_matching_partial_is_immediate_only_for_armed_heroes() {
        let job = json!({"kind":"hero", "request":1, "words":["変身"]});
        assert!(is_transformation(&job));
        for text in ["変身", "変身するぞ", "ここで、ヘン シンして", "いまから変身"] {
            assert!(matches(text, &job, false));
        }
        for text in ["いま変", "返信", "大丈夫です"] { assert!(!matches(text, &job, false)); }
        assert!(matches("ここでジョウ チャクして", &json!({"kind":"hero","words":["蒸着","じょうちゃく"]}), false));
        for request in [0, 1_000_000_001, 1_500_000_001] {
            assert!(!is_transformation(&json!({"kind":"hero", "request":request})));
        }
        assert!(!is_transformation(&json!({"kind":"ng", "request":1})));
    }
    #[test]
    fn shared_live_jobs_use_one_utterance_without_loading_vosk() {
        let mut speech=Speech::new(PathBuf::from("missing-vosk-must-not-be-opened"));
        let t=now();
        let mut state=json!({"session":"shared-live","localNeuralConfigured":true,"players":[
            {"playerId":1,"kind":"hero","request":1,"expires":t+5000,"words":["変身"]},
            {"playerId":1,"kind":"ng","request":2,"expires":t+1400,"words":["タスク"]}
        ]});
        speech.configure(&state,vec![("local".into(),1)]);
        let sender=speech.sender().unwrap();
        for _ in 0..6 {sender.push("local",&vec![0.1;4800]);std::thread::sleep(Duration::from_millis(100));}
        state["players"][1]["expires"]=json!(now()+1400);
        speech.configure(&state,vec![("local".into(),1)]);
        let deadline=Instant::now()+Duration::from_secs(2);
        let mut preview = false;
        let mut received=false;
        while Instant::now()<deadline && !received {
            for e in speech.events() {
                match e {
                    Event::Error(message)=>panic!("Vosk was loaded for shared jobs: {message}"),
                    Event::LiveAudio(session,1,jobs,_,wav,busy)=>{
                        assert_eq!(session,"shared-live");assert!(crate::native::speech_audio::valid_wav(&wav));
                        if jobs[0]["partial"] == true {
                            assert_eq!(jobs, vec![json!({"kind":"hero", "request":1, "partial":true})]);
                            preview = true;
                        } else {
                            assert!(preview, "hero must be checked before the pause");
                            assert_eq!(jobs.len(),2);
                            received = true;
                        }
                        assert!(busy.load(Ordering::Acquire));busy.store(false,Ordering::Release);
                    }
                    _=>{}
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(received,"shared utterance was not emitted after the speech pause");
        speech.configure(&Value::Null,Vec::new());
        assert!(!sender.accepts("local"));
    }
    #[test]
    fn shared_stone_submits_before_the_limit_retries_empty_results_and_stops_after_success() {
        let started = now();
        let until = started + 5000;
        let mut speech = Speech::new(PathBuf::from("unused-shared-stone-test"));
        let state = json!({"localNeuralConfigured":true,"session":"early-stone","players":[{
            "playerId":1,"kind":"stone","request":1,"recognizer":"local-neural",
            "recordStarted":started,"recordUntil":until,"expires":until+20000,"maxCharacters":8,"words":[]}]});
        speech.configure(&state,vec![("local".into(),1)]);
        let sender = speech.sender().unwrap();
        let mut received = 0;
        for attempt in 0..3 {
            for frame in 0..40 {
                sender.push("local", &vec![if frame<16 {0.1}else{0.};960]);
                std::thread::sleep(Duration::from_millis(20));
                for event in speech.events() {
                    match event {
                        Event::Audio(session,player,request,wav,status) => {
                            assert_eq!((session.as_str(),player,request),("early-stone",1,1));
                            assert!(now()<until,"waited for the maximum duration");
                            assert!(crate::native::speech_audio::valid_wav(&wav));
                            assert_eq!(status.load(Ordering::Acquire),1);
                            received+=1;
                            status.store(if attempt==0 {0}else{2},Ordering::Release);
                        }
                        Event::Error(message) => panic!("shared stone attempted Vosk: {message}"),
                        _ => {}
                    }
                }
            }
            assert_eq!(received,if attempt==0 {1}else{2},"empty result must allow a later utterance; success must suppress duplicates");
        }
        speech.configure(&Value::Null,Vec::new());
        assert!(!sender.accepts("local"));
    }
    #[test]
    fn decoder_identity_tracks_requests_and_rules_but_not_heartbeat_deadlines() {
        let stone = json!({"playerId":0,"kind":"stone","request":1,"expires":1000,"words":[],"maxCharacters":8});
        let ng = json!({"playerId":0,"kind":"ng","request":2,"expires":1100,"words":["猫"]});
        let original = job_signature(&[stone.clone(), ng.clone()]);
        let mut renewed = ng.clone(); renewed["expires"] = json!(4000);
        let mut jittered = stone.clone(); jittered["expires"] = json!(1001);
        assert_eq!(original, job_signature(&[renewed, jittered]));
        for (field, value) in [("request", json!(3)), ("kind", json!("hero")), ("playerId", json!(1)),
            ("words", json!(["犬"])), ("maxCharacters", json!(4))] {
            let mut changed = stone.clone(); changed[field] = value;
            assert_ne!(original, job_signature(&[changed, ng.clone()]), "{field}");
        }
        assert_ne!(original, job_signature(&[ng]));
    }
    #[test]
    #[ignore = "Uses the existing native model and synthetic Japanese PCM fixture; no microphone"]
    fn stone_worker_keeps_a_recording_across_deadline_rounding_updates() {
        let resources = std::env::var("TANUKI_SPEECH_TEST_RESOURCES").expect("existing rust-speech directory");
        let fixture = std::env::var("TANUKI_SPEECH_TEST_PCM").expect("existing 48kHz synthetic speech fixture");
        let bytes = std::fs::read(fixture).unwrap();
        let mut samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
        assert!(!samples.is_empty() && samples.iter().all(|v| v.is_finite() && v.abs() <= 1.));
        samples.extend(vec![0.; 48000 * 3]);
        for jitter in [false, true] {
            let mut speech = Speech::new(PathBuf::from(&resources));
            let mut state = json!({"session":"stone-worker-test","players":[{"playerId":0,"kind":"stone","request":0,"expires":0,"words":[],"maxCharacters":8}]});
            speech.configure(&state, vec![("local".into(), 0)]);
            let started = Instant::now();
            loop {
                if speech.events().iter().any(|event| matches!(event, Event::Ready(_, 0, _))) { break; }
                assert!(started.elapsed() < Duration::from_secs(10), "model did not become ready");
                std::thread::sleep(Duration::from_millis(20));
            }
            let deadline = now() + 9000;
            state["players"][0]["request"] = json!(1);
            state["players"][0]["expires"] = json!(deadline);
            speech.configure(&state, vec![("local".into(), 0)]);
            let sender = speech.sender().unwrap();
            let mut word = None;
            for (index, block) in samples.chunks(960).enumerate() {
                // The addon publishes every 200 ms. UTC and game clocks can
                // round the same deadline to adjacent milliseconds.
                if index % 10 == 0 {
                    state["players"][0]["expires"] = json!(deadline + u64::from(jitter && index % 20 == 0));
                    speech.configure(&state, vec![("local".into(), 0)]);
                }
                sender.push("local", block);
                std::thread::sleep(Duration::from_millis(20));
                for event in speech.events() {
                    if let Event::Word(_, 0, 1, kind, heard, _) = event {
                        if kind == "stone" { word = Some(heard); }
                    }
                }
                if word.is_some() { break; }
            }
            eprintln!("stone worker jitter={jitter}: {word:?}");
            assert!(word.is_some(), "recognition was lost (deadline jitter={jitter})");
        }
    }
    #[cfg(windows)]
    #[test]
    fn vosk_model_paths_accept_tauri_drive_and_unc_resources() {
        for (input, expected) in [
            (r"C:\Apps\TanukiBCL Tauri Beta\rust-speech", r"C:\Apps\TanukiBCL Tauri Beta\rust-speech\model"),
            (r"\\?\C:\Apps\TanukiBCL Tauri Beta\rust-speech", r"C:\Apps\TanukiBCL Tauri Beta\rust-speech\model"),
            (r"\\?\UNC\server\share\タヌキ\rust-speech", r"\\server\share\タヌキ\rust-speech\model"),
            (r"\\server\share\rust-speech", r"\\server\share\rust-speech\model"),
        ] {
            assert_eq!(model_c_path(Path::new(input)).unwrap().to_str().unwrap(), expected);
        }
        assert!(model_c_path(Path::new(r"\\?\Volume{invalid}\rust-speech")).is_err());
    }
    #[test]
    fn japanese_unicode_normalization_and_final_word_rules() {
        let hero = json!({"kind":"hero","words":["変身"]});
        assert!(matches(" ヘンシン！", &hero, false));
        assert!(matches("返信", &hero, true));
        assert!(matches("返身", &hero, true));
        assert!(!matches("返身", &hero, false));
        assert!(!matches("Hey Siri", &hero, true));
        assert!(!matches("変身", &json!({"kind":"hero","words":["蒸着","じょうちゃく"]}), true));
        assert!(!matches("返信", &hero, false));
        let ng = json!({"kind":"ng","words":["バナナ"]});
        assert!(matches("ﾊﾞﾅﾅ です", &ng, true));
        assert!(!matches("ばなな", &ng, false));
        assert!(!matches("ばな", &ng, true));
    }
    #[test]
    fn top_shot_corrects_only_whole_final_calls() {
        let shot = json!({"kind":"hero","request":700000001,"words":["GOシュート","ゴーシュート","Go shoot"]});
        assert!(matches("GOシュート！", &shot, false));
        for text in ["ゴ州と", "５シュート！", "五 シュート", "５州と", "豪州と", "合州ト", "ゴ州ュート", "五シュト", "ゴシュート", "ごうしゅうと", "ウ州ト", "ォ州ュート", "5シュ途", "利オシュート", "利王 シュート", "剛州ト", "理オ シュート"] {
            assert!(matches(text, &shot, true), "{text}");
            assert!(!matches(text, &shot, false), "{text}");
        }
        for text in ["ゴー", "シュート", "5", "シュート！", "ゴーシュー", "豪州", "ゴー、しよう", "豪州との試合", "5シュート目", "GO", "shoot"] {
            assert!(!matches(text, &shot, true), "{text}");
        }
        assert!(!matches("5シュート", &json!({"kind":"hero","words":["ゴーシュート"]}), true));
        assert!(!matches("5シュート", &json!({"kind":"ng","words":shot["words"]}), true));
    }
    #[test]
    fn custom_hero_final_correction_stays_scoped_to_the_configured_trigger() {
        let hero = json!({"kind":"hero","words":["蒸着","じょうちゃく"]});
        assert!(matches("乗着", &hero, true));
        assert!(matches("乗着！", &hero, true));
        assert!(!matches("乗着", &hero, false));
        assert!(!matches("乗着しました", &hero, true));
        assert!(!matches("到着", &hero, true));
        assert!(!matches("変身", &hero, true));
        assert!(!matches("Hey Siri", &hero, true));
        assert!(matches("乗着", &json!({"kind":"hero","words":["蒸着"]}), true));
        assert!(matches("乗着", &json!({"kind":"hero","words":["蒸着","ジョウチャク"]}), true));
        assert!(!matches("乗着", &json!({"kind":"hero","words":["闇落ち","やみおち"]}), true));
        assert!(!matches("乗着", &json!({"kind":"hero","words":["変身"]}), true));
        assert!(!matches("乗着", &json!({"kind":"ng","words":["蒸着","じょうちゃく"]}), true));
    }
    #[test]
    fn voice_authentication_uses_the_existing_keyword_bridge() {
        let job = json!({"kind":"hero","request":1000000001,"words":["リンゴ","りんご","林檎"]});
        assert!(matches("林檎", &job, true));
        assert!(matches("りんご", &job, true));
        assert!(!matches("トマト", &job, true));
        let next = json!({"kind":"hero","request":1000000002,"words":["ロケット","ろけっと"]});
        assert!(!matches("リンゴ", &next, true));
        assert!(matches("ロケット", &next, true));
    }
    #[test]
    fn stone_sends_only_confident_final_tokens_with_exact_unicode_bounds() {
        assert!(valid_stone_word("タヌキ", 3));
        assert!(valid_stone_word("𠮷", 1));
        for word in ["", "ｱ", "あ い", "猫。", "①", "é\u{301}", "\u{0301}", "Ⅲ"] {
            assert!(!valid_stone_word(word, 12), "{word}");
        }
        assert!(!valid_stone_word("タヌキ", 2));
        let tokens =
            json!([{"word":"はい","conf":0.99},{"word":"猫","conf":0.5},{"word":"ﾊﾞﾅﾅ","conf":0.8}]);
        assert_eq!(
            recognised_stone_word(&tokens, true, 3),
            Some("はい".into())
        );
        assert!(recognised_stone_word(&tokens, false, 3).is_none());
        assert_eq!(recognised_stone_word(&json!([{"word":"猫 犬"}]), true, 12).as_deref(),Some("猫犬"));
        assert!(recognised_stone_word(&json!([{"word":"猫","conf":"0.9"}]), true, 12).is_none());
        assert!(recognised_stone_word(&json!(vec![json!({"word":"猫"}); 65]), true, 12).is_none());
    }
}
