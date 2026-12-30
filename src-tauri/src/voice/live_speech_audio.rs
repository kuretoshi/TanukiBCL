use std::collections::VecDeque;

// Scheduling only; the native worker performs Silero VAD on every utterance.
#[derive(Default)]
pub struct LiveAudio {
    chunks: VecDeque<(u64, Vec<i16>)>,
    started: u64,
    voiced: u64,
    submitted: u64,
    pending_samples: usize,
    last: u64,
    dirty: bool,
}
pub struct LiveClip {
    pub wav: Vec<u8>,
    pub hero_only: bool,
    pub ended: bool,
}
impl LiveAudio {
    pub fn append(&mut self, samples: &[i16], at: u64) {
        if samples.is_empty() || samples.len() > 16000 { return; }
        if self.last > 0 && at.saturating_sub(self.last) > 500 { *self = Self::default(); }
        self.last = at;
        let end = at + samples.len() as u64 / 16;
        let energy = samples.iter().map(|s| (*s as f64 / 32768.).powi(2)).sum::<f64>() / samples.len() as f64;
        self.chunks.push_back((at, samples.to_vec()));
        while self.chunks.front().is_some_and(|(t, s)| t + s.len() as u64 / 16 <= end.saturating_sub(8000)) { self.chunks.pop_front(); }
        if energy >= 0.000001 {
            if self.started == 0 { self.started = at; }
            self.voiced = end; self.dirty = true;
        }
        if self.started == 0 {
            while self.chunks.front().is_some_and(|(t, _)| *t <= end.saturating_sub(300)) { self.chunks.pop_front(); }
            self.pending_samples = self.chunks.iter().map(|(_, s)| s.len()).sum();
        } else {
            self.pending_samples += samples.len();
        }
    }
    pub fn caption_ended(&self, now: u64) -> bool {
        let duration = now.saturating_sub(self.started);
        let quiet = now.saturating_sub(self.voiced);
        self.started > 0 && duration >= 150 && (quiet >= 360 || duration >= 7500 || (duration >= 3500 && quiet >= 120))
    }
    pub fn take_caption(&mut self, now: u64) -> Option<Vec<u8>> {
        let ended = self.caption_ended(now);
        if self.started == 0 || (!ended && (!self.dirty || now.saturating_sub(self.started.max(self.submitted)) < 1150)) {
            return None;
        }
        if !self.dirty {
            *self = Self::default();
            return None;
        }
        let pcm: Vec<i16> = self.chunks.iter().flat_map(|(_, s)| s.iter().copied()).collect();
        self.submitted = now;
        self.dirty = false;
        if ended { *self = Self::default(); }
        crate::native::speech_audio::wav(&pcm)
    }
    pub fn ended(&self, now: u64) -> bool {
        self.started > 0 && self.dirty && now.saturating_sub(self.started) >= 150 && now.saturating_sub(self.voiced) >= 350
    }
    pub fn take(&mut self, now: u64) -> Option<Vec<u8>> {
        self.take_live(now, false).map(|clip| clip.wav)
    }
    pub fn take_live(&mut self, now: u64, transform: bool) -> Option<LiveClip> {
        if self.started == 0 || !self.dirty || now.saturating_sub(self.started) < 150 { return None; }
        let ended = self.ended(now);
        // Extra hero previews do not advance the regular NG / task submission clock.
        let hero_only = !ended && now.saturating_sub(self.started.max(self.submitted)) < 1200;
        const STEP: usize = 400 * 16; // 400 ms at 16 kHz, independent of poll jitter.
        if hero_only && (!transform || self.pending_samples < STEP) { return None; }
        self.pending_samples = if hero_only { self.pending_samples % STEP } else { 0 };
        let count = self.chunks.iter().map(|(_, s)| s.len()).sum::<usize>().saturating_sub(self.pending_samples);
        let pcm: Vec<i16> = self.chunks.iter().flat_map(|(_, s)| s.iter().copied()).take(count).collect();
        if !hero_only { self.submitted = now; }
        self.dirty = transform; // Preserve the final pass when speech stops at a preview.
        if ended { *self = Self::default(); }
        Some(LiveClip { wav: crate::native::speech_audio::wav(&pcm)?, hero_only, ended })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn captions_end_at_a_pause_and_keep_role_timing_separate() {
        let mut a = LiveAudio::default();
        for i in 0..36 { a.append(&[1000; 1600], 1000+i*100); }
        assert!(!a.caption_ended(4719));
        assert!(a.caption_ended(4720));
        assert!(!a.ended(4720));
        assert_eq!(a.take_caption(4720).unwrap().len(), 44 + 36*3200);
        assert!(a.take_caption(5000).is_none());
    }
    #[test]
    fn hero_preview_boundaries_follow_audio_despite_poll_jitter() {
        let mut audio = LiveAudio::default();
        for i in 0..11 {
            audio.append(&[2000; 1600], 1000+i*100);
            if i == 5 || i == 10 {
                let clip = audio.take_live(1100+i*100, true).unwrap();
                assert_eq!(clip.wav.len(), 44 + (if i == 5 { 400 } else { 800 }) * 32);
            }
        }
        assert_eq!(audio.take_live(2450, true).unwrap().wav.len(), 44 + 1100 * 32);
    }
    #[test]
    fn hero_previews_preserve_ng_timing_and_the_final_pass() {
        let mut audio = LiveAudio::default();
        for i in 0..12 {
            audio.append(&[2000; 1600], 1000+i*100);
            if i == 3 || i == 7 {
                let now = 1100+i*100;
                assert!(audio.take_live(now, false).is_none());
                let preview = audio.take_live(now, true).unwrap();
                assert!(preview.hero_only && !preview.ended);
                assert_eq!(preview.wav.len(), 44 + (i as usize + 1) * 3200);
                assert!(audio.take_live(now+1, true).is_none());
            }
        }
        let regular = audio.take_live(2200, true).unwrap();
        assert!(!regular.hero_only && !regular.ended);
        assert!(audio.take_live(2550, true).unwrap().ended);
        assert!(audio.take_live(2600, true).is_none());
    }
    #[test]
    fn utterances_overlap_flush_once_and_remain_bounded() {
        let mut a = LiveAudio::default();
        for i in 0..12 { a.append(&vec![2000;1600], 1000+i*100); }
        assert!(a.take(2200).is_some()); assert!(a.take(2201).is_none());
        a.append(&vec![2000;1600],2200);
        assert!(a.take(2650).unwrap().len() > 40000);
        assert!(a.take(2800).is_none());
        for i in 0..300 { a.append(&vec![2000;1600],3000+i*100); }
        assert!(a.take(33000).unwrap().len() <= 44+16000*8*2);
    }
    #[test]
    fn silence_and_audio_gaps_cannot_replay_old_words() {
        let mut a=LiveAudio::default();
        for i in 0..30 {a.append(&vec![0;1600],1000+i*100);}
        assert!(a.take(5000).is_none());
        a.append(&vec![2000;3200],5000);a.append(&vec![0;3200],6000);
        assert!(a.take(6500).is_none());
    }
}
