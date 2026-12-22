#[path = "../../../native/voice-stone-dictionary.rs"]
pub(crate) mod matching;
use std::{fs, io::{Read, Write}, path::PathBuf};
use serde_json::Value;
pub(crate) use matching::{Dictionary, Selection};

fn directory() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).map(|p|p.join("TanukiBCL"))
        .ok_or_else(|| "この環境では登録辞書を保存できません。".into())
}
pub(crate) fn load() -> Result<Dictionary, String> {
    let path=directory()?.join("VoiceStoneDictionary.json");
    let file=match fs::File::open(path){
        Ok(file)=>file,
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(Dictionary::default()),
        Err(_)=>return Err("登録辞書を読み込めません。内容を確認してください。".into()),
    };
    let mut bytes=Vec::new();
    file.take(matching::MAXIMUM_BYTES as u64+1).read_to_end(&mut bytes)
        .map_err(|_|"登録辞書を読み込めません。")?;
    Dictionary::parse(&bytes).map_err(|_|"登録辞書の形式が正しくありません。".into())
}
pub(crate) fn save(value:&Value)->Result<Value,String>{
    let bytes=serde_json::to_vec(value).map_err(|_|"登録辞書の形式が正しくありません。")?;
    let valid=Dictionary::parse(&bytes).map_err(|_|"単語は1〜12文字、読み方は32文字以内で3件まで、登録は100語までです。空白・記号・重複語は使用できません。")?;
    let value=valid.value();
    let bytes=serde_json::to_vec(&value).map_err(|_|"登録辞書を保存できません。")?;
    if bytes.len()>matching::MAXIMUM_BYTES{return Err("登録辞書の容量を超えています。".into());}
    let directory=directory()?;
    fs::create_dir_all(&directory).map_err(|_|"登録辞書を保存できません。")?;
    let mut nonce=[0u8;8];getrandom::fill(&mut nonce).map_err(|_|"登録辞書を保存できません。")?;
    let temporary=directory.join(format!("VoiceStoneDictionary-{:016x}.tmp",u64::from_le_bytes(nonce)));
    let result=(||->Result<(),String>{
        let mut file=fs::OpenOptions::new().create_new(true).write(true).open(&temporary).map_err(|_|"登録辞書を保存できません。")?;
        file.write_all(&bytes).and_then(|_|file.sync_all()).map_err(|_|"登録辞書を保存できません。")?;
        drop(file);
        fs::rename(&temporary,directory.join("VoiceStoneDictionary.json")).map_err(|_|"登録辞書を保存できません。")?;
        Ok(())
    })();
    let _=fs::remove_file(temporary);
    result?;Ok(value)
}

pub(crate) fn access(state:&Value)->(bool,bool){
    let shared=matches!(state["gameState"].as_i64(),Some(0..=2));
    (shared,!shared||state["isHost"]==true)
}
pub(crate) fn view(state:&Value,room:&Value)->Result<Value,String>{
    let(shared,editable)=access(state);
    let mut value=if shared && matching::valid_room(room) && room["ready"]==true {room.clone()}
        else if shared && !editable {serde_json::json!({"schema":1,"entries":[],"ready":false,"error":"ホストの辞書の同期を待っています。アドオンが対応版か確認してください。"})}
        else {let mut v=load()?.value();v["ready"]=serde_json::json!(!shared);v["error"]=serde_json::json!(if shared{"保存した辞書は対応アドオンから部屋へ同期されます。"}else{""});v};
    value["shared"]=serde_json::json!(shared);value["editable"]=serde_json::json!(editable);Ok(value)
}
pub(crate) fn save_for(state:&Value,value:&Value)->Result<Value,String>{
    let(shared,editable)=access(state);
    if !editable{return Err("部屋の辞書を編集できるのはホストだけです。".into());}
    let mut result=save(value)?;result["shared"]=serde_json::json!(shared);result["editable"]=serde_json::json!(true);result["ready"]=serde_json::json!(true);Ok(result)
}

#[cfg(test)] mod tests {
 use super::*;use serde_json::json;
 #[test] fn participant_uses_host_snapshot_and_cannot_save() {
  let participant=json!({"gameState":0,"isHost":false});
  let room=json!({"schema":1,"entries":[{"word":"もちの神","readings":[]}],"ready":true,"revision":1});
  let v=view(&participant,&room).unwrap();assert_eq!(v["entries"],room["entries"]);assert_eq!(v["editable"],false);
  let waiting=view(&participant,&Value::Null).unwrap();assert_eq!(waiting["entries"],json!([]));assert_eq!(waiting["ready"],false);
  assert!(save_for(&participant,&room).is_err());
  assert_eq!(access(&json!({"gameState":0,"isHost":true})),(true,true));
  let transferred=view(&json!({"gameState":0,"isHost":true}),&room).unwrap();assert_eq!(transferred["entries"],room["entries"]);
 }
 #[test] fn recognition_waits_for_valid_room_snapshot() {
  let mut room=json!({"schema":1,"entries":[{"word":"もちの神","readings":[]}],"ready":true,"revision":1});
  assert_eq!(Dictionary::from_room(&room).select("もちの神",4),Selection::Accepted("もちの神".into()));
  room["ready"]=json!(false);assert_eq!(Dictionary::from_room(&room).select("もちの神",4),Selection::NotFound);
  room["ready"]=json!(true);room["revision"]=json!(-1);assert!(!matching::valid_room(&room));
  assert_eq!(Dictionary::from_room(&Value::Null).select("もちの神",4),Selection::NotFound);
 }
}
