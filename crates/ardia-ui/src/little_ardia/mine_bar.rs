use std::time::{Duration, Instant};

use ardia_state::BrowserState;
use ardia_state::air_traffic::LinkCondition;
use gpui::{Context, IntoElement, MouseButton, div, prelude::*};

use super::LittleArdiaWindowView;
use crate::primitives::tokens::{Curve, Tween};
use crate::scale::px;
use crate::window::layout::Rect;

pub const STRIP: f32 = 6.0;
const SLIDE: Duration = Duration::from_millis(180);
const LINGER: Duration = Duration::from_millis(350);
const APP_RULE: &str = "cubit-app-";

pub struct HoverBar {
    on_bar: bool,
    on_strip: bool,
    slide: Tween,
    linger: Option<gpui::Task<()>>,
}

impl Default for HoverBar {
    fn default() -> Self {
        HoverBar {
            on_bar: false,
            on_strip: false,
            slide: Tween::at(0.0),
            linger: None,
        }
    }
}

impl HoverBar {
    pub fn shown(&mut self, held: bool, still: bool, now: Instant) -> f32 {
        let to = if held || self.on_bar || self.on_strip || self.linger.is_some() {
            1.0
        } else {
            0.0
        };
        if still {
            self.slide = Tween::at(to);
        } else if self.slide.to != to {
            self.slide.retarget(to, SLIDE, Curve::Enter, now);
        }
        self.slide.value(now)
    }

    pub fn moving(&self, now: Instant) -> bool {
        self.slide.running(now)
    }
}

pub fn is_app_window(state: &BrowserState, url: &str) -> bool {
    if cfg!(test) {
        return false;
    }
    opened_as_app(state, url)
}

fn opened_as_app(state: &BrowserState, url: &str) -> bool {
    let host = ardia_state::omnibox::url::host_of(url);
    !host.is_empty()
        && state.air_traffic.rules.iter().any(|rule| {
            rule.enabled
                && rule.id.as_str().starts_with(APP_RULE)
                && matches!(&rule.when, LinkCondition::Site(site)
                    if host == *site || host.ends_with(&format!(".{site}")))
        })
}

pub fn full_card(card: Rect, height: f32) -> Rect {
    let bottom = card.bottom().min(height);
    let top = card.x.max(STRIP);
    Rect::new(card.x, top, card.w, (bottom - top).max(0.0))
}

impl LittleArdiaWindowView {
    fn hover_bar(&mut self, over: bool, strip: bool, cx: &mut Context<Self>) {
        let bar = &mut self.mine_bar;
        if strip {
            bar.on_strip = over;
        } else {
            bar.on_bar = over;
        }
        bar.linger = (!bar.on_bar && !bar.on_strip).then(|| {
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(LINGER).await;
                this.update(cx, |view, cx| {
                    view.mine_bar.linger = None;
                    cx.notify();
                })
                .ok();
            })
        });
        cx.notify();
    }

    pub(super) fn mine_hover_strip(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        div()
            .id("mine-app-bar-strip")
            .debug_selector(|| "mine-app-bar-strip".into())
            .absolute()
            .top_0()
            .left_0()
            .w_full()
            .h(px(STRIP))
            .on_mouse_down(MouseButton::Left, |event, window, _| {
                crate::sidebar::header::titlebar_press(event, window)
            })
            .on_hover(cx.listener(|view, over: &bool, _, cx| view.hover_bar(*over, true, cx)))
    }

    pub(super) fn mine_hover_bar(
        &self,
        bar: impl IntoElement,
        shown: f32,
        fill: gpui::Hsla,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        let height = super::LITTLE_ARDIA_BAR_HEIGHT;
        div()
            .id("mine-app-bar")
            .debug_selector(|| "mine-app-bar".into())
            .absolute()
            .left_0()
            .top(px(-height * (1.0 - shown)))
            .w_full()
            .h(px(height))
            .occlude()
            .bg(fill)
            .child(crate::content::web_slot::page_cover())
            .child(bar)
            .on_hover(cx.listener(|view, over: &bool, _, cx| view.hover_bar(*over, false, cx)))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ardia_state::air_traffic::{OpenAs, Rule, Target};
    use ardia_state::ids::RuleId;

    #[test]
    fn mine_only_sites_opened_as_apps_get_the_hover_bar() {
        let mut state = BrowserState::default();
        let rule = |id: &str, site: &str| Rule {
            id: RuleId::new(id),
            enabled: true,
            from: None,
            when: LinkCondition::Site(site.to_owned()),
            target: Target {
                profile_id: None,
                open: OpenAs::LittleArdia,
                group_key: None,
            },
        };
        state.air_traffic = ardia_state::air_traffic::AirTrafficConfig {
            rules: vec![rule("cubit-app-notion.so", "notion.so"), rule("mine", "example.com")],
            ..Default::default()
        }
        .into();
        assert!(opened_as_app(&state, "https://www.notion.so/page"));
        assert!(opened_as_app(&state, "https://a.notion.so/"));
        assert!(!opened_as_app(&state, "https://example.com/"));
        assert!(!opened_as_app(&state, "https://notnotion.so/") && !opened_as_app(&state, ""));
    }

    #[test]
    fn mine_the_bar_slides_in_while_held_and_out_after() {
        let start = Instant::now();
        let mut bar = HoverBar::default();
        assert_eq!(bar.shown(false, false, start), 0.0);
        bar.on_strip = true;
        bar.shown(false, false, start);
        assert!(bar.moving(start + Duration::from_millis(60)));
        assert_eq!(bar.shown(false, false, start + SLIDE), 1.0);
        bar.on_strip = false;
        assert_eq!(bar.shown(true, false, start + SLIDE), 1.0, "an open menu holds it");
        bar.shown(false, false, start + SLIDE);
        assert_eq!(bar.shown(false, false, start + SLIDE * 2), 0.0);
        bar.on_bar = true;
        assert_eq!(bar.shown(false, true, start + SLIDE * 2), 1.0, "no slide with reduced motion");
        let card = full_card(Rect::new(0.0, 38.0, 900.0, 602.0), 640.0);
        assert_eq!((card.y, card.h), (6.0, 634.0));
    }
}
