use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use ardia_engine::EngineEvent;
use ardia_state::TabId;
use serde_json::{Value, json};

use crate::coordinator::AppCoordinator;
use crate::mine_kit::asset;

fn built_in() -> String {
    [
        asset!("video/presets.js"),
        asset!("audio/eq-logic.js"),
        asset!("audio/eq.js"),
        asset!("video/enhance.js"),
        asset!("video/hud.js"),
        asset!("video/keepawake.js"),
    ]
    .join("\n;")
}

const FILE: &str = "mine-video.json";
const OPEN_SOUND: &str =
    r#"document.dispatchEvent(new CustomEvent("cubit-sound-panel")); post("result", "true")"#;
const OPEN_PANEL: &str =
    r#"document.dispatchEvent(new CustomEvent("cubit-video-panel")); post("result", "true")"#;

const READ_OUTBOX: &str = r#"let waiting = "";
try { waiting = localStorage.getItem("cubit-video-global") || ""; } catch (_) {}
post("result", JSON.stringify({ open: Boolean(document.querySelector("[data-cubit-video-panel]")), waiting }));"#;
const MAX_OUTBOX: usize = 64 * 1024;

struct Loaded {
    path: PathBuf,
    all: Value,
    script: String,
}

static LOADED: Mutex<Option<Loaded>> = Mutex::new(None);

fn short_text(value: &Value, limit: usize) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.chars().count() <= limit)
        .map(str::to_owned)
}

fn sites_list(value: &Value) -> Value {
    let list: Vec<String> = value
        .as_array()
        .map(|items| items.iter().filter_map(|item| short_text(item, 253)).take(500).collect())
        .unwrap_or_default();
    json!(list)
}

fn slot(value: &Value) -> Value {
    let (Some(name), Some(Value::Object(values))) =
        (short_text(&value["name"], 40), value.get("values"))
    else {
        return Value::Null;
    };
    let values: serde_json::Map<String, Value> = values
        .iter()
        .filter(|(key, _)| key.len() <= 20)
        .filter_map(|(key, number)| {
            let number = number.as_f64().filter(|n| n.is_finite())?.clamp(-2.0, 2.0);
            Some((key.clone(), json!(number)))
        })
        .take(20)
        .collect();
    json!({ "name": name, "values": values })
}

fn shared(given: &Value) -> Value {
    let slots: Vec<Value> = (0..5)
        .map(|i| given["slots"].get(i).map_or(Value::Null, slot))
        .collect();
    let sites: serde_json::Map<String, Value> = given["sites"]
        .as_object()
        .map(|sites| {
            sites
                .iter()
                .filter(|(site, _)| !site.is_empty() && site.len() <= 253)
                .filter_map(|(site, name)| Some((site.clone(), json!(short_text(name, 40)?))))
                .take(500)
                .collect()
        })
        .unwrap_or_default();
    json!({
        "rev": given["rev"].as_f64().filter(|rev| rev.is_finite() && *rev >= 0.0).unwrap_or(0.0),
        "slots": slots,
        "sites": sites,
        "never": sites_list(&given["never"]),
        "only": sites_list(&given["only"]),
    })
}

fn defaults(saved: Option<&[u8]>) -> Value {
    let mut all = json!({ "enabled": true, "sharpness": 0.3, "saturation": 1, "contrast": 1, "upscale": true });
    let given = saved.and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok());
    if let Some(Value::Object(given)) = &given {
        for (key, value) in given {
            if all.get(key).is_some_and(|known| {
                known.is_boolean() == value.is_boolean() && known.is_number() == value.is_number()
            }) {
                all[key] = value.clone();
            }
        }
    }
    let presets = shared(given.as_ref().unwrap_or(&Value::Null));
    if let (Value::Object(all), Value::Object(presets)) = (&mut all, presets) {
        all.extend(presets);
    }
    all
}

fn newer(all: &Value, waiting: &str) -> Option<Value> {
    if waiting.len() > MAX_OUTBOX {
        return None;
    }
    let given: Value = serde_json::from_str(waiting).ok()?;
    let presets = shared(&given);
    let known = all["rev"].as_f64().unwrap_or(0.0);
    let rev = presets["rev"].as_f64()?;
    let latest = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |now| now.as_millis() as f64 + 86_400_000.0);
    if rev <= known || rev > latest {
        return None;
    }
    let mut next = all.clone();
    if let (Value::Object(next), Value::Object(presets)) = (&mut next, presets) {
        next.extend(presets);
    }
    Some(next)
}

fn with_defaults(defaults: &Value) -> String {
    format!("window.__cubitVideoDefaults = {defaults};\n{}", built_in())
}

fn write(path: &Path, all: &Value) {
    let written = serde_json::to_vec_pretty(all)
        .map_err(std::io::Error::other)
        .and_then(|bytes| crate::mine_kit::write_atomic(path, &bytes));
    if let Err(problem) = written {
        log::warn!("the video settings weren't written: {problem}");
    }
}

pub fn load(data_dir: &Path) {
    let path = data_dir.join(FILE);
    let saved = std::fs::read(&path).ok();
    let all = defaults(saved.as_deref());
    if saved.is_none() {
        write(&path, &all);
    }
    let script = with_defaults(&all);
    *LOADED.lock().unwrap() = Some(Loaded { path, all, script });
}

pub fn script() -> String {
    LOADED
        .lock()
        .unwrap()
        .as_ref()
        .map_or_else(built_in, |loaded| loaded.script.clone())
}

fn take_outbox(answer: Option<Value>) -> bool {
    let Some(answer) = answer
        .as_ref()
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
    else {
        return false;
    };
    if let Some(waiting) = answer["waiting"].as_str().filter(|w| !w.is_empty()) {
        let mut loaded = LOADED.lock().unwrap();
        if let Some(loaded) = loaded.as_mut()
            && let Some(next) = newer(&loaded.all, waiting)
        {
            write(&loaded.path, &next);
            loaded.script = with_defaults(&next);
            loaded.all = next;
        }
    }
    answer["open"].as_bool().unwrap_or(false)
}

fn web(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

impl AppCoordinator {
    pub(crate) fn mine_sound_panel(&self, tab: &TabId) {
        let reply = self.evaluate_page_within(tab, OPEN_SOUND, Duration::from_secs(5));
        self.spawn(async move {
            reply.await;
        });
    }

    pub(crate) fn mine_video_panel(&self, tab: &TabId) {
        let reply = self.evaluate_page_within(tab, OPEN_PANEL, Duration::from_secs(5));
        let me = self.weak();
        let tab = tab.clone();
        self.spawn(async move {
            reply.await;
            loop {
                if crate::counted::sleep_under("mine-video", Duration::from_millis(1500))
                    .await
                    .is_err()
                {
                    return;
                }
                let Some(read) = me
                    .upgrade()
                    .map(|me| me.evaluate_page_within(&tab, READ_OUTBOX, Duration::from_secs(2)))
                else {
                    return;
                };
                if !take_outbox(read.await) {
                    return;
                }
            }
        });
    }

    pub(crate) fn mine_video_event(&self, event: &EngineEvent) {
        let EngineEvent::LoadingChanged {
            tab,
            loading: false,
        } = event
        else {
            return;
        };
        let Some(state_tab) = self.state_tab(*tab) else {
            return;
        };
        let shown = self.store.snapshot();
        if !shown.tab(state_tab.as_str()).is_some_and(|t| web(&t.url)) {
            return;
        }
        let Some(engine) = self.engine() else {
            return;
        };
        let engine_tab = *tab;
        let read = self.evaluate_page_within(&state_tab, READ_OUTBOX, Duration::from_secs(2));
        self.spawn(async move {
            take_outbox(read.await);
            crate::reader::evaluate_in_world(engine.as_ref(), engine_tab, None, &script()).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_video_settings_keep_only_known_values_of_the_right_kind() {
        let given = br#"{"enabled": false, "sharpness": 0.7, "contrast": "high", "extra": 1}"#;
        let all = defaults(Some(given));
        assert_eq!(
            all,
            json!({ "enabled": false, "sharpness": 0.7, "saturation": 1, "contrast": 1, "upscale": true,
                "rev": 0.0, "slots": [null, null, null, null, null], "sites": {}, "never": [], "only": [] })
        );
        assert!(with_defaults(&all).starts_with("window.__cubitVideoDefaults = {"));
        assert_eq!(defaults(Some(b"junk"))["enabled"], true);
        assert!(OPEN_PANEL.contains(r#"post("result", "#));
        assert!(crate::page_script::posts_its_result(OPEN_SOUND));
        assert!(crate::page_script::posts_its_result(READ_OUTBOX));
        assert!(crate::page_script::posts_only_strings(READ_OUTBOX));

        let long = "x".repeat(300);
        let waiting = json!({
            "rev": 5,
            "slots": [{ "name": "Anime", "values": { "sharpness": 9, "dim": "a" } }, { "name": "" }, 7],
            "sites": { "youtube.com": "slot:0", "bad.com": long },
            "never": ["example.com", long, 3],
            "only": "nope"
        })
        .to_string();
        let next = newer(&all, &waiting).expect("a newer outbox is taken");
        assert_eq!(next["slots"][0], json!({ "name": "Anime", "values": { "sharpness": 2.0 } }));
        assert_eq!(next["slots"][1], Value::Null);
        assert_eq!(next["sites"], json!({ "youtube.com": "slot:0" }));
        assert_eq!((next["never"].clone(), next["only"].clone()), (json!(["example.com"]), json!([])));
        assert_eq!(next["enabled"], false);
        assert!(newer(&next, &waiting).is_none());
        assert!(newer(&all, &"x".repeat(MAX_OUTBOX + 1)).is_none());
        assert!(newer(&all, &json!({ "rev": 9e15 }).to_string()).is_none());
        let reloaded = defaults(Some(&serde_json::to_vec(&next).unwrap()));
        assert_eq!(reloaded, next);
    }
}
