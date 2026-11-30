//! `LIBERTY_SUBMIT_CLOCK=1` (off by default; any build): where the time a
//! waited submission stands on the card goes.
//!
//! The frame line's "on the GPU" is the wall time from the call that sends
//! a submission until the submitting thread wakes after it. PIX shows the
//! card busy for only about a third of it. With the switch every waited
//! submission is sent with tiny lists of ours between its lists, each
//! writing one GPU timestamp, and the card's clock is set against the
//! processor's (`GetClockCalibration`), so the wait splits into:
//!
//! - the call: `ExecuteCommandLists` and `Signal` on the processor;
//! - the launch: from the call until the card writes the first timestamp
//!   (the driver's scheduling, residency and paging, and whatever ran on
//!   the queue ahead: snapshot copies, sends to card copies);
//! - the span: first to last timestamp, the submission's own lists; with
//!   the longest single list in it;
//! - the tail: from the last timestamp until the thread is awake again
//!   (the fence's signal, the interrupt, the wake).
//!
//! The lists are recorded once and sent again and again; each submission
//! is waited for before the next, so they never run twice at once.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

use windows::Win32::Graphics::Direct3D12::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::core::Interface;
use windows_sys::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

/// Timestamps per submission at most: a stamp before each of the first
/// `STAMPS - 1` lists, and one after the last.
const STAMPS: usize = 64;

pub(crate) struct SubmitClock {
    heap: ID3D12QueryHeap,
    back: ID3D12Resource,
    /// List `i` writes timestamp `i`.
    stamps: Vec<(ID3D12CommandAllocator, ID3D12GraphicsCommandList)>,
    /// Resolves all of them into `back`.
    resolve: (ID3D12CommandAllocator, ID3D12GraphicsCommandList),
    gpu_hz: u64,
    cpu_hz: i64,
}

// SAFETY: D3D12 objects are free-threaded; the lists are only sent by the
// thread holding the submission lock.
unsafe impl Send for SubmitClock {}
// SAFETY: as above.
unsafe impl Sync for SubmitClock {}

pub(crate) fn on() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| {
        let on = std::env::var_os("LIBERTY_SUBMIT_CLOCK").is_some_and(|v| v == "1");
        if on {
            tracing::info!("waited submissions are timed on the card's clock (LIBERTY_SUBMIT_CLOCK=1)");
        }
        on
    })
}

pub(crate) fn qpc() -> i64 {
    let mut t = 0;
    // SAFETY: a plain query.
    unsafe {
        let _ = QueryPerformanceCounter(&mut t);
    }
    t
}

/// Submissions, lists; microseconds of: the call, the launch, the span,
/// the longest list, the tail, the whole wait; launches over 1 ms (count,
/// us); tails over 1 ms (count, us).
static STATS: [AtomicU64; 12] = [const { AtomicU64::new(0) }; 12];

impl SubmitClock {
    pub(crate) fn get(device: &ID3D12Device, queue: &ID3D12CommandQueue) -> Option<&'static SubmitClock> {
        static CLOCK: OnceLock<Option<SubmitClock>> = OnceLock::new();
        CLOCK.get_or_init(|| Self::make(device, queue).map_err(|e| tracing::warn!(error = %e, "no submit clock")).ok()).as_ref()
    }

    fn make(device: &ID3D12Device, queue: &ID3D12CommandQueue) -> windows::core::Result<SubmitClock> {
        // SAFETY: plain object creation and recording of our own lists.
        unsafe {
            let mut heap: Option<ID3D12QueryHeap> = None;
            device.CreateQueryHeap(
                &D3D12_QUERY_HEAP_DESC { Type: D3D12_QUERY_HEAP_TYPE_TIMESTAMP, Count: STAMPS as u32, NodeMask: 0 },
                &mut heap,
            )?;
            let heap = heap.ok_or(windows::core::Error::empty())?;
            let mut back: Option<ID3D12Resource> = None;
            let desc = D3D12_RESOURCE_DESC {
                Dimension: D3D12_RESOURCE_DIMENSION_BUFFER,
                Width: STAMPS as u64 * 8,
                Height: 1,
                DepthOrArraySize: 1,
                MipLevels: 1,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Layout: D3D12_TEXTURE_LAYOUT_ROW_MAJOR,
                ..Default::default()
            };
            device.CreateCommittedResource(
                &D3D12_HEAP_PROPERTIES { Type: D3D12_HEAP_TYPE_READBACK, ..Default::default() },
                D3D12_HEAP_FLAG_NONE,
                &desc,
                D3D12_RESOURCE_STATE_COPY_DEST,
                None,
                &mut back,
            )?;
            let back = back.ok_or(windows::core::Error::empty())?;
            let make = || -> windows::core::Result<(ID3D12CommandAllocator, ID3D12GraphicsCommandList)> {
                let allocator: ID3D12CommandAllocator = device.CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT)?;
                let list: ID3D12GraphicsCommandList =
                    device.CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, &allocator, None)?;
                Ok((allocator, list))
            };
            let mut stamps = Vec::with_capacity(STAMPS);
            for i in 0..STAMPS {
                let (allocator, list) = make()?;
                list.EndQuery(&heap, D3D12_QUERY_TYPE_TIMESTAMP, i as u32);
                list.Close()?;
                stamps.push((allocator, list));
            }
            let resolve = make()?;
            resolve.1.ResolveQueryData(&heap, D3D12_QUERY_TYPE_TIMESTAMP, 0, STAMPS as u32, &back, 0);
            resolve.1.Close()?;
            let gpu_hz = queue.GetTimestampFrequency()?;
            let mut cpu_hz = 0;
            let _ = QueryPerformanceFrequency(&mut cpu_hz);
            Ok(SubmitClock { heap, back, stamps, resolve, gpu_hz, cpu_hz })
        }
    }

    /// `group` with our stamp lists between its lists, and the resolve at
    /// the end; and how many stamps it writes.
    pub(crate) fn wrap(&self, group: &[Option<ID3D12CommandList>]) -> (Vec<Option<ID3D12CommandList>>, usize) {
        let mut out = Vec::with_capacity(2 * group.len() + 2);
        let mut n = 0;
        for (i, list) in group.iter().enumerate() {
            if i < STAMPS - 1 {
                out.push(self.stamps[i].1.cast().ok());
                n += 1;
            }
            out.push(list.clone());
        }
        out.push(self.stamps[n].1.cast().ok());
        n += 1;
        out.push(self.resolve.1.cast().ok());
        let _ = &self.heap;
        (out, n)
    }

    /// After the wait: `sent` before the call, `called` after it, `woke`
    /// after the wait (processor counter values); `n` stamps were written,
    /// `lists` the title's lists and preludes in the group.
    pub(crate) fn account(&self, queue: &ID3D12CommandQueue, n: usize, lists: usize, sent: i64, called: i64, woke: i64) -> Vec<f64> {
        let mut stamps = vec![0u64; n];
        // SAFETY: the readback buffer the resolve wrote; the card is done.
        unsafe {
            let mut data = std::ptr::null_mut();
            let range = D3D12_RANGE { Begin: 0, End: n * 8 };
            if self.back.Map(0, Some(&range), Some(&mut data)).is_err() {
                return Vec::new();
            }
            std::ptr::copy_nonoverlapping(data.cast::<u64>(), stamps.as_mut_ptr(), n);
            self.back.Unmap(0, Some(&D3D12_RANGE { Begin: 0, End: 0 }));
        }
        let (mut gpu0, mut cpu0) = (0u64, 0u64);
        // SAFETY: a plain query.
        if unsafe { queue.GetClockCalibration(&mut gpu0, &mut cpu0) }.is_err() {
            return Vec::new();
        }
        let cpu_us = |t: i64| t as f64 * 1e6 / self.cpu_hz as f64;
        // The processor time of a card timestamp, in microseconds.
        let at = |g: u64| cpu_us(cpu0 as i64) + (g as f64 - gpu0 as f64) * 1e6 / self.gpu_hz as f64;
        let first = at(stamps[0]);
        let last = at(stamps[n - 1]);
        let call = cpu_us(called) - cpu_us(sent);
        let launch = (first - cpu_us(sent)).max(0.0);
        let span = (last - first).max(0.0);
        let longest = stamps.windows(2).map(|w| w[1].saturating_sub(w[0])).max().unwrap_or(0) as f64 * 1e6 / self.gpu_hz as f64;
        let tail = (cpu_us(woke) - last).max(0.0);
        let wait = cpu_us(woke) - cpu_us(sent);
        let add = |i: usize, v: f64| STATS[i].fetch_add(v as u64, Ordering::Relaxed);
        add(0, 1.0);
        add(1, lists as f64);
        add(2, call);
        add(3, launch);
        add(4, span);
        add(5, longest);
        add(6, tail);
        add(7, wait);
        if launch > 1000.0 {
            add(8, 1.0);
            add(9, launch);
        }
        if tail > 1000.0 {
            add(10, 1.0);
            add(11, tail);
        }
        stamps.windows(2).map(|w| w[1].saturating_sub(w[0]) as f64 * 1e6 / self.gpu_hz as f64).collect()
    }
}

/// For the frame-rate line.
pub(crate) fn line(frames: f64) {
    if !on() {
        return;
    }
    let s: Vec<f64> = STATS.iter().map(|s| s.swap(0, Ordering::Relaxed) as f64 / frames).collect();
    let ms = |v: f64| v / 1000.0;
    by_what_line(frames);
    tracing::info!(
        "submit clock per frame (LIBERTY_SUBMIT_CLOCK=1): {:.1} waited submissions of {:.0} lists, waited {:.1} ms = \
         call {:.1} + launch {:.1} + span on the card {:.1} (longest lists {:.1}) + tail {:.1}; \
         launches over 1 ms: {:.1} taking {:.1} ms; tails over 1 ms: {:.1} taking {:.1} ms",
        s[0],
        s[1],
        ms(s[7]),
        ms(s[2]),
        ms(s[3]),
        ms(s[4]),
        ms(s[5]),
        ms(s[6]),
        s[8],
        ms(s[9]),
        s[10],
        ms(s[11]),
    );
}

/// Card time by what a list runs (microseconds, lists), since the last line.
static BY_WHAT: std::sync::Mutex<Option<std::collections::HashMap<String, (f64, u64)>>> = std::sync::Mutex::new(None);

/// One list's time on the card, under `what` (a prelude, our compare, or
/// the pipelines a title list binds).
pub(crate) fn took(what: String, us: f64) {
    let mut by = BY_WHAT.lock().unwrap_or_else(|e| e.into_inner());
    let e = by.get_or_insert_with(Default::default).entry(what).or_insert((0.0, 0));
    e.0 += us;
    e.1 += 1;
}

fn by_what_line(frames: f64) {
    let Some(by) = BY_WHAT.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return;
    };
    let mut v: Vec<(String, (f64, u64))> = by.into_iter().collect();
    v.sort_by(|a, b| b.1.0.total_cmp(&a.1.0));
    for (what, (us, n)) in v.into_iter().take(8) {
        tracing::info!(
            "submit clock: {:.1} ms a frame in {:.1} lists a frame: {}",
            us / 1000.0 / frames,
            n as f64 / frames,
            what
        );
    }
}
