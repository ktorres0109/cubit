use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const SCRIPT: &str = "mine-extsync.py";
const EXTERNAL: &str = "Chromium/External Extensions";
const SEEN: &str = "mine-enabled.json";

fn script_beside(executable: &Path) -> Option<PathBuf> {
    Some(
        executable
            .parent()?
            .parent()?
            .join("Resources")
            .join(SCRIPT),
    )
}

pub fn sync_extensions(data_dir: &Path) {
    let Some(script) = std::env::current_exe()
        .ok()
        .and_then(|executable| script_beside(&executable))
        .filter(|script| script.is_file())
    else {
        return;
    };
    let status = std::process::Command::new("/usr/bin/python3")
        .arg("-I")
        .arg(script)
        .arg("--at-launch")
        .arg(data_dir)
        .stdin(std::process::Stdio::null())
        .status();
    match status {
        Ok(status) if status.success() => {}
        Ok(status) => log::warn!("the extensions weren't synced: {status}"),
        Err(problem) => log::warn!("the extensions weren't synced: {problem}"),
    }
}

fn external(data_dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(data_dir.join(EXTERNAL))
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            (path.extension()? == "json").then(|| path.file_stem()?.to_str().map(str::to_owned))?
        })
        .collect()
}

fn first_sightings(
    external: &BTreeSet<String>,
    seen: &mut BTreeSet<String>,
    listed: &[(&str, bool)],
) -> Vec<String> {
    listed
        .iter()
        .filter(|(id, _)| external.contains(*id) && seen.insert((*id).to_owned()))
        .filter(|(_, enabled)| !enabled)
        .map(|(id, _)| (*id).to_owned())
        .collect()
}

pub fn newly_installed_to_enable(
    data_dir: &Path,
    profile: &str,
    listed: &[(&str, bool)],
) -> Vec<String> {
    let path = data_dir.join(SEEN);
    let mut all: BTreeMap<String, BTreeSet<String>> = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let seen = all.entry(profile.to_owned()).or_default();
    let before = seen.len();
    let enable = first_sightings(&external(data_dir), seen, listed);
    if seen.len() != before {
        let written = serde_json::to_vec(&all)
            .map_err(std::io::Error::other)
            .and_then(|bytes| crate::mine_kit::write_atomic(&path, &bytes));
        if let Err(problem) = written {
            log::warn!("the extensions seen weren't remembered: {problem}");
            return Vec::new();
        }
    }
    enable
}

const SHARED: &str = "mine-extensions.json";
const STORE_ENTRY: &str =
    "{\"external_update_url\": \"https://clients2.google.com/service/update2/crx\"}\n";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Shared {
    #[serde(default)]
    pub enabled: BTreeMap<String, bool>,
    #[serde(default)]
    pub removed: BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Fix {
    Enable(String, bool),
    Remove(String),
}

pub fn shared(data_dir: &Path) -> Shared {
    std::fs::read(data_dir.join(SHARED))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn change(data_dir: &Path, edit: impl FnOnce(&mut Shared)) {
    let mut all = shared(data_dir);
    edit(&mut all);
    let written = serde_json::to_vec_pretty(&all)
        .map_err(std::io::Error::other)
        .and_then(|bytes| crate::mine_kit::write_atomic(&data_dir.join(SHARED), &bytes));
    if let Err(problem) = written {
        log::warn!("the shared extensions weren't remembered: {problem}");
    }
}

pub fn remember_enabled(data_dir: &Path, id: &str, on: bool) {
    change(data_dir, |all| {
        all.enabled.insert(id.to_owned(), on);
    });
}

pub fn remember_removed(data_dir: &Path, id: &str) {
    change(data_dir, |all| {
        all.enabled.remove(id);
        all.removed.insert(id.to_owned());
    });
    let _ = std::fs::remove_file(data_dir.join(EXTERNAL).join(format!("{id}.json")));
}

pub fn remember_installed(data_dir: &Path, id: &str) {
    if shared(data_dir).removed.contains(id) {
        change(data_dir, |all| {
            all.removed.remove(id);
        });
    }
}

pub fn fixes(shared: &Shared, listed: &[(&str, bool)]) -> Vec<Fix> {
    listed
        .iter()
        .filter_map(|(id, enabled)| {
            if shared.removed.contains(*id) {
                return Some(Fix::Remove((*id).to_owned()));
            }
            let wanted = *shared.enabled.get(*id)?;
            (wanted != *enabled).then(|| Fix::Enable((*id).to_owned(), wanted))
        })
        .collect()
}

pub fn register_store(data_dir: &Path, store_ids: &[&str]) {
    let removed = shared(data_dir).removed;
    let folder = data_dir.join(EXTERNAL);
    for id in store_ids.iter().filter(|id| !removed.contains(**id)) {
        let entry = folder.join(format!("{id}.json"));
        if !entry.exists() {
            let written =
                std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&entry, STORE_ENTRY));
            if let Err(problem) = written {
                log::warn!("{id} wasn't registered for the other profiles: {problem}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_a_removed_or_switched_extension_is_remembered_for_every_profile() {
        let dir = tempfile::tempdir().unwrap();
        register_store(dir.path(), &["a", "b"]);
        assert!(dir.path().join(EXTERNAL).join("a.json").is_file());
        remember_enabled(dir.path(), "a", false);
        remember_removed(dir.path(), "b");
        assert!(!dir.path().join(EXTERNAL).join("b.json").exists());
        register_store(dir.path(), &["b"]);
        assert!(!dir.path().join(EXTERNAL).join("b.json").exists());
        let all = shared(dir.path());
        assert_eq!(
            fixes(&all, &[("a", true), ("b", true), ("c", true)]),
            [Fix::Enable("a".into(), false), Fix::Remove("b".into())]
        );
        assert!(fixes(&all, &[("a", false)]).is_empty());
        remember_installed(dir.path(), "b");
        register_store(dir.path(), &["b"]);
        assert!(dir.path().join(EXTERNAL).join("b.json").is_file());
        assert!(fixes(&shared(dir.path()), &[("b", true)]).is_empty());
    }

    #[test]
    fn mine_a_new_shared_extension_is_enabled_once_and_a_later_off_is_respected() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(EXTERNAL)).unwrap();
        std::fs::write(dir.path().join(EXTERNAL).join("a.json"), "{}").unwrap();
        let listed = [("a", false), ("unpacked", false)];
        assert_eq!(newly_installed_to_enable(dir.path(), "p", &listed), ["a"]);
        assert!(newly_installed_to_enable(dir.path(), "p", &listed).is_empty());
        assert_eq!(newly_installed_to_enable(dir.path(), "q", &listed), ["a"]);
    }

    #[test]
    fn mine_the_launch_script_sits_in_resources() {
        assert_eq!(
            script_beside(Path::new("/A/K.app/Contents/MacOS/Ardia")).unwrap(),
            Path::new("/A/K.app/Contents/Resources/mine-extsync.py")
        );
    }
}
