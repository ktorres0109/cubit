//! mine: built-in read-only viewer for .docx, .pptx, .xlsx, .xls, .csv and .md files.
//! Chromium downloads these instead of showing them. A file:// open of one is rewritten to a generated
//! page in <data>/docview that carries the file (base64) and the vendored renderers, so no fetch of file:// is needed.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

use crate::mine_kit::asset;

const KINDS: [&str; 7] = ["docx", "pptx", "xlsx", "xls", "csv", "md", "markdown"];
const NATIVE: [&str; 8] = ["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "txt"];
const MAX_BYTES: u64 = 60_000_000;
fn libs() -> [(&'static str, &'static str); 4] {
    [
        ("pptx-view.js", asset!("docview/lib/pptx-view.js")),
        ("jszip.min.js", asset!("docview/lib/jszip.min.js")),
        ("docx-preview.min.js", asset!("docview/lib/docx-preview.min.js")),
        ("xlsx.full.min.js", asset!("docview/lib/xlsx.full.min.js")),
    ]
}

fn unescape(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The local file a file:// link of a viewable kind points at, and its lower-case extension.
pub fn viewable(url: &str) -> Option<(PathBuf, String)> {
    let rest = url
        .trim()
        .get(..7)
        .filter(|s| s.eq_ignore_ascii_case("file://"))
        .map(|_| &url.trim()[7..])?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let path = rest.split(['?', '#']).next()?;
    if !path.starts_with('/') {
        return None;
    }
    let path = PathBuf::from(unescape(path)?);
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    KINDS.contains(&ext.as_str()).then_some((path, ext))
}

pub(crate) fn file_url(path: &Path) -> Option<String> {
    let mut out = String::from("file://");
    for byte in path.to_str()?.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    Some(out)
}

fn page(name: &str, ext: &str, bytes: &[u8]) -> String {
    let title = name.replace('&', "&amp;").replace('<', "&lt;");
    let doc = serde_json::json!({ "ext": ext, "b64": STANDARD.encode(bytes) })
        .to_string()
        .replace("</", "<\\/");
    asset!("docview/viewer.html").replace("__TITLE__", &title).replace("__DOC__", &doc)
}

/// The file:// link of a local file that the viewer handles, for opening a download in it.
pub(crate) fn viewable_link(path: &str) -> Option<String> {
    let link = file_url(Path::new(path))?;
    let ext = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    (KINDS.contains(&ext.as_str()) || NATIVE.contains(&ext.as_str())).then_some(link)
}

fn prepare(folder: &Path) -> Option<()> {
    let lib = folder.join("lib");
    std::fs::create_dir_all(&lib).ok()?;
    for (name, body) in libs() {
        let file = lib.join(name);
        if std::fs::read(&file).ok().as_deref() != Some(body.as_bytes()) {
            std::fs::write(file, body).ok()?;
        }
    }
    Some(())
}

/// The page that shows a file:// link to a viewable file, or None to open the link as it is.
pub fn viewer_url(url: &str, data_dir: &Path) -> Option<String> {
    let (path, ext) = viewable(url)?;
    std::fs::metadata(&path)
        .ok()
        .filter(|m| m.is_file() && m.len() <= MAX_BYTES)?;
    let bytes = std::fs::read(&path).ok()?;
    let folder = data_dir.join("docview");
    prepare(&folder)?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let key = hasher.finish();
    let _ = std::fs::write(
        folder.join(format!("{key:016x}.source")),
        path.to_string_lossy().as_bytes(),
    );
    let out = folder.join(format!("{key:016x}.html"));
    std::fs::write(&out, page(&name, &ext, &bytes)).ok()?;
    file_url(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_only_local_office_and_text_kinds_are_viewable() {
        assert_eq!(viewable("file:///Users/k/a%20b.DOCX#x").unwrap().1, "docx");
        assert_eq!(
            viewable("FILE://localhost/tmp/t.csv").unwrap().0,
            Path::new("/tmp/t.csv")
        );
        assert_eq!(
            viewable_link("/tmp/a b.docx").as_deref(),
            Some("file:///tmp/a%20b.docx")
        );
        assert!(viewable_link("/tmp/a.pdf").is_some() && viewable_link("/tmp/a.zip").is_none());
        assert!(viewable("file:///tmp/a.pdf").is_none());
        assert!(viewable("https://x.com/a.docx").is_none());
        assert!(viewable("file://host/tmp/a.docx").is_none());
        assert!(viewable("file:///tmp/a.docx%zz").is_none());
    }

    #[test]
    fn mine_a_viewable_file_becomes_a_page_that_carries_it() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("my notes.md");
        std::fs::write(&src, "# hi </script>").unwrap();
        let data = dir.path().join("data");
        let url = viewer_url(&file_url(&src).unwrap(), &data).unwrap();
        assert!(url.starts_with("file://") && url.ends_with(".html"));
        let html = std::fs::read_to_string(
            data.join("docview")
                .read_dir()
                .unwrap()
                .filter_map(Result::ok)
                .map(|e| e.path())
                .find(|p| p.extension().is_some_and(|e| e == "html"))
                .unwrap(),
        )
        .unwrap();
        assert!(html.contains("<title>my notes.md</title>"));
        assert!(!html.contains("__DOC__") && html.contains(&STANDARD.encode("# hi </script>")));
        assert!(data.join("docview/lib/xlsx.full.min.js").is_file());
        assert!(viewer_url("file:///nope/missing.docx", &data).is_none());
    }

    #[test]
    fn mine_a_word_file_opens_in_the_page_with_color_choices() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("note.docx");
        std::fs::write(&src, "x").unwrap();
        let url = viewer_url(&file_url(&src).unwrap(), &dir.path().join("data")).unwrap();
        assert!(url.ends_with(".html"), "{url}");
    }
}
