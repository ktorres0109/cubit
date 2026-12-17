use std::collections::BTreeMap;
use std::sync::Arc;

use crate::primitives::a11y::Accessible;
use crate::scale::px;
use ardia_state::TabId;
use ardia_theme::layout::panel;
use gpui::{
    App, ElementId, FontWeight, IntoElement, ParentElement, RenderOnce, SharedString,
    Styled, Window, div, prelude::*,
};

use super::shell::{PAGE_WIDTH, empty_state, page_frame_with, page_header};
use crate::host::UiHost;
use crate::look::Palette;
use crate::primitives::icons::Icon;
use crate::window::chrome::Chrome;

pub type Days = BTreeMap<String, BTreeMap<String, u64>>;

const RANGES: [(usize, &str); 3] = [(1, "Today"), (7, "7 Days"), (30, "30 Days")];
const ROW_HEIGHT: f32 = 40.0;
const SHOWN_SITES: usize = 40;

pub fn totals(days: &Days, last: usize) -> Vec<(String, u64)> {
    let mut sum: BTreeMap<&str, u64> = BTreeMap::new();
    for sites in days.values().rev().take(last) {
        for (site, seconds) in sites {
            *sum.entry(site).or_default() += seconds;
        }
    }
    let mut list: Vec<(String, u64)> = sum.into_iter().map(|(s, n)| (s.to_owned(), n)).collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    list
}

pub fn duration(seconds: u64) -> String {
    let minutes = seconds / 60;
    match (minutes / 60, minutes % 60) {
        (0, 0) => "< 1m".to_owned(),
        (0, m) => format!("{m}m"),
        (h, 0) => format!("{h}h"),
        (h, m) => format!("{h}h {m}m"),
    }
}

#[derive(IntoElement)]
pub struct ScreenTimePage {
    tab: TabId,
    host: Arc<dyn UiHost>,
    p: Palette,
}

impl ScreenTimePage {
    pub fn new(c: &Chrome, tab: &ardia_state::tabs::Tab) -> Self {
        ScreenTimePage {
            tab: tab.id.clone(),
            host: Arc::clone(c.host),
            p: *c.p,
        }
    }
}

impl RenderOnce for ScreenTimePage {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let p = self.p;
        let range = window.use_keyed_state(
            ElementId::Name(SharedString::from(format!(
                "screen-time-range:{}",
                self.tab
            ))),
            cx,
            |_, _| 1usize,
        );
        let last = *range.read(cx);
        let list = totals(&self.host.screen_time(), last);
        let total: u64 = list.iter().map(|(_, s)| s).sum();
        let top = list.first().map_or(1, |(_, s)| (*s).max(1));
        let chips = div()
            .flex()
            .items_center()
            .gap(px(4.))
            .children(RANGES.iter().map(|&(days, title)| {
                let range = range.clone();
                let on = days == last;
                div()
                    .id(SharedString::from(format!("screen-time-{days}")))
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
                        range.update(cx, |range, cx| {
                            *range = days;
                            cx.notify();
                        })
                    })
                    .child(title)
            }));
        let header = page_header("Screen Time", None, Some(chips.into_any_element()), &p);
        let body = if list.is_empty() {
            empty_state(Icon::Clock, "Time on each site shows up here", &p)
        } else {
            let count = list.len().min(SHOWN_SITES);
            let rows =
                list.into_iter()
                    .take(SHOWN_SITES)
                    .enumerate()
                    .map(|(at, (site, seconds))| {
                        let share = seconds as f32 / top as f32;
                        div()
                            .h(px(ROW_HEIGHT))
                            .px(px(12.))
                            .flex()
                            .items_center()
                            .gap(px(12.))
                            .bg(p.group_box)
                            .when(at == 0, |this| this.rounded_t(px(panel::RADIUS)))
                            .when(at + 1 == count, |this| this.rounded_b(px(panel::RADIUS)))
                            .child(
                                div()
                                    .w(px(200.))
                                    .flex_none()
                                    .truncate()
                                    .text_size(px(crate::primitives::tokens::type_size::body()))
                                    .text_color(p.text)
                                    .child(SharedString::from(site)),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .h(px(6.))
                                    .rounded(px(3.))
                                    .bg(p.divider)
                                    .child(
                                        div()
                                            .h_full()
                                            .rounded(px(3.))
                                            .bg(p.accent)
                                            .w(gpui::relative(share.clamp(0.02, 1.0))),
                                    ),
                            )
                            .child(
                                div()
                                    .w(px(64.))
                                    .flex_none()
                                    .flex()
                                    .justify_end()
                                    .text_size(px(crate::primitives::tokens::type_size::small()))
                                    .text_color(p.text_secondary)
                                    .child(duration(seconds)),
                            )
                    });
            div()
                .id("screen-time-list")
                .size_full()
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .items_center()
                .pb(px(40.))
                .child(
                    div()
                        .w(px(PAGE_WIDTH))
                        .max_w_full()
                        .px(px(16.))
                        .flex()
                        .flex_col()
                        .child(
                            div()
                                .py(px(12.))
                                .px(px(16.))
                                .text_size(px(28.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(p.text)
                                .child(duration(total)),
                        )
                        .child(
                            div()
                                .px(px(16.))
                                .pb(px(12.))
                                .text_size(px(crate::primitives::tokens::type_size::small()))
                                .text_color(p.text_tertiary)
                                .child(
                                    "Only while you use Cubit; time an AI drives it is left out.",
                                ),
                        )
                        .children(rows),
                )
                .into_any_element()
        };
        page_frame_with("screen-time-page", header, body, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_screen_time_sums_the_chosen_days() {
        let mut days = Days::new();
        days.entry("2026-12-10".into())
            .or_default()
            .insert("a.com".into(), 600);
        days.entry("2026-12-11".into())
            .or_default()
            .insert("b.com".into(), 120);
        let today = days.entry("2026-12-12".into()).or_default();
        today.insert("a.com".into(), 3700);
        today.insert("c.com".into(), 30);
        assert_eq!(
            totals(&days, 1),
            [("a.com".to_owned(), 3700), ("c.com".to_owned(), 30)]
        );
        assert_eq!(totals(&days, 7)[0], ("a.com".to_owned(), 4300));
        assert_eq!(duration(30), "< 1m");
        assert_eq!(duration(3700), "1h 1m");
        assert_eq!(duration(7200), "2h");
    }
}
