//! Cutting the microphone's sound into phrases: an energy gate over 30 ms frames of 16 kHz mono. A phrase starts
//! when a frame is louder than the room (a running noise floor) and ends after `PAUSE_MS` of quiet, or at
//! `MAX_MS`. No model needed, so dictation starts at once and the speech model only sees speech.
//! Also mono mixing, resampling to 16 kHz and WAV bytes for 테스트 and the cloud option.

pub const RATE: u32 = 16_000;
pub const FRAME: usize = (RATE as usize) * 30 / 1000;
/// quiet that ends a phrase
pub const PAUSE_MS: u32 = 700;
/// a phrase is cut here even without a pause
pub const MAX_MS: u32 = 20_000;
/// kept from just before a phrase starts, so its first sound isn't clipped
const PREROLL: usize = FRAME * 8;

#[derive(Debug, PartialEq)]
pub enum Ev {
    /// speech began (the pill shows the pending phrase)
    Start,
    /// a whole phrase, ready for the model
    Phrase(Vec<f32>),
}

pub struct Segmenter {
    floor: f32,
    speech: Vec<f32>,
    pre: Vec<f32>,
    on: bool,
    quiet_ms: u32,
    /// since the last speech (or the start), for 침묵 후 멈춤
    idle_ms: u32,
}

impl Default for Segmenter {
    fn default() -> Self {
        Self { floor: 0.003, speech: vec![], pre: vec![], on: false, quiet_ms: 0, idle_ms: 0 }
    }
}

pub fn rms(f: &[f32]) -> f32 {
    if f.is_empty() {
        return 0.0;
    }
    (f.iter().map(|x| x * x).sum::<f32>() / f.len() as f32).sqrt()
}

impl Segmenter {
    #[cfg(test)]
    pub fn idle_ms(&self) -> u32 {
        self.idle_ms
    }
    pub fn speaking(&self) -> bool {
        self.on
    }

    /// One frame (`FRAME` samples).
    pub fn push(&mut self, frame: &[f32]) -> Option<Ev> {
        let e = rms(frame);
        let loud = e > (self.floor * 3.0).max(0.012);
        let ms = (frame.len() as u32 * 1000) / RATE;
        if !self.on {
            // the room's level, learned only while nobody speaks
            self.floor = self.floor * 0.95 + e * 0.05;
            self.pre.extend_from_slice(frame);
            if self.pre.len() > PREROLL {
                self.pre.drain(..self.pre.len() - PREROLL);
            }
            if loud {
                self.on = true;
                self.quiet_ms = 0;
                self.idle_ms = 0;
                self.speech = std::mem::take(&mut self.pre);
                return Some(Ev::Start);
            }
            self.idle_ms += ms;
            return None;
        }
        self.speech.extend_from_slice(frame);
        if loud {
            self.quiet_ms = 0;
        } else {
            self.quiet_ms += ms;
        }
        let len_ms = (self.speech.len() as u64 * 1000 / RATE as u64) as u32;
        if self.quiet_ms >= PAUSE_MS || len_ms >= MAX_MS {
            return self.flush().map(Ev::Phrase);
        }
        None
    }

    /// The phrase being spoken, if any (끝내기 takes the last words).
    pub fn flush(&mut self) -> Option<Vec<f32>> {
        let was = self.on;
        self.on = false;
        self.quiet_ms = 0;
        self.idle_ms = 0;
        let s = std::mem::take(&mut self.speech);
        (was && !s.is_empty()).then_some(s)
    }
}

/// `buf`'s whole frames through `seg` (what is left stays in `buf`). `last` (끝내기): also the rest, padded with
/// quiet, and the phrase still being spoken. Answers whether speech began and the phrases ready.
pub fn cut(seg: &mut Segmenter, buf: &mut Vec<f32>, last: bool) -> (bool, Vec<Vec<f32>>) {
    let mut began = false;
    let mut out = vec![];
    if last && buf.len() % FRAME != 0 {
        buf.resize(buf.len() + FRAME - buf.len() % FRAME, 0.0);
    }
    while buf.len() >= FRAME {
        let f: Vec<f32> = buf.drain(..FRAME).collect();
        match seg.push(&f) {
            Some(Ev::Start) => began = true,
            Some(Ev::Phrase(p)) => out.push(p),
            None => {}
        }
    }
    if last {
        out.extend(seg.flush());
    }
    (began, out)
}

/// Interleaved samples to mono.
pub fn mono(data: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return data.to_vec();
    }
    data.chunks(channels).map(|c| c.iter().sum::<f32>() / c.len() as f32).collect()
}

/// Linear resampling from `from` Hz to 16 kHz, carrying the position across calls in `pos`.
pub struct Resampler {
    step: f64,
    pos: f64,
    last: f32,
}

impl Resampler {
    pub fn new(from: u32) -> Self {
        Self { step: from as f64 / RATE as f64, pos: 0.0, last: 0.0 }
    }
    pub fn run(&mut self, input: &[f32]) -> Vec<f32> {
        if (self.step - 1.0).abs() < 1e-9 {
            return input.to_vec();
        }
        let mut out = Vec::with_capacity((input.len() as f64 / self.step) as usize + 1);
        // position -1 is the last sample of the previous call
        while self.pos < input.len() as f64 - 1.0 {
            let i = self.pos.floor();
            let t = (self.pos - i) as f32;
            let a = if i < 0.0 { self.last } else { input[i as usize] };
            let b = input[(i + 1.0) as usize];
            out.push(a + (b - a) * t);
            self.pos += self.step;
        }
        self.pos -= input.len() as f64;
        if let Some(l) = input.last() {
            self.last = *l;
        }
        out
    }
}

/// 16 kHz mono 16-bit PCM WAV.
pub fn wav(samples: &[f32]) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut v = Vec::with_capacity(44 + data as usize);
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&(36 + data).to_le_bytes());
    v.extend_from_slice(b"WAVEfmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes());
    v.extend_from_slice(&RATE.to_le_bytes());
    v.extend_from_slice(&(RATE * 2).to_le_bytes());
    v.extend_from_slice(&2u16.to_le_bytes());
    v.extend_from_slice(&16u16.to_le_bytes());
    v.extend_from_slice(b"data");
    v.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        v.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(ms: usize, amp: f32) -> Vec<f32> {
        (0..RATE as usize * ms / 1000).map(|i| amp * (i as f32 * 0.2).sin()).collect()
    }

    fn feed(s: &mut Segmenter, x: &[f32]) -> Vec<Ev> {
        x.chunks(FRAME).filter_map(|f| s.push(f)).collect()
    }

    #[test]
    fn a_pause_ends_a_phrase() {
        let mut s = Segmenter::default();
        assert!(feed(&mut s, &tone(600, 0.0005)).is_empty());
        let ev = feed(&mut s, &tone(900, 0.3));
        assert_eq!(ev, vec![Ev::Start]);
        let ev = feed(&mut s, &tone(900, 0.0005));
        assert!(matches!(&ev[..], [Ev::Phrase(p)] if p.len() > RATE as usize * 9 / 10));
        assert!(!s.speaking());
    }

    #[test]
    fn idle_counts_quiet_and_flush_takes_the_rest() {
        let mut s = Segmenter::default();
        feed(&mut s, &tone(1500, 0.0));
        assert!(s.idle_ms() >= 1400);
        feed(&mut s, &tone(300, 0.3));
        assert_eq!(s.idle_ms(), 0);
        assert!(s.flush().is_some());
        assert!(s.flush().is_none());
    }

    #[test]
    fn long_speech_is_cut() {
        let mut s = Segmenter::default();
        let ev = feed(&mut s, &tone(MAX_MS as usize + 500, 0.3));
        assert!(ev.iter().any(|e| matches!(e, Ev::Phrase(_))));
    }

    #[test]
    fn the_last_cut_keeps_every_sample() {
        // "A (pause) B" all still queued when 끝내기 comes: both phrases, and B's tail that is less than a frame
        let mut s = Segmenter::default();
        let mut buf = tone(300, 0.0005);
        buf.extend(tone(600, 0.3));
        buf.extend(tone(900, 0.0005));
        buf.extend(tone(500, 0.3));
        buf.extend(vec![0.3; FRAME / 2]);
        let (began, ps) = cut(&mut s, &mut buf, true);
        assert!(began);
        assert_eq!(ps.len(), 2);
        assert!(buf.is_empty());
        assert!(!s.speaking());
        // not the last: whole frames only, the rest waits
        let mut buf = vec![0.0; FRAME + 5];
        cut(&mut Segmenter::default(), &mut buf, false);
        assert_eq!(buf.len(), 5);
    }

    #[test]
    fn resamples_and_mixes() {
        let mut r = Resampler::new(48_000);
        let out: usize = (0..10).map(|_| r.run(&vec![0.5; 4800]).len()).sum();
        assert!((out as i64 - 16_000).abs() <= 2, "{out}");
        assert_eq!(mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        let w = wav(&[0.0; 10]);
        assert_eq!(w.len(), 44 + 20);
        assert_eq!(&w[..4], b"RIFF");
    }
}
