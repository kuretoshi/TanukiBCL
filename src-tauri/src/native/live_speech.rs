use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const WORKER_TIMEOUT_MS: u64 = 18_000;
const CLIP_MAX_AGE_MS: u64 = 5_000;

// Only a fresh NG request accepted before the first decode can wait for model loading.
pub fn result_in_time(job: &Value, cold_start: bool, at: u64, now: u64) -> bool {
    let limit = if cold_start && job["kind"] == "ng" { WORKER_TIMEOUT_MS } else { CLIP_MAX_AGE_MS };
    now.saturating_sub(at) <= limit
}

pub fn jobs(speech: &Value, session: &str, player: u64, refs: &Value, now: u64) -> Vec<Value> {
    let Some(refs) = refs.as_array().filter(|r| (1..=2).contains(&r.len())) else { return vec![]; };
    if speech["session"] != session { return vec![]; }
    let selected:Vec<_> = speech["players"].as_array().into_iter().flatten().filter(|j|j["playerId"]==player && matches!(j["kind"].as_str(),Some("hero"|"ng")) && j["request"].as_u64().is_some_and(|r|r>0) && j["expires"].as_u64().unwrap_or(0)>now && refs.iter().any(|r|r["kind"]==j["kind"] && r["request"]==j["request"])).cloned().collect();
    if selected.len()==refs.len(){selected}else{vec![]}
}
fn identity(j:&Value)->String {json!([j["playerId"],j["kind"],j["request"],j["words"]]).to_string()}
pub fn current(old:&Value, speech:&Value, now:u64)->bool {
    speech["players"].as_array().is_some_and(|ps|ps.iter().any(|p|identity(p)==identity(old) && p["expires"].as_u64().unwrap_or(0)>now))
}
#[derive(Default)]
pub struct Requests {
    session:String,
    routed:Option<HashSet<u64>>,
    pending:HashMap<u64,u64>,
    last:HashMap<u64,u64>,
    handled:HashSet<String>,
}
impl Requests {
    pub fn route(&mut self, session: &str, players: &Value) {
        self.reset(session);
        self.routed = players.as_array().map(|ids| ids.iter().filter_map(Value::as_u64).collect());
        if let Some(ids) = &self.routed {
            self.pending.retain(|id, _| ids.contains(id));
        }
    }
    pub fn permits(&self, player: u64) -> bool {
        self.routed.as_ref().is_none_or(|ids| ids.contains(&player))
    }
    pub fn reset(&mut self,session:&str){if self.session!=session {*self=Self{session:session.into(),..Self::default()};}}
    pub fn begin(&mut self,session:&str,player:u64,at:u64,now:u64)->bool {
        self.reset(session);
        if !self.permits(player) || player>255 || at>now+100 || now.saturating_sub(at)>CLIP_MAX_AGE_MS || self.pending.len()>=4 || self.pending.contains_key(&player) || self.last.get(&player).is_some_and(|t|*t>=at) || self.handled.len()>=1024 {return false;}
        self.pending.insert(player,at);self.last.insert(player,at);true
    }
    pub fn end(&mut self,session:&str,player:u64,at:u64)->bool {
        if self.session!=session || self.pending.get(&player)!=Some(&at){return false;}
        self.pending.remove(&player);true
    }
    pub fn handled(&self,j:&Value)->bool {self.handled.contains(&identity(j))}
    pub fn accept(&mut self,j:&Value)->bool {self.handled.insert(identity(j))}
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn withdrawn_delegation_cancels_pending_transcripts() {
        let mut requests = Requests::default();
        requests.route("s", &json!([2, 3]));
        assert!(requests.begin("s", 2, 10, 10));
        requests.route("s", &json!([3]));
        assert!(!requests.end("s", 2, 10));
        assert!(!requests.begin("s", 2, 15, 15));
        assert!(requests.begin("s", 3, 15, 15));
    }
    #[test]
    fn only_a_cold_ng_result_can_outlast_five_seconds() {
        let ng = json!({"kind":"ng"});
        assert!(result_in_time(&ng, true, 1000, 7800));
        assert!(!result_in_time(&ng, false, 1000, 7800));
        assert!(!result_in_time(&json!({"kind":"hero"}), true, 1000, 7800));
        assert!(!result_in_time(&ng, true, 1000, 19001));
    }
    #[test]
    fn renewing_ng_deadline_keeps_job_but_reassignment_does_not(){
        let j=json!({"playerId":1,"kind":"ng","request":2,"words":["タスク"],"expires":2400});
        let mut live=json!({"session":"s","players":[j.clone()]});
        let refs=json!([{"kind":"ng","request":2}]);
        assert_eq!(jobs(&live,"s",1,&refs,2000).len(),1);
        live["players"][0]["expires"]=json!(4400);
        assert!(current(&j,&live,3000));
        live["players"][0]["words"]=json!(["会議"]);
        assert!(!current(&j,&live,3000));
        assert!(jobs(&live,"other",1,&refs,3000).is_empty());
        assert!(jobs(&live,"s",2,&refs,3000).is_empty());
    }
    #[test]
    fn duplicates_stale_audio_and_cross_session_results_are_rejected(){
        let mut r=Requests::default();
        assert!(!r.begin("s",1,1000,7000));assert!(r.begin("s",1,7000,7000));
        assert!(!r.begin("s",1,7001,7001));assert!(r.end("s",1,7000));
        assert!(!r.begin("s",1,7000,7001));assert!(r.begin("s",1,7002,7002));
        r.reset("t");assert!(!r.end("s",1,7002));
        let j=json!({"playerId":1,"kind":"hero","request":1,"words":["変身"]});
        assert!(r.accept(&j));assert!(!r.accept(&j));
    }
}
