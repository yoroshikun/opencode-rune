//! Telemetry disabled (no-op stub; `otlp-lite` removed).

use std::cell::RefCell;

use rune::time::Instant;
use serde_json::Value;

#[inline(always)]
pub fn enabled() -> bool {
    false
}

#[inline(always)]
pub fn send_receipt(_session: &str, _id: &str, _outcome: &'static str, _status: u16) {}

/// Minimal page-read metadata retained only for ready-cache byte sizing.
#[derive(Clone, Debug, Default)]
pub struct Read {
    pub source: &'static str,
    pub fetch: Option<(Instant, Instant)>,
    pub first_byte: Option<Instant>,
    pub bytes: usize,
    pub json: Option<(Instant, Instant)>,
    pub parse: Option<(Instant, Instant)>,
    pub images: Option<(Instant, Instant)>,
    pub messages: usize,
    pub inline_images: usize,
    pub inline_image_bytes: usize,
    pub prepared: Vec<rune::Image>,
    pub thread: String,
}

thread_local! {
    static READ: RefCell<Option<(Instant, usize, Instant)>> = const { RefCell::new(None) };
}

#[inline(always)]
pub fn note_read(first_byte: Instant, bytes: usize, json: Instant) {
    READ.with(|r| *r.borrow_mut() = Some((first_byte, bytes, json)));
}

#[inline(always)]
pub fn take_read() -> Option<(Instant, usize, Instant)> {
    READ.with(|r| r.borrow_mut().take())
}

#[inline(always)]
pub fn open_begin(_id: &str, _held: bool) {}

#[inline(always)]
pub fn startup<R>(_name: &'static str, f: impl FnOnce() -> R) -> R {
    f()
}

#[inline(always)]
pub fn launched() {}

#[inline(always)]
pub fn launch_read(_path: &'static str, _start: Instant) {}

#[inline(always)]
pub fn open_restored(_id: &str, _cached: usize) {}

#[inline(always)]
pub fn page(_id: &str, _history: bool, _read: &Read, _shown: (Instant, Instant)) {}

#[inline(always)]
pub fn committed(_id: &str, _loading: bool) {}

#[inline(always)]
pub fn encoded(_f: &rune::FrameEncoded) {}

#[inline(always)]
pub fn drawn(_shown: Option<(&str, usize)>, _frame: (Instant, Option<f64>, Option<f64>)) {}

#[inline(always)]
pub fn streamed(_window: &str, _sid: &str, _data: &Value) {}

#[inline(always)]
pub fn stream_drawn(_window: &str, _at: Instant) {}

#[inline(always)]
pub fn last_frame() -> Option<(Instant, Option<f64>, Option<f64>)> {
    None
}
