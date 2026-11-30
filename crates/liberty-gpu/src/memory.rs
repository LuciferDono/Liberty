//! Title memory by address, for translated shaders that read and write
//! through raw 40-bit addresses (`liberty_shader::emit::SLOT_MEMORY`: the
//! console's ray-tracing structure builder and the programs that walk its
//! structures; the structures themselves lie in plain title memory, in no
//! buffer object).
//!
//! The copies are the ones every other access uses ([`crate::shadow`]: a
//! title buffer's copy, or the 4 MiB window of memory outside buffers), so
//! a root view and a raw address reach the same host bytes. This module
//! keeps what a shader needs to find them:
//!
//! - the **directory**: per 64 KiB page of title address space the number
//!   of the copy that holds the page (0: none) and the page's byte offset
//!   in it; one buffer for all lists, entries only ever go from empty to
//!   filled;
//! - per view heap a run of slots with a raw unordered access view of each
//!   numbered copy (slot 0 of the run: a null view, for pages without a
//!   copy);
//! - the **faults**: the page numbers shaders found empty, read back here
//!   after each submission has run ([`submission_done`]), so the copies
//!   exist from the next submission on. A pointer a shader takes out of
//!   memory cannot be known before it runs; the addresses a dispatch is
//!   given as root views are made ready before it.
//!
//! **A page that is not there when a shader touches it is a lost access**:
//! the read gives 0, the store is dropped, and the fault note only helps
//! the next submission. What the submission's shaders wrote to numbered
//! copies is then kept from title memory (containment, see
//! [`submission_done`]). For the structure builder that is the same as a dropped
//! stage, so before a dispatch the host makes ready everything it can see
//! the dispatch name: the whole copy around each root view, around each
//! pair of root constants that is a title address and around each root
//! constant that is one in 256-byte units (the builder passes structures
//! all three ways), and the 4 MiB after each (a structure may cross a
//! window's end).
//! shortcut: what a stage reaches only through pointers it reads out of
//! memory (InitHeaders' table of structure addresses, LoadInstances'
//! instance records) is not made ready unless something else named it;
//! the fault count in the log says whether that happens. The whole answer
//! is the extent of the title's allocation around an address, which the
//! memory module of the layer knows and this one does not ask yet.
//!
//! shortcut: a copy that is numbered is kept for the rest of the run, and
//! there are at most [`COPIES`] of them (4 MiB windows mostly: 4 GiB at
//! most). Every dispatch of such a shader brings all numbered copies up to
//! date and, if it can store, declares all of them written (the bytes are
//! compared on the CPU afterwards, as for any unordered access view): a
//! dirty-page mask written by the shader would bound both.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use liberty_shader::emit::{MEMORY_FAULTS, MEMORY_PAGES};
use windows::Win32::Graphics::Direct3D12::*;

use crate::descriptor::host::HostHeap;
use crate::host::{HostList, host};
use crate::shadow::Shadow;

/// The key a list that bound title memory by address is marked with
/// (`HostList::first_use`).
const READ: usize = usize::MAX - 0x6d;

/// Copies that can be numbered (the run of heap slots is one longer). A
/// listed frame of the opening cutscene names about 50 windows.
const COPIES: u32 = 1023;
/// A window of memory outside buffers (`shadow.rs`).
const CELL: u64 = 4 << 20;
/// A directory page.
const PAGE: u64 = 1 << 16;

struct Memory {
    /// Buffer, its mapping, its GPU address.
    directory: (ID3D12Resource, *mut u32, u64),
    faults: (ID3D12Resource, *mut u32, u64),
    /// Copy `n` is `copies[n - 1]`.
    copies: Vec<Arc<Shadow>>,
    /// Per host view heap (by address): the first slot of its run, and how
    /// many copies have their view there.
    heaps: HashMap<usize, (u32, u32)>,
    /// The frame `refused` was last cleared in.
    frame: u64,
    /// Pages asked for this frame that are not the title's memory.
    refused: std::collections::HashSet<u64>,
}

// SAFETY: the mappings are of buffers the struct owns; all access is under
// the mutex.
unsafe impl Send for Memory {}

static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

/// Title memory at `address` lies past the directory (`None`: a shader
/// touched such memory, its fault clamped to the sink page): its pages
/// read zeros for the whole run. Said once.
fn beyond(address: Option<u64>) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        tracing::warn!(
            address = address.map_or_else(|| "a shader's".to_owned(), |a| format!("{a:#x}")),
            reach = format_args!("{:#x}", crate::MEMORY_REACH),
            "title memory by address: a shader reaches memory past the page directory; it reads zeros and its stores are dropped for the whole run"
        )
    });
}

/// What a draw binds.
pub(crate) struct Ready {
    pub(crate) directory: u64,
    pub(crate) faults: u64,
    /// The view heap slot of the null view; copy `n`'s view is `n` further.
    pub(crate) base: u32,
}

impl Memory {
    fn new() -> Option<Memory> {
        let host = host()?;
        let make = |dwords: u64, what: &str| {
            let (buffer, data) = host.shared_buffer(dwords * 4)?;
            crate::host::name(&buffer, || format!("title memory by address: {what}"));
            // SAFETY: a fresh mapping of at least that many bytes.
            unsafe { std::ptr::write_bytes(data, 0, (dwords * 4) as usize) };
            // SAFETY: a live buffer.
            let gpu = unsafe { buffer.GetGPUVirtualAddress() };
            Some((buffer, data.cast::<u32>(), gpu))
        };
        tracing::info!("title memory by address: a shader reads or writes through raw addresses");
        Some(Memory {
            directory: make(u64::from(MEMORY_PAGES) * 2, "directory")?,
            faults: make(u64::from(MEMORY_FAULTS), "faults")?,
            copies: Vec::new(),
            heaps: HashMap::new(),
            frame: u64::MAX,
            refused: Default::default(),
        })
    }

    /// Gives the page of `address` its copy, if it has none and the memory
    /// is the title's.
    fn map(&mut self, address: u64) {
        let page = address / PAGE;
        // The last entry stays empty: addresses past the directory read it.
        if page >= u64::from(MEMORY_PAGES) - 1 {
            // Constants taken for addresses reach up to 2^40 too: only
            // memory the title really has is worth a word.
            if crate::texture::committed(address as *const u8, 1) {
                beyond(Some(address));
            }
            return;
        }
        // SAFETY: inside the directory's mapping.
        let entry = unsafe { self.directory.1.add(page as usize * 2) };
        // SAFETY: as above.
        if unsafe { entry.read() } != 0 {
            return;
        }
        let start = page * PAGE;
        // A shader's pointer, or a constant taken for an address, may be
        // anything: only memory the title has.
        if self.refused.contains(&page) {
            return;
        }
        if !crate::texture::committed(start as *const u8, PAGE as usize) {
            self.refused.insert(page);
            return;
        }
        // The copy a root view at that address would get; a buffer that
        // ends inside the page is passed over for what holds all of it.
        let whole = |s: &Arc<Shadow>| s.offset_in(start).is_some_and(|_| s.left(start) >= PAGE);
        let Some(shadow) = crate::shadow::find(start, 1)
            .filter(whole)
            .or_else(|| crate::shadow::find(start, PAGE).filter(whole))
        else {
            return;
        };
        // SAFETY: a live buffer.
        let flags = unsafe { shadow.buffer.GetDesc() }.Flags;
        if flags.0 & D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS.0 == 0 {
            return;
        }
        let n = match self.copies.iter().position(|c| Arc::ptr_eq(c, &shadow)) {
            Some(n) => n,
            None if self.copies.len() < COPIES as usize => {
                self.copies.push(shadow.clone());
                let n = self.copies.len() - 1;
                // Every page the copy holds whole, not only the one asked
                // for: a structure is more than 64 KiB.
                // shortcut: a page of a title buffer inside this one that
                // has a copy of its own is given this copy too.
                let (first, len) = shadow.span();
                let mut at = first.next_multiple_of(PAGE);
                while at + PAGE <= first + len && at / PAGE < u64::from(MEMORY_PAGES) - 1 {
                    // SAFETY: inside the directory's mapping.
                    let other = unsafe { self.directory.1.add((at / PAGE) as usize * 2) };
                    // SAFETY: as above; the offset first, as below.
                    unsafe {
                        if other.read() == 0 {
                            other.add(1).write_volatile((at - first) as u32);
                            other.write_volatile(n as u32 + 1);
                        }
                    }
                    at += PAGE;
                }
                n
            }
            None => {
                static ONCE: std::sync::Once = std::sync::Once::new();
                ONCE.call_once(|| {
                    tracing::warn!(COPIES, "title memory by address: no number left for another copy; its pages read zeros")
                });
                return;
            }
        };
        let offset = shadow.offset_in(start).unwrap_or(0);
        // The offset first: a shader that sees the number sees it too.
        // SAFETY: inside the directory's mapping.
        unsafe {
            entry.add(1).write_volatile(offset as u32);
            entry.write_volatile(n as u32 + 1);
        }
    }

    /// The pages shaders found empty since the last read, read and
    /// cleared, each given a copy if it can have one. Returns the pages and
    /// how many of them have a copy now.
    fn take_faults(&mut self) -> (Vec<u32>, usize) {
        let mut pages = Vec::new();
        for i in 1..MEMORY_FAULTS as usize {
            // SAFETY: inside the faults' mapping; read when the card has
            // run what wrote them.
            let at = unsafe { self.faults.1.add(i) };
            // SAFETY: as above.
            let page = unsafe { at.read_volatile() };
            if page != 0 {
                pages.push(page);
                // SAFETY: as above.
                unsafe { at.write_volatile(0) };
            }
        }
        let mut filled = 0;
        for &page in &pages {
            if page == MEMORY_PAGES - 1 {
                beyond(None);
                continue;
            }
            self.map(u64::from(page) * PAGE);
            // SAFETY: inside the directory's mapping (`page` is below the
            // sink).
            if unsafe { self.directory.1.add(page as usize * 2).read_volatile() } != 0 {
                filled += 1;
            }
        }
        (pages, filled)
    }

    /// What a dispatch names: the copy around `address` and the 4 MiB
    /// after it.
    fn name(&mut self, address: u64) {
        self.map(address);
        self.map((address & !(CELL - 1)) + CELL);
    }
}

/// Before a draw whose shader reads title memory by address: what its
/// root arguments name gets its copies (`addresses`: its root views;
/// `constants`: its root constants, see the module), every numbered copy
/// has its view in `heap`'s run and is brought up to date when `list` is
/// submitted (and, with `writes`, copied back after). None if the host
/// cannot hold it; the draw is then dropped.
pub(crate) fn ready(
    list: &HostList,
    heap: &HostHeap,
    addresses: &[u64],
    constants: &[u32],
    writes: bool,
) -> Option<Ready> {
    let mut guard = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Memory::new();
    }
    let m = guard.as_mut()?;
    let frame = crate::frame::current();
    if m.frame != frame {
        m.frame = frame;
        m.refused.clear();
    }
    let numbered = m.copies.len();
    for &address in addresses {
        m.name(address);
    }
    // A title address in two constants (low dword, then bits 32 to 39), or
    // in one in 256-byte units. A constant that only looks like one names
    // memory nothing reads; one that is not the title's memory is refused.
    for (i, &c) in constants.iter().enumerate() {
        if let Some(&high) = constants.get(i + 1)
            && (1..=0xFF).contains(&high)
            && c >= 0x1_0000
        {
            m.name(u64::from(c) | u64::from(high) << 32);
        }
        if c >= 0x0100_0000 {
            m.name(u64::from(c) << 8);
        }
    }
    let key = std::ptr::from_ref(heap) as usize;
    let (base, made) = match m.heaps.get(&key) {
        Some(&run) => run,
        None => {
            // Held for the heap's life: not given back with a list's slots.
            let base = heap.dynamic(COPIES + 1)?;
            heap.null_raw_uav_at(base);
            (base, 0)
        }
    };
    for (n, shadow) in m.copies.iter().enumerate().skip(made as usize) {
        let (_, len) = shadow.span();
        heap.raw_uav_at(base + 1 + n as u32, &shadow.buffer, 0, len);
    }
    m.heaps.insert(key, (base, m.copies.len() as u32));
    // Once per list, and for copies numbered since: the builder alone
    // dispatches hundreds of times a frame.
    // shortcut: a copy another list numbers meanwhile is brought up to date
    // by that list's submission, which may run after this one's.
    const WRITE: usize = usize::MAX - 0x6e;
    let first_read = list.first_use(READ);
    let first_write = writes && list.first_use(WRITE);
    for (n, shadow) in m.copies.iter().enumerate() {
        let (start, len) = shadow.span();
        if first_read || n >= numbered {
            shadow.refresh(list, start, len);
        }
        if writes && (first_write || n >= numbered) {
            shadow.gpu_writes(list, start, len, false);
        }
    }
    if first_read {
        list.keep(&m.directory.0);
        list.keep(&m.faults.0);
    }
    Some(Ready {
        directory: m.directory.2,
        faults: m.faults.2,
        base,
    })
}

/// `LIBERTY_MEMORY_CONTAIN=0`: what shaders wrote to numbered copies goes
/// back to title memory even from a submission whose shaders found pages
/// missing (as before containment).
fn containing() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("LIBERTY_MEMORY_CONTAIN").is_none_or(|v| v != "0"))
}

/// Since the last stats line: submissions whose faults were read with
/// some, of them contained, fault pages, and of those the ones that could
/// not be given a copy.
pub(crate) static FAULT_STATS: [std::sync::atomic::AtomicU64; 4] = [const { std::sync::atomic::AtomicU64::new(0) }; 4];

/// Whether a submission whose shaders found `pages` missing, of which
/// `filled` have a copy now, is contained. Only if the next submission
/// can do better: a page that can have no copy (not the title's memory,
/// past the directory, no number left) faults every time, and containing
/// for it would keep every write from title memory for the whole run.
fn contains(pages: usize, filled: usize) -> bool {
    pages > 0 && filled > 0
}

/// After a submission has run, with nothing else of ours on the card (a
/// submission that is waited for, or every flight settled together): the
/// faults its shaders logged are read and cleared, and their pages given
/// copies. Returns the numbered copies if the submission is contained
/// ([`contains`]): a dispatch that read 0 for a missing bound or pointer
/// may have written garbage into any of them, and it must not reach title
/// memory (the caller drops their copy-back and marks them stale, so the
/// title keeps what it had and the copies take it again).
///
/// shortcut: per submission, not per list (one fault buffer for all); the
/// whole submission's writes to numbered copies are dropped, a graphics
/// pass's writes to a title buffer that is numbered too among them.
///
/// `lists` are the submission's; without one that bound title memory by
/// address nothing is read. Called with the submission lock held: the lock
/// order is submission, then this module's, then the copies' table.
pub(crate) fn submission_done(lists: &[&HostList]) -> Vec<Arc<Shadow>> {
    use std::sync::atomic::Ordering::Relaxed;
    if !lists.iter().any(|l| l.used(READ)) {
        return Vec::new();
    }
    let mut guard = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    let Some(m) = guard.as_mut() else {
        return Vec::new();
    };
    let numbered = m.copies.len();
    let (pages, filled) = m.take_faults();
    if pages.is_empty() {
        return Vec::new();
    }
    let contained = containing() && contains(pages.len(), filled);
    FAULT_STATS[0].fetch_add(1, Relaxed);
    FAULT_STATS[1].fetch_add(u64::from(contained), Relaxed);
    FAULT_STATS[2].fetch_add(pages.len() as u64, Relaxed);
    FAULT_STATS[3].fetch_add((pages.len() - filled) as u64, Relaxed);
    static SAID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    if SAID.fetch_add(1, Relaxed) < 50 {
        tracing::warn!(
            pages = pages.len(),
            filled,
            first = format_args!("{:#x}", u64::from(pages[0]) * PAGE),
            contained,
            copies = numbered,
            "title memory by address: shaders of a submission touched pages that had no copy (those accesses read 0 or were dropped);              the copies are made now; contained: its writes to numbered copies do not go back to title memory"
        );
    }
    if contained {
        m.copies[..numbered].to_vec()
    } else {
        Vec::new()
    }
}

/// Evicts cached descriptor-run state for `heap` when its owning `Heap` is
/// dropped so a later `Heap` allocated at the same address cannot reuse stale
/// `(base, made)` slot offsets.
pub(crate) fn forget_heap(heap: &HostHeap) {
    let key = std::ptr::from_ref(heap) as usize;
    if let Some(m) = MEMORY.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.heaps.remove(&key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::descriptor::{HeapDesc, create_heap, heap};
    use crate::object::{S_OK, This, guid};

    /// Title memory of `len` bytes (committed or only reserved) on a 4 MiB
    /// line inside the directory's reach, where the title's GPU memory is.
    pub(crate) fn below_reach(len: usize, commit: bool) -> u64 {
        use windows_sys::Win32::System::Memory::{MEM_COMMIT, MEM_RESERVE, PAGE_READWRITE, VirtualAlloc};
        let kind = if commit { MEM_RESERVE | MEM_COMMIT } else { MEM_RESERVE };
        (16..120u64)
            .flat_map(|gib| (0..256u64).map(move |i| (gib << 30) + i * CELL))
            // SAFETY: a fresh reservation at a hint; null if taken.
            .map(|at| unsafe { VirtualAlloc(at as *const _, len, kind, PAGE_READWRITE) } as u64)
            .find(|&at| at != 0)
            .expect("free title address space below the reach")
    }

    #[test]
    fn only_submissions_whose_pages_can_be_filled_are_contained() {
        assert!(!contains(0, 0));
        // Pages that can never have a copy fault every time: no use
        // keeping the writes back for them.
        assert!(!contains(3, 0));
        assert!(contains(3, 1));
    }

    /// The faults of a submission are filled when it is done, and it is
    /// contained (its numbered copies come back) only if one could be.
    #[test]
    fn faults_are_filled_when_the_submission_is_done() {
        let Some(host) = crate::host::host() else {
            return;
        };
        let iid = guid(0x8efb471d, 0x616c, 0x4f49, [0x90, 0xf7, 0x12, 0x7b, 0xb7, 0x63, 0xfa, 0x51]);
        let desc = HeapDesc { kind: 0, count: 64, flags: 1, nodes: 1 };
        let mut h: This = std::ptr::null();
        assert_eq!(create_heap(std::ptr::null(), &desc, &iid, &mut h), S_OK);
        let list = host.new_list().unwrap();
        let host_heap = heap(h).host().expect("host view heap");
        // A root view at `a` numbers its window and the next; `b` is
        // further on, reached only through a pointer.
        let a = below_reach(3 * CELL as usize, true);
        let b = a + 2 * CELL;
        assert!(ready(&list, host_heap, &[a], &[], true).is_some());
        let plant = |page: u32| {
            let guard = MEMORY.lock().unwrap();
            let m = guard.as_ref().unwrap();
            // SAFETY: inside the faults' mapping.
            unsafe { m.faults.1.add(1 + (page % (MEMORY_FAULTS - 1)) as usize).write_volatile(page) };
        };
        let entry = |address: u64| {
            let guard = MEMORY.lock().unwrap();
            // SAFETY: inside the directory's mapping.
            unsafe { guard.as_ref().unwrap().directory.1.add((address / PAGE) as usize * 2).read_volatile() }
        };
        assert_eq!(entry(b), 0);
        plant((b / PAGE) as u32);
        let contained = submission_done(&[&list]);
        assert_ne!(entry(b), 0, "the faulting page has its copy now");
        let window = crate::shadow::find(a, 1).unwrap();
        assert!(contained.iter().any(|c| Arc::ptr_eq(c, &window)), "the numbered copies are contained");
        assert!(submission_done(&[&list]).is_empty(), "the faults were cleared");
        // A page the title does not have, and one past the directory: no
        // copy can come of them, so nothing is contained.
        let c = below_reach(CELL as usize, false);
        plant((c / PAGE) as u32);
        assert!(submission_done(&[&list]).is_empty());
        assert_eq!(entry(c), 0);
        plant(MEMORY_PAGES - 1);
        assert!(submission_done(&[&list]).is_empty());
    }

    #[test]
    fn dropping_a_view_heap_evicts_its_memory_heaps_entry() {
        let Some(host) = crate::host::host() else {
            return;
        };
        let iid = guid(
            0x8efb471d,
            0x616c,
            0x4f49,
            [0x90, 0xf7, 0x12, 0x7b, 0xb7, 0x63, 0xfa, 0x51],
        );
        let desc = HeapDesc {
            kind: 0,
            count: 64,
            flags: 1,
            nodes: 1,
        };
        let mut h: This = std::ptr::null();
        assert_eq!(create_heap(std::ptr::null(), &desc, &iid, &mut h), S_OK);
        let list = host.new_list().unwrap();
        let host_heap = heap(h).host().expect("host view heap");
        let key = std::ptr::from_ref(host_heap) as usize;

        assert!(ready(&list, host_heap, &[], &[], false).is_some());
        {
            let guard = MEMORY.lock().unwrap();
            assert!(guard.as_ref().unwrap().heaps.contains_key(&key));
        }

        // Release the title heap (COM vtable slot 2): `Heap::drop` must evict `key`.
        // SAFETY: `h` is a live COM object from `create_heap`.
        let release: extern "system" fn(This) -> u32 =
            unsafe { std::mem::transmute(*(*(h as *const *const *const ())).add(2)) };
        assert_eq!(release(h), 0);

        let guard = MEMORY.lock().unwrap();
        assert!(
            !guard.as_ref().unwrap().heaps.contains_key(&key),
            "MEMORY.heaps retained dropped HostHeap key {key:#x}"
        );
    }
}
