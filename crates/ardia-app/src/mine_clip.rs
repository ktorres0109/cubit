//! mine: the page as Markdown, to the clipboard, a .md file, or a zip with its images.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use ardia_engine::{BrowserEngine, EngineTabId};
use ardia_state::TabId;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::coordinator::{AppCoordinator, ShellEffect};
use crate::mine_kit::asset;

const MAX_IMAGES: usize = 150;
const MAX_IMAGE_BYTES: usize = 20_000_000;
const IMAGE_DEADLINE: Duration = Duration::from_secs(20);
const PAGE_DEADLINE: Duration = Duration::from_secs(30);
const HOLD_DEADLINE: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum To {
    Clipboard,
    File,
    Zip,
}

#[derive(Deserialize)]
struct Clip {
    title: String,
    markdown: String,
    #[serde(default)]
    images: Vec<String>,
}

fn clip_call(mode: &str, zip: bool) -> String {
    let (install, readability) = (crate::reader::install(), crate::reader::READABILITY);
    let (clip, turndown) = (asset!("markdown/clip.js"), asset!("markdown/turndown.js"));
    format!(
        "(() => {{\n{install}\n{turndown}\nreturn JSON.stringify(({clip})({readability}, TurndownService, \"{mode}\", {zip}));\n}})()"
    )
}

/// A file name made from a page title: no separators, no leading dots, not too long.
pub fn stem(title: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { ' ' } else { c })
        .collect();
    let words = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = words.trim_start_matches(['.', ' ']).chars().take(80).collect();
    if cut.is_empty() { "Page".to_owned() } else { cut }
}

fn free_path(folder: &Path, stem: &str, extension: &str) -> PathBuf {
    let mut path = folder.join(format!("{stem}.{extension}"));
    let mut n = 2;
    while path.exists() {
        path = folder.join(format!("{stem} {n}.{extension}"));
        n += 1;
    }
    path
}

fn downloads() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Downloads"))
}

pub fn save_download(title: &str, extension: &str, data: &[u8]) -> Option<String> {
    let path = free_path(&downloads()?, &stem(title), extension);
    std::fs::write(&path, data).ok()?;
    Some(path.file_name()?.to_string_lossy().into_owned())
}

fn percent_decoded(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%')
            .then(|| text.get(i + 1..i + 3))
            .flatten()
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        out.push(hex.unwrap_or(bytes[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    out
}

fn data_bytes(url: &str) -> Option<Vec<u8>> {
    let (meta, body) = url.strip_prefix("data:")?.split_once(',')?;
    if body.len() > MAX_IMAGE_BYTES * 3 {
        return None;
    }
    let bytes = if meta.ends_with(";base64") {
        let packed: Vec<u8> = percent_decoded(body).into_iter().filter(|b| !b.is_ascii_whitespace()).collect();
        STANDARD.decode(packed).ok()?
    } else {
        percent_decoded(body)
    };
    (bytes.len() <= MAX_IMAGE_BYTES).then_some(bytes)
}

/// What the bytes are, so a sign-in page served for an image is never saved as one.
fn image_kind(bytes: &[u8]) -> Option<&'static str> {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)]);
    let text = head.trim_start_matches('\u{feff}').trim_start();
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', ..] => Some("avif"),
        [b'B', b'M', ..] => Some("bmp"),
        [0, 0, 1, 0, ..] => Some("ico"),
        _ if text.starts_with("<svg") || (text.starts_with("<?xml") || text.starts_with("<!--")) && text.contains("<svg") => Some("svg"),
        _ => None,
    }
}

fn image_name(url: &str, kind: &str, taken: &mut HashSet<String>) -> String {
    let last = if url.starts_with("data:") {
        ""
    } else {
        url.split(['?', '#']).next().unwrap_or_default().rsplit('/').next().unwrap_or_default()
    };
    let decoded = String::from_utf8_lossy(&percent_decoded(last)).into_owned();
    let leaf = decoded.rsplit('/').next().unwrap_or_default();
    let base = leaf.rsplit_once('.').map_or(leaf, |(base, _)| base);
    let safe: String = base
        .chars()
        .map(|c| if c.is_alphanumeric() || "-_.".contains(c) { c } else { '-' })
        .take(60)
        .collect();
    let safe = safe.trim_matches(['.', '-']);
    let safe = if safe.is_empty() { "image" } else { safe };
    let mut name = format!("{safe}.{kind}");
    let mut n = 2;
    while !taken.insert(name.to_lowercase()) {
        name = format!("{safe}-{n}.{kind}");
        n += 1;
    }
    name
}

/// Points each "cubit-img:N" at its saved file, or back at its address if it could not be saved.
fn place_images(markdown: &str, images: &[(String, Option<Vec<u8>>)]) -> (String, Vec<(String, Vec<u8>)>, usize) {
    let (mut text, mut files, mut failed, mut taken) = (markdown.to_owned(), Vec::new(), 0, HashSet::new());
    for (i, (url, bytes)) in images.iter().enumerate() {
        let kept = bytes.as_ref().and_then(|bytes| image_kind(bytes).map(|kind| (kind, bytes)));
        let target = match kept {
            Some((kind, bytes)) => {
                let name = image_name(url, kind, &mut taken);
                files.push((name.clone(), bytes.clone()));
                format!("images/{name}")
            }
            None => {
                failed += 1;
                url.replace(' ', "%20").replace('(', "%28").replace(')', "%29")
            }
        };
        text = text.replace(&format!("](cubit-img:{i})"), &format!("]({target})"));
    }
    (text, files, failed)
}

fn save_zip(title: &str, markdown: &str, files: &[(String, Vec<u8>)]) -> Option<String> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    let work = std::env::temp_dir().join(format!("cubit-clip-{}-{nanos}", std::process::id()));
    let target = free_path(&downloads()?, &stem(title), "zip");
    let written = (|| {
        std::fs::create_dir_all(work.join("images")).ok()?;
        std::fs::write(work.join("page.md"), markdown).ok()?;
        for (name, bytes) in files {
            std::fs::write(work.join("images").join(name), bytes).ok()?;
        }
        let zipped = Command::new("/usr/bin/zip").current_dir(&work).arg("-qr").arg(&target).arg(".").status();
        zipped.is_ok_and(|status| status.success()).then_some(())
    })();
    let _ = std::fs::remove_dir_all(&work);
    written?;
    Some(target.file_name()?.to_string_lossy().into_owned())
}

/// The engine drops its DevTools session whenever no call is waiting, and a download's stream goes
/// with it, so one unanswered call is held open while the images load.
async fn all_fetched(
    engine: &dyn BrowserEngine,
    tab: EngineTabId,
    frame: &str,
    world: &Value,
    urls: Vec<String>,
) -> Vec<(String, Option<Vec<u8>>)> {
    let run = |expression: &str, wait: bool| {
        let params = json!({ "expression": expression, "contextId": world, "awaitPromise": wait });
        engine.devtools_call(tab, "Runtime.evaluate", Some(params), HOLD_DEADLINE)
    };
    let hold = run("new Promise((done) => { globalThis.cubitDone = done; })", true);
    let work = async {
        let mut images = Vec::new();
        // shortcut: images load one at a time, load several at once if big galleries feel slow
        for (i, url) in urls.into_iter().enumerate() {
            let bytes = if i < MAX_IMAGES { fetched(engine, tab, frame, &url).await } else { None };
            images.push((url, bytes));
        }
        let _ = run("globalThis.cubitDone?.()", false).await;
        images
    };
    futures::future::join(hold, work).await.1
}

/// Fetched by the browser for the page's own frame, so its cookies go along.
async fn fetched(engine: &dyn BrowserEngine, tab: EngineTabId, frame: &str, url: &str) -> Option<Vec<u8>> {
    let scheme = url.split(':').next().unwrap_or_default().to_ascii_lowercase();
    match scheme.as_str() {
        "data" => return data_bytes(url),
        "http" | "https" => {}
        _ => return None,
    }
    let started = Instant::now();
    let left = || IMAGE_DEADLINE.checked_sub(started.elapsed());
    let answer = engine
        .devtools_call(
            tab,
            "Network.loadNetworkResource",
            Some(json!({ "frameId": frame, "url": url, "options": { "disableCache": false, "includeCredentials": true } })),
            left()?,
        )
        .await
        .ok()?;
    let stream = answer.pointer("/resource/stream")?.as_str()?.to_owned();
    let good = answer.pointer("/resource/success") == Some(&Value::Bool(true));
    let mut bytes = Vec::new();
    let whole = loop {
        let Some(deadline) = left().filter(|_| good) else {
            break false;
        };
        let Ok(part) = engine
            .devtools_call(tab, "IO.read", Some(json!({ "handle": stream, "size": 1 << 20 })), deadline)
            .await
        else {
            break false;
        };
        let data = part["data"].as_str().unwrap_or_default();
        if part["base64Encoded"] == json!(true) {
            let Ok(decoded) = STANDARD.decode(data) else {
                break false;
            };
            bytes.extend(decoded);
        } else {
            bytes.extend_from_slice(data.as_bytes());
        }
        if bytes.len() > MAX_IMAGE_BYTES {
            break false;
        }
        if part["eof"] == json!(true) {
            break true;
        }
    };
    let _ = engine.devtools_call(tab, "IO.close", Some(json!({ "handle": stream })), IMAGE_DEADLINE).await;
    whole.then_some(bytes)
}

async fn clipped(engine: &dyn BrowserEngine, tab: EngineTabId, mode: &str, zip: bool) -> Option<(String, Value, Option<Clip>)> {
    let tree = engine.devtools_call(tab, "Page.getFrameTree", Some(json!({})), PAGE_DEADLINE).await.ok()?;
    let frame = tree.pointer("/frameTree/frame/id")?.as_str()?.to_owned();
    let world = engine
        .devtools_call(
            tab,
            "Page.createIsolatedWorld",
            Some(json!({ "frameId": frame, "worldName": crate::reader::READER_WORLD, "grantUniveralAccess": false })),
            PAGE_DEADLINE,
        )
        .await
        .ok()?;
    let answer = engine
        .devtools_call(
            tab,
            "Runtime.evaluate",
            Some(json!({ "expression": clip_call(mode, zip), "contextId": world["executionContextId"], "returnByValue": true })),
            PAGE_DEADLINE,
        )
        .await
        .ok()?;
    let clip = serde_json::from_str::<Option<Clip>>(answer.pointer("/result/value")?.as_str()?).ok()?;
    Some((frame, world["executionContextId"].clone(), clip))
}

impl AppCoordinator {
    pub(crate) fn mine_copy_markdown(&self, tab: &TabId) {
        self.mine_export(tab, "auto", To::Clipboard);
    }

    pub(crate) fn mine_export(&self, tab: &TabId, mode: &'static str, to: To) {
        let state = self.store().snapshot();
        let Some(listed) = state.tab(tab.as_str()).filter(|t| crate::reader::readable(&t.url)) else {
            return;
        };
        let window = listed.window_id.clone();
        let (Some(engine), Some(engine_tab)) = (self.engine(), self.engine_tab(tab)) else {
            return;
        };
        let me = self.weak();
        self.spawn(async move {
            let toast = |message: &str, icon: &str| {
                if let Some(me) = me.upgrade() {
                    me.mine_toast(window.clone(), message, icon);
                }
            };
            let Some((frame, world, clip)) = clipped(engine.as_ref(), engine_tab, mode, to == To::Zip).await else {
                return toast("Couldn't read this page", "doc.plaintext");
            };
            let Some(clip) = clip else {
                return toast("Nothing here to save", "doc.plaintext");
            };
            let (saved, failed) = match to {
                To::Clipboard => {
                    if let Some(me) = me.upgrade() {
                        me.effect(ShellEffect::Copy(clip.markdown));
                    }
                    return toast("Copied as Markdown", "doc.on.doc");
                }
                To::File => {
                    let saved = crate::mine_speak::off_main(move || save_download(&clip.title, "md", clip.markdown.as_bytes()));
                    (saved.await.flatten(), 0)
                }
                To::Zip => {
                    toast("Saving images…", "doc.on.doc");
                    let images = all_fetched(engine.as_ref(), engine_tab, &frame, &world, clip.images).await;
                    let (text, files, failed) = place_images(&clip.markdown, &images);
                    let saved = crate::mine_speak::off_main(move || save_zip(&clip.title, &text, &files));
                    (saved.await.flatten(), failed)
                }
            };
            match saved {
                Some(name) if failed == 0 => toast(&format!("Saved {name} to Downloads"), "doc.on.doc"),
                Some(name) => {
                    let images = if failed == 1 { "image" } else { "images" };
                    toast(&format!("Saved {name}; {failed} {images} kept as web links"), "doc.on.doc");
                }
                None => toast("Couldn't save to Downloads", "doc.plaintext"),
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_clipped_names_stay_inside_downloads_and_only_web_images_are_fetched() {
        assert_eq!(stem("../../etc/pass: wd?"), "etc pass wd");
        assert_eq!(stem("  /// "), "Page");
        let png = vec![0x89, b'P', b'N', b'G', 1];
        let images = [
            ("https://a.example/x/photo.jpg?s=1".to_owned(), Some(png.clone())),
            ("https://b.example/Photo.png".to_owned(), Some(png.clone())),
            ("https://b.example/..%2F..%2Fevil".to_owned(), Some(png.clone())),
            ("https://b.example/gone (1).png".to_owned(), None),
            ("https://b.example/login.png".to_owned(), Some(b"<!doctype html>".to_vec())),
        ];
        let md = "![](cubit-img:0) ![](cubit-img:1) ![](cubit-img:2) ![](cubit-img:3) ![](cubit-img:4)";
        let (text, files, failed) = place_images(md, &images);
        assert_eq!(
            text,
            "![](images/photo.png) ![](images/Photo-2.png) ![](images/evil.png) ![](https://b.example/gone%20%281%29.png) ![](https://b.example/login.png)"
        );
        assert_eq!((files.len(), failed), (3, 2));
        assert_eq!(data_bytes("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E"), Some(b"<svg/>".to_vec()));
        assert_eq!(data_bytes("data:image/png;base64,iVBORw=="), Some(vec![0x89, b'P', b'N', b'G']));
        assert_eq!(image_kind(b"<svg/>"), Some("svg"));
    }
}
