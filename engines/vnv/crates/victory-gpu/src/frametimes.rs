//! `VICTORY_FRAME_TIMES=1`: the time between presents, frame by frame, as a
//! line every 5 s: percentiles, the longest, and how many frames took over
//! 50, 100 and 250 ms. The frame line's fps is a 5 s average and hides a
//! stutter; this line shows it.

use std::sync::Mutex;
use std::time::{Duration, Instant};

struct Window {
    last: Option<Instant>,
    opened: Option<Instant>,
    times_ms: Vec<f32>,
}

static WINDOW: Mutex<Window> = Mutex::new(Window { last: None, opened: None, times_ms: Vec::new() });

const EVERY: Duration = Duration::from_secs(5);

fn on() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("VICTORY_FRAME_TIMES").is_some_and(|v| v == "1"))
}

/// A present: notes the time since the last one.
pub(crate) fn presented() {
    if !on() {
        return;
    }
    let now = Instant::now();
    let mut w = WINDOW.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(last) = w.last.replace(now) {
        w.times_ms.push((now - last).as_secs_f32() * 1e3);
    }
    let opened = *w.opened.get_or_insert(now);
    if now - opened >= EVERY && !w.times_ms.is_empty() {
        let line = summary(&mut w.times_ms);
        w.times_ms.clear();
        w.opened = Some(now);
        drop(w);
        tracing::info!("{line}");
    }
}

/// The line for one window's frame times (sorted in place).
fn summary(times: &mut [f32]) -> String {
    times.sort_by(f32::total_cmp);
    let at = |q: f32| times[((times.len() - 1) as f32 * q).round() as usize];
    let over = |ms: f32| times.iter().filter(|&&t| t > ms).count();
    let median = at(0.5);
    format!(
        "frame times (VICTORY_FRAME_TIMES): {} frames, p50 {:.1} ms, p95 {:.1}, p99 {:.1}, longest {:.1}; over 50 ms {}, over 100 ms {}, over 250 ms {}; over twice the median {}",
        times.len(),
        median,
        at(0.95),
        at(0.99),
        times[times.len() - 1],
        over(50.0),
        over(100.0),
        over(250.0),
        over(2.0 * median),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_summary_counts_slow_frames_and_percentiles() {
        let mut t: Vec<f32> = vec![40.0; 97];
        t.extend([120.0, 300.0, 60.0]);
        let line = super::summary(&mut t);
        assert!(line.contains("100 frames, p50 40.0 ms"), "{line}");
        assert!(line.contains("longest 300.0"), "{line}");
        assert!(line.contains("over 50 ms 3, over 100 ms 2, over 250 ms 1; over twice the median 2"), "{line}");
    }
}
