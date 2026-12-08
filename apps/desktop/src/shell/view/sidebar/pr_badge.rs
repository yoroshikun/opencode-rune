//! Compact PR status + count badge rendered next to session titles in the sidebar,
//! backed by the `pr-tracker` plugin's in-memory `badges` store.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use rune::{Color, El, Icon, TextStyle, el, icon, row, text};
use serde::Deserialize;

use super::Pal;

static PR_OPEN: Icon = Icon {
    name: "sidebar-pr-open",
    view: 16.0,
    body: r#"<circle cx="4" cy="12" r="1.5" stroke="currentColor"/><path d="M4.23 10.44V5.44M7.5 4.5H11.75V10.44M9.5 6.5L7.5 4.5L9.5 2.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4" cy="4" r="1.5" stroke="currentColor"/><circle cx="12" cy="12" r="1.5" stroke="currentColor"/>"#,
};

static PR_DRAFT: Icon = Icon {
    name: "sidebar-pr-draft",
    view: 16.0,
    body: r#"<circle cx="4" cy="12" r="1.5" stroke="currentColor"/><path d="M4.23 10.44V9.19M4.23 5.44V6.69M11.75 3.25V4.15M11.75 10.44V9.54M11.75 5.95V7.74" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4" cy="4" r="1.5" stroke="currentColor"/><circle cx="12" cy="12" r="1.5" stroke="currentColor"/>"#,
};

static PR_MERGED: Icon = Icon {
    name: "sidebar-pr-merged",
    view: 16.0,
    body: r#"<circle cx="4" cy="12" r="1.5" stroke="currentColor"/><path d="M4.23 10.44V5.44M4.23 6.5C4.82 7.33 6.9 9 10.5 9" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4" cy="4" r="1.5" stroke="currentColor"/><circle cx="12" cy="9" r="1.5" stroke="currentColor"/>"#,
};

static PR_CLOSED: Icon = Icon {
    name: "sidebar-pr-closed",
    view: 16.0,
    body: r#"<circle cx="4" cy="12" r="1.5" stroke="currentColor"/><path d="M4.23 10.44V5.44M11.75 8.5V10.44" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.5 2.5L11.5 4.5M11.5 4.5L9.5 6.5M11.5 4.5L13.5 6.5M11.5 4.5L9.5 2.5" stroke="currentColor" stroke-linecap="round"/><circle cx="4" cy="4" r="1.5" stroke="currentColor"/><circle cx="12" cy="12" r="1.5" stroke="currentColor"/>"#,
};

const COUNT_FONT: TextStyle = TextStyle::new(11.0, 500.0).lh(14.0);

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct PrBadge {
    pub count: usize,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub icon: String,
}

#[derive(Default)]
struct Cache {
    raw: Option<Arc<str>>,
    map: HashMap<String, PrBadge>,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::default();
}

/// Cache-invalidation stamp for sidebar regions: changes whenever the pr-tracker badges store updates.
pub(crate) fn version() -> usize {
    crate::plugin_host::bridge::stores::text("pr-tracker", "plugin.pr-tracker", "badges")
        .map_or(0, |raw| Arc::as_ptr(&raw).cast::<u8>() as usize)
}

pub(crate) fn lookup(session_id: &str) -> Option<PrBadge> {
    let raw = crate::plugin_host::bridge::stores::text("pr-tracker", "plugin.pr-tracker", "badges")?;
    CACHE.with_borrow_mut(|c| {
        let same = c.raw.as_ref().is_some_and(|prev| Arc::ptr_eq(prev, &raw));
        if !same {
            c.map = serde_json::from_str::<HashMap<String, PrBadge>>(&raw).unwrap_or_default();
            c.raw = Some(raw);
        }
        c.map.get(session_id).cloned()
    })
}

fn glyph_and_color(p: &Pal, b: &PrBadge) -> (&'static Icon, Color) {
    let ic = match b.icon.as_str() {
        "pr-draft" => &PR_DRAFT,
        "pr-merged" => &PR_MERGED,
        "pr-closed" => &PR_CLOSED,
        _ => &PR_OPEN,
    };
    let col = match b.kind.as_str() {
        "needs_action" | "checks_failed" | "closed" => p.danger,
        "needs_review" => p.warning,
        "ready" | "approved" | "open" => p.success,
        "merged" => p.accent,
        _ => p.icon_muted,
    };
    (ic, col)
}

/// Inline compact PR icon + count pill for sidebar session rows.
pub(crate) fn badge(p: &Pal, session_id: &str) -> Option<El> {
    let b = lookup(session_id)?;
    if b.count == 0 {
        return None;
    }
    let (ic, col) = glyph_and_color(p, &b);
    Some(
        row()
            .key("pr-badge")
            .h(18.0)
            .px(4.0)
            .gap(3.0)
            .center_y()
            .radius(4.0)
            .a11y_hidden()
            .child(icon(ic, 12.0).color(col))
            .child(text(b.count.to_string()).font(COUNT_FONT).color(col)),
    )
}

/// Trailing pinned PR badge for vertical `TabStrip` rows (`tab_strip.rs`).
pub(crate) fn attach_vertical(
    slot: El,
    p: &Pal,
    session_id: &str,
    muted: bool,
    has_status: bool,
    active_pill: bool,
    marked: bool,
) -> El {
    let Some(pill) = badge(p, session_id) else {
        return slot;
    };
    let muted_pad = if muted { 20.0 } else { 0.0 };
    let end = muted_pad + 26.0;
    let overlay = if active_pill {
        Some(p.pressed)
    } else if marked {
        Some(p.hover)
    } else {
        None
    };
    let hidden = |e: El| e.transition(rune::Transition::none()).motion_intent(rune::MotionIntent::CUT);
    let mut chip = row()
        .key("tab-pr-badge")
        .h(20.0)
        .px(4.0)
        .center_y()
        .fill(p.bg_deep)
        .a11y_hidden();
    chip = match overlay {
        Some(over) => chip.child(el().key("ground").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(over)),
        None => chip.child(hidden(el().key("ground-hover").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(p.hover).group_opacity(0.0, 1.0))),
    };
    chip = chip.child(pill);
    let mut slot = slot.child(
        row()
            .key("tab-pr-badge-wrap")
            .pin(None, Some(0.0), Some(end), Some(0.0))
            .center_y()
            .a11y_hidden()
            .child(chip),
    );
    if !active_pill && !has_status && !session_view::style::hover_none() {
        let mut tail = el().key("tab-pr-tail").size(20.0, 20.0).fill(p.bg_deep).a11y_hidden();
        if marked {
            tail = tail.child(el().key("ground").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(p.hover));
        }
        slot = slot.child(
            row()
                .key("tab-pr-tail-wrap")
                .pin(None, Some(0.0), Some(muted_pad + 4.0), Some(0.0))
                .center_y()
                .a11y_hidden()
                .child(hidden(tail.group_opacity(1.0, 0.0))),
        );
    }
    slot
}