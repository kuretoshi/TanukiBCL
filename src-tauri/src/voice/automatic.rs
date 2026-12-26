//! Individual 40 ms pitch tracking and slow eleven-band spectral matching.
//! The native mixer runs at 48 kHz. State belongs to each peer's effect chain.
const CENTERS: [f64; 11] = [
    220., 440., 660., 880., 1100., 1350., 1650., 2020., 2490., 3030., 3700.,
];
const PROFILE: [f64; 11] = [
    0.14, 0.17, 0.18, 0.15, 0.105, 0.065, 0.055, 0.045, 0.035, 0.03, 0.025,
];
const STEP: f64 = 0.000462856;
#[derive(Default)]
struct Band {
    b: f64,
    a1: f64,
    a2: f64,
    z1: [f64; 2],
    z2: [f64; 2],
    power: f64,
    average: f64,
    gain: f64,
    target: f64,
}
impl Band {
    fn new(center: f64) -> Self {
        let w = std::f64::consts::TAU * center / 48000.;
        let alpha = w.sin() / (2. * (center / 120.).min(8.));
        Self {
            b: alpha / (1. + alpha),
            a1: 2. * w.cos() / (1. + alpha),
            a2: (alpha - 1.) / (1. + alpha),
            ..Self::default()
        }
    }
    fn filter(&mut self, x: f64, c: usize) -> f64 {
        let y = self.b * x + self.z1[c];
        self.z1[c] = self.a1 * y + self.z2[c];
        self.z2[c] = self.a2 * y - self.b * x;
        self.power += y * y;
        y * self.gain
    }
}
pub(super) struct Matcher {
    bands: [Band; 11],
    window: [f64; 320],
    pos: usize,
    smooth: f64,
    f0: f64,
    profiles: f64,
    mix: f64,
}
impl Default for Matcher {
    fn default() -> Self {
        Self {
            bands: CENTERS.map(Band::new),
            window: [0.; 320],
            pos: 0,
            smooth: 0.,
            f0: 0.,
            profiles: 0.,
            mix: 0.,
        }
    }
}
impl Matcher {
    pub fn observe(&mut self, sample: [f32; 2]) -> f64 {
        let x = (sample[0] as f64 + sample[1] as f64) * 0.5;
        self.smooth += 0.1053 * (x - self.smooth);
        self.pos += 1;
        if self.pos % 6 == 0 {
            self.window[self.pos / 6 - 1] = self.smooth;
        }
        if self.pos == 1920 {
            self.pos = 0;
            self.analyse();
        }
        if self.f0 > 0. {
            (220. / self.f0).clamp(0.6, 2.)
        } else {
            1.
        }
    }
    fn analyse(&mut self) {
        let mean = self.window.iter().sum::<f64>() / 320.;
        for x in &mut self.window {
            *x -= mean;
        }
        let mut best = 0.72;
        let mut peak = 0;
        for lag in 21..=115 {
            let mut power = 0.;
            let mut cross = 0.;
            for j in lag..320 {
                let (a, b) = (self.window[j], self.window[j - lag]);
                cross += 2. * a * b;
                power += a * a + b * b;
            }
            let score = if power > 0.00032 { cross / power } else { 0. };
            if score > best {
                best = score;
                peak = lag;
            }
            if peak != 0 && best > 0.9 && score < best - 0.05 {
                break;
            }
        }
        let total = self.bands.iter().map(|b| b.power).sum::<f64>();
        if peak > 0 {
            let hz = 8000. / peak as f64;
            self.f0 = if self.f0 == 0. {
                hz
            } else {
                self.f0 + 0.15 * (hz - self.f0)
            };
            if total > 1e-6 {
                self.profiles = (self.profiles + 1.).min(12.);
                for (band, reference) in self.bands.iter_mut().zip(PROFILE) {
                    band.average += (band.power / total - band.average) / self.profiles;
                    band.target = (reference / band.average.max(0.003))
                        .powf(0.6)
                        .clamp(0.4, 2.4)
                        - 1.;
                }
            }
        }
        for band in &mut self.bands {
            band.power = 0.;
        }
    }
    pub fn apply(&mut self, input: [f32; 2], strength: f64) -> [f32; 2] {
        self.mix += STEP * (strength.clamp(0., 1.) - self.mix);
        let mut delta = [0.; 2];
        for band in &mut self.bands {
            band.gain += STEP * (band.target - band.gain);
            for c in 0..2 {
                delta[c] += band.filter(input[c] as f64, c);
            }
        }
        std::array::from_fn(|i| input[i] + (self.mix * delta[i]) as f32)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_pitch_and_preserves_stereo() {
        for hz in [120., 155., 300.] {
            let mut matcher = Matcher::default();
            let mut ratio = 0.;
            for i in 0..24000 {
                let x = (std::f64::consts::TAU * i as f64 * hz / 48000.).sin() as f32 * 0.1;
                ratio = matcher.observe([x, x]);
                let y = matcher.apply([x, x], 0.7);
                assert!(y[0].is_finite() && y[0] == y[1]);
            }
            assert!((hz * ratio - 220.).abs() < 6.);
        }
    }
}
