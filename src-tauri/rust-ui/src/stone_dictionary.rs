use crate::state::{State,escaped as e,text};
use crate::transport as t;
use serde_json::{json,Value};
use std::{cell::RefCell,rc::Rc};
type App=Rc<RefCell<State>>;

pub async fn load(app:&App){
    let result=t::ipc("VOICE_STONE_DICTIONARY_GET",vec![]).await;
    let mut state=app.borrow_mut();
    match result{
        Ok(value)=>{state.result["stoneDictionary"]=value;state.result["stoneDictionaryError"]=Value::Null;},
        Err(error)=>{state.result["stoneDictionary"]=Value::Null;state.result["stoneDictionaryError"]=json!(error);},
    }
}
fn reset(state:&mut State){
    for key in ["stoneDictionaryWord","stoneDictionaryReadings","stoneDictionaryEditing"]{state.form[key]=Value::Null;}
}
pub async fn action(app:&App,name:&str,argument:&str)->Result<(),String>{
    if name=="stone-dictionary-reload"{load(app).await;reset(&mut app.borrow_mut());return Ok(());}
    if name=="stone-dictionary-cancel"{reset(&mut app.borrow_mut());return Ok(());}
    if app.borrow().result["stoneDictionary"]["editable"]!=true{return Err("部屋の辞書を編集できるのはホストだけです。".into());}
    let entries=app.borrow().result["stoneDictionary"]["entries"].as_array().cloned().ok_or("辞書を再読み込みしてください。")?;
    if name=="stone-dictionary-edit"{
        let index=argument.parse::<usize>().map_err(|_|"登録語を確認してください。")?;
        let entry=entries.get(index).ok_or("登録語を再読み込みしてください。")?;
        let mut state=app.borrow_mut();state.form["stoneDictionaryEditing"]=json!(index);
        state.form["stoneDictionaryWord"]=entry["word"].clone();
        state.form["stoneDictionaryReadings"]=json!(entry["readings"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("\n"));
        return Ok(());
    }
    let mut entries=entries;
    if name=="stone-dictionary-remove"{
        let index=argument.parse::<usize>().map_err(|_|"登録語を確認してください。")?;
        if index>=entries.len(){return Err("登録語を再読み込みしてください。".into());}entries.remove(index);
    }else{
        let state=app.borrow();
        let word=text(&state.form["stoneDictionaryWord"]);
        let aliases=text(&state.form["stoneDictionaryReadings"]);
        let entry=json!({"word":word,"readings":aliases.lines().map(str::trim).filter(|s|!s.is_empty()).collect::<Vec<_>>()});
        if let Some(index)=state.form["stoneDictionaryEditing"].as_u64(){
            let current=entries.get_mut(index as usize).ok_or("登録語を再読み込みしてください。")?;*current=entry;
        }else{entries.push(entry);}
    }
    let value=t::ipc("VOICE_STONE_DICTIONARY_SET",vec![json!({"schema":1,"entries":entries})]).await?;
    let mut state=app.borrow_mut();state.result["stoneDictionary"]=value;
    state.result["stoneDictionaryError"]=Value::Null;reset(&mut state);
    state.message="保存しました。ホストから同期された後の音声認識で使用します。".into();Ok(())
}

pub fn render(state:&State)->String{
    let entries=state.result["stoneDictionary"]["entries"].as_array();
    let disabled=if state.busy||entries.is_none()||state.result["stoneDictionary"]["editable"]!=true{"disabled"}else{""};
    let editing=state.form["stoneDictionaryEditing"].is_u64();
    let mut rows=String::new();
    for(index,entry)in entries.into_iter().flatten().enumerate(){
        let aliases=entry["readings"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("、");
        rows.push_str(&format!("<div class=stone-dictionary-entry><div><strong>{}</strong><p class=hint>{}</p></div><div><button type=button data-action=stone-dictionary-edit data-value={index} {disabled}>編集</button><button type=button data-action=stone-dictionary-remove data-value={index} {disabled}>削除</button></div></div>",e(&text(&entry["word"])),e(&aliases)));
    }
    let cancel=if editing{"<button type=button data-action=stone-dictionary-cancel>編集を取り消す</button>"}else{""};
    let error=if state.result["stoneDictionaryError"].is_string(){text(&state.result["stoneDictionaryError"])}else{text(&state.result["stoneDictionary"]["error"])};
    format!("<div class=stone-dictionary-content><p class=hint>登録した単語名と読み方を、変身・NGワード・音声認証・ボイスストーンの判定に共通で使用します。ボイスストーンは文章を補正した後、先頭から部屋の設定文字数分を採用します。</p><div class=outlined-field><input id=stone-dictionary-word data-form=stoneDictionaryWord maxlength=24 placeholder=\" \" value=\"{word}\" {disabled}><label for=stone-dictionary-word>単語名（1〜12文字）</label></div><div class=outlined-field><textarea id=stone-dictionary-readings data-form=stoneDictionaryReadings maxlength=320 rows=3 placeholder=\" \" {disabled}>{readings}</textarea><label for=stone-dictionary-readings>読み方</label></div><p class=hint>複数の読み方は改行で区切ります（3件まで）。空白・記号は使用できません。</p><div class=speech-model-actions><button type=button data-action=stone-dictionary-add {disabled}>{register}</button>{cancel}<button type=button data-action=stone-dictionary-reload>再読み込み</button></div><p class=hint role=alert>{error}</p><p class=hint>{count} / 100語</p><div class=stone-dictionary-list>{rows}</div><p class=hint>ホストが登録した辞書を部屋全員で共有します。参加者は閲覧のみできます。音声認識の全文自体は変わりません。</p></div>",
        word=e(&text(&state.form["stoneDictionaryWord"])),readings=e(&text(&state.form["stoneDictionaryReadings"])),register=if editing{"変更を保存"}else{"登録"},error=e(&error),count=entries.map_or(0,Vec::len))
}

#[cfg(test)]
mod tests{
    #[test]
    fn speech_settings_opens_dedicated_dictionary_view(){
        let mut state=State::for_view("settings","test");state.category="advanced".into();
        let settings=crate::settings::render(&state);
        assert!(settings.contains("data-action=open-speech-dictionary"));
        assert!(!settings.contains("id=stone-dictionary-word"));
        let state=State::for_view("speech-dictionary","test");
        let view=crate::views::body(&state);
        assert!(view.contains("id=stone-dictionary-word")&&view.contains("id=stone-dictionary-readings"));
        assert!(view.contains("単語名")&&view.contains("読み方"));
        assert!(crate::chrome::header(&state).contains("音声認識の登録辞書"));
    }

    use super::*;
    #[test]
    fn registration_form_separates_display_and_readings_and_escapes_saved_words(){
        let mut state=State::for_view("settings","test");
        state.result["stoneDictionary"]=json!({"schema":1,"entries":[{"word":"もちの神","readings":["もちのかみ"]}]});
        state.form["stoneDictionaryWord"]=json!("\"<test>");
        let html=render(&state);
        assert!(html.contains("data-form=stoneDictionaryWord")&&html.contains("data-form=stoneDictionaryReadings"));
        assert!(html.contains("もちの神")&&html.contains("1 / 100語"));
        assert!(!html.contains("value=\"\"<test>"));
        assert!(html.contains("data-action=stone-dictionary-add disabled"),"Participant cannot edit");
        state.result["stoneDictionary"]["editable"]=json!(true);
        assert!(!render(&state).contains("data-action=stone-dictionary-add disabled"),"Host can edit");
    }
}
