use std::cell::RefCell;
use std::collections::HashMap;

use ardia_state::{Action, TabId, WindowId};
use gpui::{
    AnyElement, App, Bounds, Hsla, IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, Pixels, Point, Styled, Window, canvas, point,
};

use crate::msg::{Emit, Msg};
use crate::window::chrome::Chrome;

pub const MINE_MARQUEE: bool = !cfg!(test);
const START_SLOP: f32 = 4.0;

#[derive(Default)]
struct Band {
    rows: Vec<(TabId, Bounds<Pixels>)>,
    start: Option<Point<Pixels>>,
    now: Option<Point<Pixels>>,
    live: bool,
    picked: Vec<TabId>,
}

thread_local! {
    static BANDS: RefCell<HashMap<String, Band>> = RefCell::new(HashMap::new());
}

fn with<R>(window: &str, f: impl FnOnce(&mut Band) -> R) -> R {
    BANDS.with(|bands| f(bands.borrow_mut().entry(window.to_owned()).or_default()))
}

pub fn row_probe(window: &str, tab: &TabId) -> AnyElement {
    let key = window.to_owned();
    let tab = tab.clone();
    canvas(
        move |bounds, _, _| {
            with(&key, |band| {
                band.rows.retain(|(id, _)| id != &tab);
                band.rows.push((tab.clone(), bounds));
            })
        },
        |_, _, _, _| {},
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

pub fn rect_of(a: Point<Pixels>, b: Point<Pixels>) -> Bounds<Pixels> {
    Bounds::from_corners(
        point(a.x.min(b.x), a.y.min(b.y)),
        point(a.x.max(b.x), a.y.max(b.y)),
    )
}

pub fn rows_in(rows: &[(TabId, Bounds<Pixels>)], rect: Bounds<Pixels>) -> Vec<TabId> {
    let mut hit: Vec<&(TabId, Bounds<Pixels>)> =
        rows.iter().filter(|(_, row)| row.intersects(&rect)).collect();
    hit.sort_by(|a, b| a.1.origin.y.partial_cmp(&b.1.origin.y).unwrap_or(std::cmp::Ordering::Equal));
    hit.into_iter().map(|(id, _)| id.clone()).collect()
}

pub fn starts_band(rows: &[(TabId, Bounds<Pixels>)], area: Bounds<Pixels>, at: Point<Pixels>) -> bool {
    let Some(first_top) = rows.iter().map(|(_, row)| row.origin.y).reduce(|a, b| a.min(b)) else {
        return area.contains(&at);
    };
    area.contains(&at) && at.y >= first_top && !rows.iter().any(|(_, row)| row.contains(&at))
}

fn select(emit: &Emit, window_id: &WindowId, tabs: Vec<TabId>, window: &mut Window, cx: &mut App) {
    emit.send(
        Msg::Store(Action::SelectTabs {
            window: window_id.clone(),
            tabs,
        }),
        window,
        cx,
    );
}

pub fn layer(c: &Chrome) -> AnyElement {
    let key = c.window.id.as_str().to_owned();
    let window_id = c.window.id.clone();
    let emit = c.emit.clone();
    let fill: Hsla = c.p.accent.opacity(0.14);
    let edge: Hsla = c.p.accent.opacity(0.7);
    with(&key, |band| {
        if !band.live {
            band.rows.clear();
        }
    });
    canvas(
        |_, _, _| (),
        move |area, _, window, _| {
            let shown = with(&key, |band| match (band.live, band.start, band.now) {
                (true, Some(a), Some(b)) => Some(rect_of(a, b).intersect(&area)),
                _ => None,
            });
            if let Some(rect) = shown {
                window.paint_quad(gpui::quad(
                    rect,
                    gpui::px(4.),
                    fill,
                    gpui::px(1.),
                    edge,
                    gpui::BorderStyle::Solid,
                ));
            }
            {
                let key = key.clone();
                window.on_mouse_event(move |event: &MouseDownEvent, phase, _, cx| {
                    if !phase.bubble() || event.button != MouseButton::Left || cx.has_active_drag() {
                        return;
                    }
                    let plain = !event.modifiers.modified();
                    with(&key, |band| {
                        band.live = false;
                        band.picked.clear();
                        band.start = (plain && event.click_count == 1 && starts_band(&band.rows, area, event.position))
                            .then_some(event.position);
                        band.now = band.start;
                    });
                });
            }
            {
                let key = key.clone();
                let emit = emit.clone();
                let window_id = window_id.clone();
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
                    if !phase.bubble() {
                        return;
                    }
                    if event.pressed_button != Some(MouseButton::Left) || cx.has_active_drag() {
                        with(&key, |band| {
                            band.start = None;
                            band.live = false;
                        });
                        return;
                    }
                    let picked = with(&key, |band| {
                        let start = band.start?;
                        band.now = Some(event.position);
                        let moved = (event.position - start).magnitude() > START_SLOP as f64;
                        if !band.live && !moved {
                            return None;
                        }
                        band.live = true;
                        let picked = rows_in(&band.rows, rect_of(start, event.position));
                        (picked != band.picked).then(|| {
                            band.picked = picked.clone();
                            picked
                        })
                    });
                    let live = with(&key, |band| band.live);
                    if let Some(picked) = picked {
                        select(&emit, &window_id, picked, window, cx);
                    }
                    if live {
                        window.refresh();
                    }
                });
            }
            {
                let key = key.clone();
                let emit = emit.clone();
                let window_id = window_id.clone();
                window.on_mouse_event(move |event: &MouseUpEvent, phase, window, cx| {
                    if !phase.bubble() || event.button != MouseButton::Left {
                        return;
                    }
                    let (was_live, empty_click) = with(&key, |band| {
                        let was = band.live;
                        let empty_click = !was && band.start.is_some();
                        band.start = None;
                        band.now = None;
                        band.live = false;
                        (was, empty_click)
                    });
                    if empty_click {
                        select(&emit, &window_id, Vec::new(), window, cx);
                    }
                    if was_live {
                        window.refresh();
                    }
                });
            }
        },
    )
    .absolute()
    .inset_0()
    .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{px, size};

    fn row(id: &str, top: f32) -> (TabId, Bounds<Pixels>) {
        (TabId::new(id), Bounds::new(point(px(10.), px(top)), size(px(200.), px(30.))))
    }

    #[test]
    fn mine_a_drag_from_empty_sidebar_space_selects_the_rows_it_crosses() {
        let rows = vec![row("a", 100.), row("b", 130.), row("c", 160.), row("d", 190.)];
        let area = Bounds::new(point(px(0.), px(0.)), size(px(240.), px(600.)));
        assert!(starts_band(&rows, area, point(px(100.), px(400.))));
        assert!(!starts_band(&rows, area, point(px(100.), px(140.))));
        assert!(!starts_band(&rows, area, point(px(100.), px(50.))));
        let picked = rows_in(&rows, rect_of(point(px(100.), px(400.)), point(px(50.), px(150.))));
        assert_eq!(picked, vec![TabId::new("b"), TabId::new("c"), TabId::new("d")]);
    }
}
