use std::sync::Arc;

use crate::primitives::a11y::Accessible;
use crate::scale::px;
use ardia_state::{TabId, WindowId};
use ardia_theme::layout::panel;
use gpui::{
    AnyElement, App, ElementId, FontWeight, IntoElement, MouseButton, ParentElement, RenderOnce,
    SharedString, Styled, Window, div, prelude::*,
};
use serde::{Deserialize, Serialize};

use super::history_model::host_label;
use super::links::{OpenMode, open_url};
use super::shell::{PAGE_WIDTH, empty_state, page_frame_with, page_header, search_field};
use crate::host::UiHost;
use crate::look::Palette;
use crate::primitives::icons::{Icon, icon};
use crate::window::chrome::Chrome;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LibraryItem {
    pub url: String,
    pub title: String,
    pub kind: String,
    pub saved_ms: i64,
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub cite: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlights: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Filter {
    All,
    Videos,
    Papers,
    Pages,
    Unread,
}

const FILTERS: [(Filter, &str); 5] = [
    (Filter::All, "All"),
    (Filter::Videos, "Videos"),
    (Filter::Papers, "Papers"),
    (Filter::Pages, "Pages"),
    (Filter::Unread, "Unread"),
];

const ROW_HEIGHT: f32 = 52.0;
const ROW_INSET_X: f32 = 16.0;
const ROW_PAD_X: f32 = 12.0;
const DAY_HEADER: f32 = 36.0;
const DAY_MS: i64 = 86_400_000;

pub fn shown(items: &[LibraryItem], filter: Filter, query: &str) -> Vec<LibraryItem> {
    let query = query.trim().to_lowercase();
    let mut kept: Vec<LibraryItem> = items
        .iter()
        .filter(|item| match filter {
            Filter::All => true,
            Filter::Videos => item.kind == "video",
            Filter::Papers => item.kind == "paper",
            Filter::Pages => item.kind == "page",
            Filter::Unread => !item.read,
        })
        .filter(|item| {
            query.is_empty()
                || item.title.to_lowercase().contains(&query)
                || item.url.to_lowercase().contains(&query)
                || item.note.to_lowercase().contains(&query)
                || item.highlights.iter().any(|h| h.to_lowercase().contains(&query))
        })
        .cloned()
        .collect();
    kept.sort_by(|a, b| b.saved_ms.cmp(&a.saved_ms));
    kept
}

pub fn day_label(saved_ms: i64, today_start_ms: i64) -> &'static str {
    if saved_ms >= today_start_ms {
        "Today"
    } else if saved_ms >= today_start_ms - DAY_MS {
        "Yesterday"
    } else if saved_ms >= today_start_ms - 6 * DAY_MS {
        "This Week"
    } else if saved_ms >= today_start_ms - 30 * DAY_MS {
        "This Month"
    } else {
        "Earlier"
    }
}

fn today_start_ms(now_ms: i64) -> i64 {
    super::history_model::day_start(now_ms)
}

fn kind_icon(kind: &str) -> Icon {
    match kind {
        "video" => Icon::PlayTv,
        "paper" => Icon::Doc,
        _ => Icon::Globe,
    }
}

#[derive(IntoElement)]
pub struct LibraryPage {
    tab: TabId,
    window: WindowId,
    host: Arc<dyn UiHost>,
    p: Palette,
}

impl LibraryPage {
    pub fn new(c: &Chrome, tab: &ardia_state::tabs::Tab) -> Self {
        LibraryPage {
            tab: tab.id.clone(),
            window: tab.window_id.clone(),
            host: Arc::clone(c.host),
            p: *c.p,
        }
    }
}

impl RenderOnce for LibraryPage {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let p = self.p;
        let search = search_field(
            format!("library-search:{}", self.tab),
            "Search Library",
            "",
            &p,
            window,
            cx,
        );
        let filter = window.use_keyed_state(
            ElementId::Name(SharedString::from(format!("library-filter:{}", self.tab))),
            cx,
            |_, _| Filter::All,
        );
        let query = search.read(cx).text().to_owned();
        let current = *filter.read(cx);
        let items = shown(&self.host.library_items(), current, &query);
        let chips = div()
            .flex()
            .items_center()
            .gap(px(4.))
            .children(FILTERS.iter().map(|&(choice, title)| {
                let filter = filter.clone();
                let on = choice == current;
                div()
                    .id(SharedString::from(format!("library-filter-{title}")))
                    .debug_selector(move || format!("library-filter-{title}"))
                    .a11y_button(title)
                    .px(px(8.))
                    .h(px(22.))
                    .flex()
                    .items_center()
                    .rounded(px(6.))
                    .text_size(px(crate::primitives::tokens::type_size::small()))
                    .when(on, |this| this.bg(p.accent).text_color(gpui::white()))
                    .when(!on, |this| {
                        this.text_color(p.text_secondary)
                            .hover(move |style| style.bg(p.row_hover))
                    })
                    .on_click(move |_, _, cx| {
                        filter.update(cx, |filter, cx| {
                            *filter = choice;
                            cx.notify();
                        })
                    })
                    .child(title)
            }));
        let header = page_header(
            "Library",
            Some(div().w_full().child(search.clone()).into_any_element()),
            Some(chips.into_any_element()),
            &p,
        );
        let body = if items.is_empty() {
            empty_state(
                Icon::Books,
                if query.is_empty() && current == Filter::All {
                    "Save videos, papers and pages for later with ⌃⌘S"
                } else {
                    "Nothing matches"
                },
                &p,
            )
        } else {
            let today = today_start_ms(ardia_state::store::now_ms() as i64);
            let mut rows: Vec<AnyElement> = Vec::new();
            let mut at = 0;
            while at < items.len() {
                let label = day_label(items[at].saved_ms, today);
                let end = items[at..]
                    .iter()
                    .position(|item| day_label(item.saved_ms, today) != label)
                    .map_or(items.len(), |n| at + n);
                rows.push(day_header(label, &p));
                for (index, item) in items[at..end].iter().enumerate() {
                    rows.push(self.row(item, at + index, index == 0, at + index + 1 == end));
                }
                at = end;
            }
            div()
                .id("library-list")
                .size_full()
                .overflow_y_scroll()
                .pb(px(40.))
                .children(rows)
                .into_any_element()
        };
        page_frame_with("library-page", header, body, None)
    }
}

fn day_header(label: &'static str, p: &Palette) -> AnyElement {
    div()
        .w_full()
        .flex()
        .justify_center()
        .child(
            div()
                .w(px(PAGE_WIDTH))
                .max_w_full()
                .h(px(DAY_HEADER))
                .px(px(32.))
                .pb(px(8.))
                .flex()
                .flex_col()
                .justify_end()
                .text_size(px(crate::primitives::tokens::type_size::small()))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(p.text_secondary)
                .child(label),
        )
        .into_any_element()
}

impl LibraryPage {
    fn row(&self, item: &LibraryItem, at: usize, first: bool, last: bool) -> AnyElement {
        let p = self.p;
        let radius = panel::RADIUS;
        let title = if item.title.trim().is_empty() {
            item.url.clone()
        } else {
            item.title.clone()
        };
        let (host, window, tab, url) = (
            Arc::clone(&self.host),
            self.window.clone(),
            self.tab.clone(),
            item.url.clone(),
        );
        let open = move |background: bool| {
            host.library_mark_read(url.clone());
            open_url(
                &host,
                &window,
                &tab,
                &url,
                if background {
                    OpenMode::Background
                } else {
                    OpenMode::Foreground
                },
            );
        };
        let open_middle = open.clone();
        let remove_host = Arc::clone(&self.host);
        let remove_url = item.url.clone();
        let cite_host = Arc::clone(&self.host);
        let cite_url = item.url.clone();
        let small = px(crate::primitives::tokens::type_size::small());
        let button = |id: &str, label: &'static str| {
            div()
                .id(SharedString::from(format!("{id}-{at}")))
                .debug_selector({
                    let id = format!("{id}-{at}");
                    move || id
                })
                .a11y_button(label)
                .flex_none()
                .px(px(8.))
                .h(px(22.))
                .flex()
                .items_center()
                .rounded(px(6.))
                .text_size(small)
                .text_color(p.text_secondary)
                .hover(move |style| style.bg(p.row_hover).text_color(p.text))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        };
        div()
            .w_full()
            .flex()
            .justify_center()
            .child(
                div()
                    .w(px(PAGE_WIDTH))
                    .max_w_full()
                    .h(px(ROW_HEIGHT))
                    .px(px(ROW_INSET_X))
                    .relative()
                    .child(
                        div()
                            .id(("library-row", at))
                            .debug_selector(move || format!("library-row-{at}"))
                            .size_full()
                            .flex()
                            .items_center()
                            .gap(px(12.))
                            .px(px(ROW_PAD_X))
                            .bg(p.group_box)
                            .hover(move |style| style.bg(p.row_hover))
                            .cursor_pointer()
                            .when(first, |this| this.rounded_t(px(radius)))
                            .when(last, |this| this.rounded_b(px(radius)))
                            .on_click(move |event, _, _| {
                                let modifiers = event.modifiers();
                                open(crate::keybindings::primary_held(&modifiers));
                            })
                            .on_mouse_down(MouseButton::Middle, move |_, _, cx| {
                                cx.stop_propagation();
                                open_middle(true);
                            })
                            .child(
                                div()
                                    .flex_none()
                                    .size(px(6.))
                                    .rounded_full()
                                    .when(!item.read, |this| this.bg(p.accent)),
                            )
                            .child(icon(kind_icon(&item.kind), 16., p.text_secondary))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap(px(1.))
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(px(
                                                crate::primitives::tokens::type_size::body(),
                                            ))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(p.text)
                                            .child(SharedString::from(title)),
                                    )
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(small)
                                            .text_color(p.text_tertiary)
                                            .child(SharedString::from(match item.highlights.first() {
                                                Some(first) => format!(
                                                    "{} · {} highlight{} · \u{201C}{}\u{201D}",
                                                    host_label(&item.url),
                                                    item.highlights.len(),
                                                    if item.highlights.len() == 1 { "" } else { "s" },
                                                    first.chars().take(90).collect::<String>()
                                                ),
                                                None => host_label(&item.url),
                                            })),
                                    ),
                            )
                            .when(item.kind == "paper" && item.cite.is_some(), |this| {
                                this.child(
                                    button("library-cite", "Copy MLA")
                                        .on_click(move |_, _, cx| {
                                            cx.stop_propagation();
                                            cite_host.library_cite(cite_url.clone());
                                        })
                                        .child("Copy MLA"),
                                )
                            })
                            .child(
                                button("library-remove", "Remove")
                                    .on_click(move |_, _, cx| {
                                        cx.stop_propagation();
                                        remove_host.library_remove(remove_url.clone());
                                    })
                                    .child(icon(Icon::XMark, 11., p.text_tertiary)),
                            ),
                    )
                    .when(!last, |this| {
                        this.child(
                            div()
                                .absolute()
                                .left(px(ROW_INSET_X + ROW_PAD_X))
                                .right(px(ROW_INSET_X + ROW_PAD_X))
                                .bottom_0()
                                .h(px(1.))
                                .bg(p.divider),
                        )
                    }),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(url: &str, kind: &str, saved_ms: i64, read: bool) -> LibraryItem {
        LibraryItem {
            url: url.into(),
            title: format!("Title {url}"),
            kind: kind.into(),
            saved_ms,
            read,
            note: String::new(),
            cite: None,
            highlights: Vec::new(),
        }
    }

    #[test]
    fn mine_the_library_filters_searches_and_groups_by_day() {
        let items = vec![
            item("https://a.example/1", "page", 10, true),
            item("https://www.youtube.com/watch?v=x", "video", 30, false),
            item("https://arxiv.org/abs/1", "paper", 20, false),
        ];
        let urls = |list: Vec<LibraryItem>| list.into_iter().map(|i| i.url).collect::<Vec<_>>();
        assert_eq!(
            urls(shown(&items, Filter::All, "")),
            [
                "https://www.youtube.com/watch?v=x",
                "https://arxiv.org/abs/1",
                "https://a.example/1"
            ]
        );
        assert_eq!(
            urls(shown(&items, Filter::Papers, "")),
            ["https://arxiv.org/abs/1"]
        );
        assert_eq!(urls(shown(&items, Filter::Unread, "")).len(), 2);
        assert_eq!(urls(shown(&items, Filter::All, "YOUTUBE")).len(), 1);
        let today = 100 * DAY_MS;
        assert_eq!(day_label(today + 5, today), "Today");
        assert_eq!(day_label(today - 5, today), "Yesterday");
        assert_eq!(day_label(today - 3 * DAY_MS, today), "This Week");
        assert_eq!(day_label(today - 20 * DAY_MS, today), "This Month");
        assert_eq!(day_label(0, today), "Earlier");
        let start = today_start_ms(1_700_000_000_123);
        assert!(start <= 1_700_000_000_123 && 1_700_000_000_123 - start < DAY_MS);
    }
}
