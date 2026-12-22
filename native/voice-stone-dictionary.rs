use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

pub const MAXIMUM_BYTES: usize = 8192;
pub const MAXIMUM_ENTRIES: usize = 100;

#[derive(Clone, Debug)]
pub struct Entry {
    pub word: String,
    pub readings: Vec<String>,
}
#[derive(Default, Clone, Debug)]
pub struct Dictionary {
    entries: Vec<Entry>,
}
#[derive(Debug, PartialEq)]
pub enum Selection {
    NotFound,
    Accepted(String),
    OverLimit,
    Uncertain,
}

fn spelling(value: &str) -> String {
    value.nfkc().flat_map(char::to_lowercase).filter(|c| !c.is_whitespace()).collect()
}
fn valid(value: &str, maximum: usize) -> bool {
    !value.is_empty() && value.chars().count() <= maximum
        && value.chars().all(|c| c.is_alphanumeric() || matches!(c, 'ー' | '々'))
}

pub fn text_prefix(text: &str, maximum: usize) -> Option<String> {
    if !(1..=12).contains(&maximum) || text.encode_utf16().count() > 4096 { return None; }
    let mut letters = String::new();
    for c in text.nfkc() {
        if c.is_control() || matches!(c, '<' | '>') { return None; }
        if c.is_whitespace() || "、。,.!！?？・:：;；…「」『』（）()【】[]\"'".contains(c) { continue; }
        if !c.is_alphanumeric() && !matches!(c, 'ー' | '々') { return None; }
        letters.push(c);
    }
    let prefix: String = letters.chars().take(maximum).collect();
    valid(&prefix, maximum).then_some(prefix)
}

pub fn confident_transcript(tokens: &Value, final_result: bool) -> Option<String> {
    let tokens = tokens.as_array().filter(|t| final_result && t.len() <= 64)?;
    let mut text = String::new();
    for token in tokens {
        let word = token["word"].as_str().filter(|w| w.encode_utf16().count() <= 64)?;
        if token.get("conf").is_some_and(|c| !c.as_f64().is_some_and(|n| n.is_finite() && n >= 0.55)) { break; }
        text.push_str(word);
    }
    (!text.is_empty()).then_some(text)
}

impl Dictionary {
    pub fn stone_text(&self, text: &str, maximum: usize) -> Option<String> {
        if text.encode_utf16().count() > 4096 || text.chars().any(|c| c.is_control() || matches!(c, '<' | '>')) { return None; }
        let source: Vec<char> = text.nfkc().filter(|c| !c.is_whitespace()).collect();
        let mut choices: Vec<_> = self.entries.iter().flat_map(|entry| std::iter::once(&entry.word).chain(entry.readings.iter()).map(|alias|
            (speech_key(alias), alias.nfkc().filter(|c| !c.is_whitespace()).count(), entry.word.as_str()))).collect();
        choices.sort_by_key(|p| std::cmp::Reverse(p.1));
        let mut output = String::new();
        let mut offset = 0;
        while offset < source.len() {
            let found = choices.iter().find(|(key,length,_)| !key.is_empty() && speech_key(&source[offset..(offset+length).min(source.len())].iter().collect::<String>()) == *key);
            if let Some((_,length,word)) = found { output.push_str(word); offset += length; }
            else { output.push(source[offset]); offset += 1; }
            if output.encode_utf16().count() > 4096 { return None; }
        }
        text_prefix(&output,maximum)
    }
    pub fn value(&self) -> Value {
        serde_json::json!({"schema":1,"entries":self.entries.iter().map(|e|
            serde_json::json!({"word":e.word,"readings":e.readings})).collect::<Vec<_>>()})
    }
    pub fn parse(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() > MAXIMUM_BYTES { return Err("dictionary_size"); }
        let value: Value = serde_json::from_slice(bytes).map_err(|_| "dictionary_json")?;
        if value["schema"] != 1 { return Err("dictionary_schema"); }
        let entries = value["entries"].as_array().filter(|e| e.len() <= MAXIMUM_ENTRIES)
            .ok_or("dictionary_entries")?;
        let mut result = Self::default();
        let mut words = std::collections::HashSet::new();
        for entry in entries {
            let word: String = entry["word"].as_str().filter(|w| w.encode_utf16().count() <= 64)
                .ok_or("dictionary_word")?.trim().nfkc().collect();
            if !valid(&word, 12) || !words.insert(spelling(&word)) { return Err("dictionary_word"); }
            let empty = Vec::new();
            let readings = if entry.get("readings").is_none() { &empty } else {
                entry["readings"].as_array().filter(|r| r.len() <= 3).ok_or("dictionary_readings")?
            };
            let mut aliases = Vec::new();
            for reading in readings {
                let text: String = reading.as_str().filter(|r| r.encode_utf16().count() <= 128)
                    .ok_or("dictionary_reading")?.trim().nfkc().collect();
                if !valid(&text, 32) { return Err("dictionary_reading"); }
                if !aliases.contains(&text) { aliases.push(text); }
            }
            result.entries.push(Entry { word, readings: aliases });
        }
        Ok(result)
    }

    pub fn select(&self, text: &str, maximum: usize) -> Selection {
        if text.encode_utf16().count() > 4096 { return Selection::NotFound; }
        let text = speech_key(text);
        let mut best: Option<(usize, usize, &str)> = None;
        for entry in &self.entries {
            for alias in std::iter::once(&entry.word).chain(entry.readings.iter()) {
                let needle = speech_key(alias);
                let Some(position) = text.find(&needle) else { continue; };
                let length = needle.chars().count();
                if best.is_none_or(|(at, len, _)| position < at || position == at && length > len) {
                    best = Some((position, length, &entry.word));
                }
            }
        }
        match best {
            Some((_, _, word)) if (1..=12).contains(&maximum) && valid(word, maximum) => Selection::Accepted(word.into()),
            Some(_) => Selection::OverLimit,
            None => Selection::NotFound,
        }
    }

    pub fn select_tokens(&self, tokens: &Value, final_result: bool, maximum: usize) -> Selection {
        let Some(tokens) = tokens.as_array().filter(|t| final_result && t.len() <= 64) else { return Selection::NotFound; };
        let mut text = String::new();
        let mut run = String::new();
        let mut runs = Vec::new();
        for token in tokens {
            let word = token["word"].as_str().filter(|w| w.encode_utf16().count() <= 64).unwrap_or("");
            text.push_str(word);
            let confident = !word.is_empty() && token.get("conf").is_none_or(|c|
                c.as_f64().is_some_and(|v| v.is_finite() && v >= 0.55));
            if confident { run.push_str(word); }
            else { runs.push(std::mem::take(&mut run)); }
        }
        runs.push(run);
        let selected = self.select(&text, maximum);
        if let Selection::Accepted(ref word) = selected {
            if !runs.iter().any(|text| self.select(text, maximum) == Selection::Accepted(word.clone())) {
                return Selection::Uncertain;
            }
        }
        selected
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn transcript_prefix_keeps_sentence_order_and_dictionary_replacements_in_place() {
        let dictionary=Dictionary::parse(serde_json::json!({"schema":1,"entries":[{"word":"醤油","readings":["ショーユ"]}]}).to_string().as_bytes()).unwrap();
        assert_eq!(dictionary.stone_text("ぼくはしょーゆが好き",6).as_deref(),Some("ぼくは醤油が"));
        assert_eq!(dictionary.stone_text("いまからショーユ",4).as_deref(),Some("いまから"));
        assert_eq!(text_prefix("インポスターが来た",8).as_deref(),Some("インポスターが来"));
        assert_eq!(text_prefix("えっと、猫です。",8).as_deref(),Some("えっと猫です"));
        assert_eq!(text_prefix("𠮷野家です",1).as_deref(),Some("𠮷"));
        assert!(text_prefix("猫\n犬",8).is_none());assert!(text_prefix("<b>猫",8).is_none());
        assert!(text_prefix("猫🐈",8).is_none());assert!(text_prefix("猫",13).is_none());
    }
    use super::*;
    fn dictionary() -> Dictionary {
        Dictionary::parse(br#"{"schema":1,"entries":[]}"#).unwrap()
    }
    #[test]
    fn registered_compound_overrides_bad_token_boundaries_and_keeps_the_room_limit() {
        let data = serde_json::json!({"schema":1,"entries":[{"word":"もちの神","readings":["もちのかみ"]}]});
        let d = Dictionary::parse(&serde_json::to_vec(&data).unwrap()).unwrap();
        for text in ["もちの神", "えっと、もちの神です", "もちの 神", "もちのかみ"] {
            assert_eq!(d.select(text, 4), Selection::Accepted("もちの神".into()));
        }
        assert_eq!(d.select("もちの神", 3), Selection::OverLimit);
        assert_eq!(d.select("別の言葉", 12), Selection::NotFound);
        assert_eq!(dictionary().select("もちの神", 12), Selection::NotFound);
    }
    #[test]
    fn selection_is_leftmost_then_longest_and_preserves_registered_display() {
        let data = serde_json::json!({"schema":1,"entries":[{"word":"もち"},{"word":"もちの神"},{"word":"ＮＧ","readings":["えぬじー"]}]});
        let d = Dictionary::parse(&serde_json::to_vec(&data).unwrap()).unwrap();
        assert_eq!(d.select("もちの神", 12), Selection::Accepted("もちの神".into()));
        assert_eq!(d.select("NGよりもちの神", 12), Selection::Accepted("NG".into()));
        assert_eq!(d.select("えぬじー", 12), Selection::Accepted("NG".into()));
    }
    #[test]
    fn malformed_or_oversized_dictionaries_are_rejected_as_a_whole() {
        for data in [serde_json::json!({"schema":2,"entries":[]}),
            serde_json::json!({"schema":1,"entries":[{"word":"猫 犬"}]}),
            serde_json::json!({"schema":1,"entries":[{"word":"<猫>"}]}),
            serde_json::json!({"schema":1,"entries":[{"word":"NG"},{"word":"ｎｇ"}]}),
            serde_json::json!({"schema":1,"entries":[{"word":"猫","readings":["a","b","c","d"]}]})] {
            assert!(Dictionary::parse(&serde_json::to_vec(&data).unwrap()).is_err());
        }
        assert!(Dictionary::parse(&vec![b' '; MAXIMUM_BYTES + 1]).is_err());
    }
    #[test]
    fn dictionary_does_not_override_partial_or_uncertain_vosk_results() {
        let data = serde_json::json!({"schema":1,"entries":[{"word":"もちの神"}]});
        let d = Dictionary::parse(&serde_json::to_vec(&data).unwrap()).unwrap();
        let confident = serde_json::json!([{"word":"もちの","conf":0.9},{"word":"神","conf":0.95}]);
        let uncertain = serde_json::json!([{"word":"もちの","conf":0.9},{"word":"神","conf":0.2}]);
        assert_eq!(d.select_tokens(&confident, true, 4), Selection::Accepted("もちの神".into()));
        assert_eq!(d.select_tokens(&confident, false, 4), Selection::NotFound);
        assert_eq!(d.select_tokens(&uncertain, true, 4), Selection::Uncertain);
        assert_eq!(d.select_tokens(&confident, true, 3), Selection::OverLimit);
        assert_eq!(Dictionary::parse(&serde_json::to_vec(&d.value()).unwrap()).unwrap().select("もちの神", 4), Selection::Accepted("もちの神".into()));
    }
}

pub fn valid_room(value: &Value) -> bool {
    value["ready"].is_boolean() && value["revision"].as_u64().is_some_and(|n|n<=9_007_199_254_740_991)
        && value.get("error").is_none_or(|e|e.as_str().is_some_and(|s|s.encode_utf16().count()<=256))
        && Dictionary::parse(&serde_json::to_vec(&serde_json::json!({"schema":value["schema"],"entries":value["entries"]})).unwrap_or_default()).is_ok()
}
impl Dictionary {
    pub fn from_room(value: &Value) -> Self {
        if value["ready"] != true || !valid_room(value) { return Self::default(); }
        Self::parse(&serde_json::to_vec(&serde_json::json!({"schema":value["schema"],"entries":value["entries"]})).unwrap_or_default()).unwrap_or_default()
    }
}

fn speech_key(text: &str) -> String {
    spelling(text).chars().map(|c| if ('ァ'..='ヶ').contains(&c) { char::from_u32(c as u32 - 0x60).unwrap() } else { c }).collect()
}
impl Dictionary {
    /// One left-to-right resolution pass; replacements never feed back into the dictionary.
    pub fn replace(&self,text:&str,reading:bool)->String {
        if text.encode_utf16().count()>4096{return String::new();}
        let input=speech_key(text);
        let mut choices=Vec::new();
        for entry in &self.entries {
            let to=speech_key(if reading {entry.readings.first().unwrap_or(&entry.word)}else{&entry.word});
            for alias in std::iter::once(&entry.word).chain(entry.readings.iter()) {
                let from=speech_key(alias); if !from.is_empty(){choices.push((from,to.clone()));}
            }
        }
        choices.sort_by_key(|(from,_)| std::cmp::Reverse(from.len()));
        let mut first:std::collections::HashMap<char,Vec<(String,String)>>=std::collections::HashMap::new();
        for choice in choices {first.entry(choice.0.chars().next().unwrap()).or_default().push(choice);}
        let(mut offset,mut length)=(0,0);let mut output=String::new();
        while offset<input.len(){
            let c=input[offset..].chars().next().unwrap();
            let found=first.get(&c).and_then(|options|options.iter().find(|(from,_)|input[offset..].starts_with(from)));
            if let Some((from,to))=found{output.push_str(to);offset+=from.len();length+=to.encode_utf16().count();}
            else{output.push(c);offset+=c.len_utf8();length+=c.len_utf16();}
            if length>4096{return String::new();}
        }
        output
    }
}
