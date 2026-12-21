//! Offline IME readings on one bounded STA worker. No speech is logged or saved.
use std::sync::{mpsc, OnceLock};
use std::time::Duration;
struct Request { texts: Vec<String>, reply: mpsc::SyncSender<Option<Vec<String>>> }
pub fn read(texts: Vec<String>) -> Option<Vec<String>> {
    if texts.is_empty() || texts.len() > 4 || texts.iter().any(|t| t.encode_utf16().count() > 4096) { return None; }
    #[cfg(not(windows))]
    { let _ = texts; None }
    #[cfg(windows)]
    {
        static WORKER: OnceLock<mpsc::SyncSender<Request>> = OnceLock::new();
        let worker = WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<Request>(24);
            std::thread::Builder::new().name("Japanese reading".into()).spawn(move || {
                let mut language = windows_ime::Language::open();
                for request in rx {
                    if language.is_none() { language = windows_ime::Language::open(); }
                    let result = language.as_ref().and_then(|l| request.texts.iter().map(|t| l.read(t)).collect());
                    let _ = request.reply.try_send(result);
                }
            }).expect("Japanese reading worker");
            tx
        });
        let (tx, rx) = mpsc::sync_channel(1);
        worker.try_send(Request { texts, reply: tx }).ok()?;
        rx.recv_timeout(Duration::from_secs(2)).ok().flatten()
    }
}
#[cfg(windows)]
mod windows_ime {
    use windows::{core::{w, BSTR}, Win32::{System::Com::{CLSIDFromProgID, CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED}, UI::Input::Ime::IFELanguage}};
    struct Apartment;
    impl Drop for Apartment { fn drop(&mut self) { unsafe { CoUninitialize(); } } }
    pub struct Language { language: IFELanguage, _apartment: Apartment }
    impl Language {
        pub fn open() -> Option<Self> {
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
                let apartment = Apartment;
                let clsid = CLSIDFromProgID(w!("MSIME.Japan")).ok()?;
                let language: IFELanguage = CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER).ok()?;
                language.Open().ok()?;
                Some(Self { language, _apartment: apartment })
            }
        }
        pub fn read(&self, text: &str) -> Option<String> {
            if text.is_empty() { return Some(String::new()); }
            let mut reading = BSTR::new();
            unsafe { self.language.GetPhonetic(&BSTR::from(text), 1, -1, &mut reading).ok()?; }
            if reading.len() > 8192 { return None; }
            String::from_utf16(&reading).ok()
        }
    }
    impl Drop for Language { fn drop(&mut self) { unsafe { let _ = self.language.Close(); } } }
}
#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn real_ime_reads_mixed_sentences_offline() {
        let readings = super::read(vec!["鶏肉と醤油です".into(), "鶏肉".into()]).expect("Windows Japanese IME required");
        assert_eq!(readings.iter().map(|t| super::super::speech::normalise(t)).collect::<Vec<_>>(), ["とりにくとしょうゆです", "とりにく"]);
    }
}
