//! `VICTORY_FAST_BOOT=1` (testing only, off by default): press through the
//! title's logos and menus as fast as possible, then stop for good once the
//! title is in the world.
//!
//! "In the world" is read from the render targets the title binds per
//! presented frame: menus and loading bind a handful, the world a hundred or
//! more. [`THRESHOLD`] binds on [`SUSTAIN`] consecutive frames ends the mode;
//! The fallback is a time limit, `VICTORY_FAST_BOOT_MAX_S` (default [`MAX_SECONDS`]):
//! a frame count ran out in 45 s of 165 fps menus, before the account
//! prompt (`VICTORY_FAST_BOOT_MAX_FRAMES` still sets one). After the world
//! is detected, with `VICTORY_SKIP_CUTSCENES=1`, A is still pressed for
//! [`SKIP_SECONDS`] so the intro cutscene's prompt skips it.
//! Only our own frame-pacing sleep and our synthetic keys depend on this;
//! the title's clocks are never touched.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

/// Render-target binds in one frame that mark a world frame.
pub const THRESHOLD: u32 = 100;
/// Draws in one frame that mark a world frame as well: the main menu shows
/// the world blurred behind it and binds as many render targets, but draws
/// some 90 to 150 times a frame; the world draws thousands.
pub const MIN_DRAWS: u64 = 1000;
/// Consecutive world frames needed. Kept short: START is pressed one frame
/// in eight, and in the world it opens the pause menu, which ends a run.
pub const SUSTAIN: u32 = 3;
/// Fallback: fast boot ends this long after the start at the latest.
pub const MAX_SECONDS: u64 = 420;
/// After the world is detected: seconds A is still pressed (cutscene skip).
pub const SKIP_SECONDS: u64 = 25;
/// After fast boot ends: frames in a row with fewer than [`MIN_DRAWS`]
/// draws that press START once. A START press can land on the first world
/// frame and open the pause menu (some 90 draws a frame), where an
/// unattended run then sat for good; START closes it again. Menus run at
/// ~20 frames a second here, world frames take ~0.4 s, so this is ~5 s of
/// a menu or ~40 s of a near-empty world screen.
pub const PAUSE_FRAMES: u32 = 100;
static PAUSED: AtomicU32 = AtomicU32::new(0);
static UNPAUSE: AtomicBool = AtomicBool::new(false);
static WORLD_AT: OnceLock<Instant> = OnceLock::new();
static MAX_S: OnceLock<u64> = OnceLock::new();

static ENABLED: OnceLock<bool> = OnceLock::new();
static START: OnceLock<Instant> = OnceLock::new();
static IN_WORLD: AtomicBool = AtomicBool::new(false);
static BINDS: AtomicU32 = AtomicU32::new(0);
static FRAME: AtomicU64 = AtomicU64::new(0);
static MAX: OnceLock<u64> = OnceLock::new();
static RUN: AtomicU32 = AtomicU32::new(0);

fn truthy(v: Option<String>) -> bool {
    v.is_some_and(|v| !matches!(v.trim(), "" | "0" | "false" | "off"))
}

/// Fast boot was asked for.
pub fn enabled() -> bool {
    *ENABLED.get_or_init(|| {
        let on = truthy(std::env::var("VICTORY_FAST_BOOT").ok());
        if on {
            START.get_or_init(Instant::now);
        }
        on
    })
}

/// Fast boot is on and the title is not in the world yet: synthetic input
/// and the un-throttled frame clock apply.
pub fn active() -> bool {
    enabled() && !IN_WORLD.load(Ordering::Relaxed)
}

/// The world was detected less than [`SKIP_SECONDS`] ago: A is still
/// pressed so the intro cutscene's skip prompt takes it.
pub fn skipping() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| truthy(std::env::var("VICTORY_SKIP_CUTSCENES").ok()))
        && WORLD_AT.get().is_some_and(|t| t.elapsed().as_secs() < SKIP_SECONDS)
}

/// Presented frames seen so far (while fast boot is on).
pub fn frame() -> u64 {
    FRAME.load(Ordering::Relaxed)
}

/// A frame bound render targets (called per bind).
pub fn note_render_targets() {
    if enabled() {
        BINDS.fetch_add(1, Ordering::Relaxed);
    }
}

/// Pure rule: whether a frame with `binds` binds and `draws` draws extends
/// the world run to `SUSTAIN`; returns the new run length.
pub fn next_run(run: u32, binds: u32, draws: u64) -> u32 {
    if binds >= THRESHOLD && draws >= MIN_DRAWS { run + 1 } else { 0 }
}

/// Pure rule: the pause watch's new run length after a frame with `draws`
/// draws, and whether START is to be pressed now.
pub fn next_pause(run: u32, draws: u64) -> (u32, bool) {
    if draws >= MIN_DRAWS {
        (0, false)
    } else if run + 1 >= PAUSE_FRAMES {
        (0, true)
    } else {
        (run + 1, false)
    }
}

/// Fast boot has ended and the title has sat on a near-empty screen for
/// [`PAUSE_FRAMES`]: START is to be pressed once (taken by this call).
pub fn take_unpause() -> bool {
    UNPAUSE.swap(false, Ordering::Relaxed)
}

/// A frame with `draws` draws was presented: updates the detector; returns
/// the log line once, when fast boot ends.
pub fn frame_presented(draws: u64) -> Option<String> {
    if !enabled() {
        return None;
    }
    let binds = BINDS.swap(0, Ordering::Relaxed);
    if IN_WORLD.load(Ordering::Relaxed) {
        let (run, press) = next_pause(PAUSED.load(Ordering::Relaxed), draws);
        PAUSED.store(run, Ordering::Relaxed);
        if press {
            UNPAUSE.store(true, Ordering::Relaxed);
            return Some(format!("fast boot: {PAUSE_FRAMES} frames under {MIN_DRAWS} draws after the world; START pressed (pause menu?)"));
        }
        return None;
    }
    let frame = FRAME.fetch_add(1, Ordering::Relaxed) + 1;
    let run = next_run(RUN.load(Ordering::Relaxed), binds, draws);
    RUN.store(run, Ordering::Relaxed);
    let max = *MAX.get_or_init(|| {
        std::env::var("VICTORY_FAST_BOOT_MAX_FRAMES").ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(u64::MAX)
    });
    let max_s = *MAX_S.get_or_init(|| {
        std::env::var("VICTORY_FAST_BOOT_MAX_S").ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(MAX_SECONDS)
    });
    let elapsed = START.get().map_or(0, |s| s.elapsed().as_secs());
    let why = if run >= SUSTAIN {
        WORLD_AT.get_or_init(Instant::now);
        "render targets"
    } else if frame >= max {
        "frame limit"
    } else if elapsed >= max_s {
        "time limit"
    } else {
        return None;
    };
    if IN_WORLD.swap(true, Ordering::Relaxed) {
        return None;
    }
    let secs = START.get().map_or(0.0, |s| s.elapsed().as_secs_f64());
    Some(format!("fast boot: in world after {frame} frames, {secs:.1} s ({why})"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_near_empty_screen_presses_start_once() {
        let mut run = 0;
        let mut presses = 0;
        for _ in 0..PAUSE_FRAMES * 2 + 5 {
            let (r, press) = next_pause(run, 91);
            run = r;
            presses += u32::from(press);
        }
        assert_eq!(presses, 2);
        // A world frame resets the watch.
        let (run, press) = next_pause(PAUSE_FRAMES - 2, 91);
        assert!(!press);
        assert_eq!(next_pause(run, 4500), (0, false));
    }

    #[test]
    fn world_needs_sustained_many_binds() {
        let mut run = 0;
        for binds in [3, 8, 5] {
            run = next_run(run, binds, 5000);
        }
        assert_eq!(run, 0);
        run = next_run(run, 200, 5000);
        run = next_run(run, 12, 5000); // a loading blip resets it
        assert_eq!(run, 0);
        for _ in 0..SUSTAIN {
            run = next_run(run, 200, 5000);
        }
        assert!(run >= SUSTAIN);
    }

    #[test]
    fn menu_over_the_world_is_not_the_world() {
        let mut run = 0;
        for _ in 0..100 {
            run = next_run(run, 200, 120);
        }
        assert_eq!(run, 0);
    }

    #[test]
    fn switch_parsing() {
        assert!(!truthy(None));
        assert!(!truthy(Some("0".into())));
        assert!(truthy(Some("1".into())));
    }
}
