//! mine: helpers the fork's own modules share.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

static SERIAL: AtomicU64 = AtomicU64::new(0);

/// A file name in the temp folder that no other call in any running Cubit uses.
pub fn temp_file(stem: &str, extension: &str) -> PathBuf {
    let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("{stem}-{}-{serial}.{extension}", std::process::id()))
}

/// Replaces `path` whole or not at all, so a crash mid-write never leaves a torn state file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path
        .file_name()
        .ok_or_else(|| std::io::Error::other("a state file needs a name"))?;
    let mut partial = std::ffi::OsString::from(".");
    partial.push(name);
    partial.push(format!(
        ".{}-{}.partial",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    let partial = path.with_file_name(partial);
    let written = std::fs::File::create(&partial).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    let placed = written.and_then(|()| std::fs::rename(&partial, path));
    if placed.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    placed
}

/// A script or page from crates/ardia-app/assets. The app's own signed Resources win over the copy compiled in, so
/// `sync.sh scripts` can ship a script change without compiling anything.
macro_rules! asset {
    ($path:literal) => {
        $crate::mine_kit::shipped(
            $path,
            include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/assets/", $path)),
        )
    };
}
pub(crate) use asset;

static SHIPPED: Mutex<BTreeMap<&'static str, &'static str>> = Mutex::new(BTreeMap::new());

pub fn shipped(path: &'static str, compiled: &'static str) -> &'static str {
    if cfg!(test) {
        return compiled;
    }
    SHIPPED.lock().unwrap().entry(path).or_insert_with(|| {
        std::env::current_exe()
            .ok()
            .and_then(|exe| Some(exe.parent()?.parent()?.join("Resources/mine-assets")))
            .and_then(|folder| shipped_in(&folder, path))
            .map_or(compiled, |text| Box::leak(text.into_boxed_str()))
    })
}

fn shipped_in(folder: &Path, path: &str) -> Option<String> {
    std::fs::read_to_string(folder.join(path))
        .ok()
        .filter(|text| !text.trim().is_empty())
}

/// What a page script posted with JSON.stringify. Chromium tabs can hand back the text, WebKit tabs the decoded value.
pub fn posted<T: serde::de::DeserializeOwned>(answer: serde_json::Value) -> Option<T> {
    match answer {
        serde_json::Value::String(text) => serde_json::from_str(&text).ok(),
        decoded => serde_json::from_value(decoded).ok(),
    }
}

pub fn covers(sites: &BTreeSet<String>, host: &str) -> bool {
    sites
        .iter()
        .any(|site| host == site || host.ends_with(&format!(".{site}")))
}

pub fn toggled(mut sites: BTreeSet<String>, host: &str) -> BTreeSet<String> {
    let owned: Vec<String> = sites
        .iter()
        .filter(|site| host == site.as_str() || host.ends_with(&format!(".{site}")))
        .cloned()
        .collect();
    if owned.is_empty() {
        sites.insert(host.to_owned());
    } else {
        for site in owned {
            sites.remove(&site);
        }
    }
    sites
}

/// A list of sites kept in `<data>/<file>`, read once and written whole.
pub struct SiteSet {
    file: &'static str,
    loaded: Mutex<Option<BTreeSet<String>>>,
}

impl SiteSet {
    pub const fn new(file: &'static str) -> Self {
        Self {
            file,
            loaded: Mutex::new(None),
        }
    }

    pub fn sites(&self, data_dir: Option<&Path>) -> BTreeSet<String> {
        let Some(data_dir) = data_dir else {
            return BTreeSet::new();
        };
        self.loaded
            .lock()
            .unwrap()
            .get_or_insert_with(|| {
                std::fs::read(data_dir.join(self.file))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
                    .unwrap_or_default()
                    .into_iter()
                    .collect()
            })
            .clone()
    }

    pub fn covers(&self, data_dir: Option<&Path>, host: &str) -> bool {
        covers(&self.sites(data_dir), host)
    }

    /// Adds the host, or removes every entry that covers it; answers whether it is covered now.
    pub fn toggle(&self, data_dir: &Path, host: &str) -> bool {
        let next = toggled(self.sites(Some(data_dir)), host);
        let on = covers(&next, host);
        let list: Vec<&String> = next.iter().collect();
        let bytes = serde_json::to_vec_pretty(&list).unwrap_or_default();
        if let Err(problem) = write_atomic(&data_dir.join(self.file), &bytes) {
            log::warn!("{} wasn't saved: {problem}", self.file);
        }
        *self.loaded.lock().unwrap() = Some(next);
        on
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_a_state_file_is_replaced_whole_and_leaves_nothing_behind() {
        let dir = std::env::temp_dir().join(format!("cubit-kit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("mine-extensions.json");
        write_atomic(&file, b"{\"a\":1}").unwrap();
        write_atomic(&file, b"{\"b\":2}").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"{\"b\":2}");
        let names: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("mine-extensions.json")]);
        assert!(write_atomic(&dir.join("missing").join("x.json"), b"{}").is_err());
        assert_ne!(temp_file("cubit-listen", "mp3"), temp_file("cubit-listen", "mp3"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mine_a_site_set_toggles_subdomains_and_survives_a_fresh_read() {
        let dir = std::env::temp_dir().join(format!("mine-siteset-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let set = SiteSet::new("sites.json");
        assert!(set.toggle(&dir, "example.com"));
        assert!(set.covers(Some(&dir), "mail.example.com"));
        let fresh = SiteSet::new("sites.json");
        assert!(fresh.covers(Some(&dir), "example.com"));
        assert!(!fresh.toggle(&dir, "mail.example.com"));
        assert!(SiteSet::new("sites.json").sites(Some(&dir)).is_empty());
        assert!(!set.covers(None, "example.com"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mine_a_shipped_script_wins_and_a_missing_or_empty_one_does_not() {
        let dir = std::env::temp_dir().join(format!("mine-assets-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("video")).unwrap();
        std::fs::write(dir.join("video/a.js"), "new()").unwrap();
        std::fs::write(dir.join("video/b.js"), " \n").unwrap();
        assert_eq!(shipped_in(&dir, "video/a.js").as_deref(), Some("new()"));
        assert_eq!(shipped_in(&dir, "video/b.js"), None);
        assert_eq!(shipped_in(&dir, "video/c.js"), None);
        let _ = std::fs::remove_dir_all(&dir);
        let page = || Some(std::collections::BTreeMap::from([("name".to_owned(), "Hacker News".to_owned())]));
        assert_eq!(super::posted(serde_json::json!({ "name": "Hacker News" })), page());
        assert_eq!(super::posted(serde_json::json!("{\"name\":\"Hacker News\"}")), page());
        assert_eq!(super::posted::<bool>(serde_json::json!("true")), Some(true));
        assert_eq!(super::posted::<bool>(serde_json::json!(true)), Some(true));
        assert!(asset!("codes/fill.js").contains("code"));
    }
}
