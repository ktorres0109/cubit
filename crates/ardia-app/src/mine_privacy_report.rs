//! mine: Privacy Report. A few seconds after a page finishes loading, each loaded profile's uBlock is asked which
//! hosts it blocked on every open page; the growth since the last look is added to today's totals in
//! <data>/mine-privacy.json (kept 30 days) for the New Tab card, and the latest page lists feed Site Controls.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ardia_engine::EngineEvent;
use serde_json::{Value, json};

use crate::coordinator::AppCoordinator;

const FILE: &str = "mine-privacy.json";
const KEEP_DAYS: usize = 30;
const LOOK_AFTER: Duration = Duration::from_secs(4);

const READ_BLOCKED: &str = r#"Promise.resolve().then(() => {
  const ub = chrome.extension.getBackgroundPage().µBlock;
  const out = [];
  for (const [id, page] of ub.pageStores) {
    if (id < 0 || !page || !page.rawURL || !page.hostnameDetailsMap) continue;
    const hosts = {};
    for (const [host, details] of page.hostnameDetailsMap) {
      const blocked = details && details.counts && details.counts.blocked && details.counts.blocked.any;
      if (blocked > 0 && host && host.includes('.')) hosts[host] = blocked;
    }
    out.push({id, url: page.rawURL, hosts});
  }
  return out;
})"#;

pub type Days = BTreeMap<String, BTreeMap<String, u64>>;

#[derive(Default)]
struct Seen {
    pages: HashMap<(String, i64, String), HashMap<String, u64>>,
    by_url: HashMap<String, Vec<(String, u64)>>,
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);
static LOOKING: AtomicBool = AtomicBool::new(false);

const COMPANIES: &[(&str, &str)] = &[
    ("doubleclick.net", "Google"),
    ("google-analytics.com", "Google"),
    ("googletagmanager.com", "Google"),
    ("googlesyndication.com", "Google"),
    ("googleadservices.com", "Google"),
    ("googletagservices.com", "Google"),
    ("adservice.google.com", "Google"),
    ("google.com", "Google"),
    ("2mdn.net", "Google"),
    ("youtube.com", "Google"),
    ("ytimg.com", "Google"),
    ("facebook.net", "Meta"),
    ("facebook.com", "Meta"),
    ("instagram.com", "Meta"),
    ("clarity.ms", "Microsoft"),
    ("bing.com", "Microsoft"),
    ("amazon-adsystem.com", "Amazon"),
    ("amazon.com", "Amazon"),
    ("amazon.dev", "Amazon"),
    ("tiktok.com", "TikTok"),
    ("tiktokw.us", "TikTok"),
    ("ads-twitter.com", "X"),
    ("twitter.com", "X"),
    ("x.com", "X"),
    ("linkedin.com", "LinkedIn"),
    ("licdn.com", "LinkedIn"),
    ("criteo.com", "Criteo"),
    ("criteo.net", "Criteo"),
    ("taboola.com", "Taboola"),
    ("outbrain.com", "Outbrain"),
    ("hotjar.com", "Hotjar"),
    ("segment.io", "Segment"),
    ("segment.com", "Segment"),
    ("mixpanel.com", "Mixpanel"),
    ("demdex.net", "Adobe"),
    ("omtrdc.net", "Adobe"),
    ("adobedtm.com", "Adobe"),
    ("scorecardresearch.com", "Comscore"),
    ("quantserve.com", "Quantcast"),
    ("pinterest.com", "Pinterest"),
    ("snapchat.com", "Snap"),
    ("sc-static.net", "Snap"),
    ("yandex.ru", "Yandex"),
    ("nr-data.net", "New Relic"),
    ("adnxs.com", "Microsoft Xandr"),
    ("rubiconproject.com", "Magnite"),
    ("pubmatic.com", "PubMatic"),
    ("openx.net", "OpenX"),
    ("casalemedia.com", "Index Exchange"),
    ("moatads.com", "Oracle Moat"),
    ("chartbeat.com", "Chartbeat"),
    ("hubspot.com", "HubSpot"),
    ("hs-analytics.net", "HubSpot"),
];

pub fn company(host: &str) -> String {
    let host = host.trim_start_matches("www.");
    if let Some((_, name)) = COMPANIES
        .iter()
        .find(|(site, _)| host == *site || host.ends_with(&format!(".{site}")))
    {
        return (*name).to_owned();
    }
    let parts: Vec<&str> = host.split('.').collect();
    let keep = if parts.len() >= 3 && parts[parts.len() - 2].len() <= 3 { 3 } else { 2 };
    parts[parts.len().saturating_sub(keep)..].join(".")
}

pub fn by_company(hosts: &[(String, u64)]) -> Vec<(String, u64)> {
    let mut sums: BTreeMap<String, u64> = BTreeMap::new();
    for (host, n) in hosts {
        *sums.entry(company(host)).or_default() += n;
    }
    let mut out: Vec<(String, u64)> = sums.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

pub fn days(data_dir: Option<&Path>) -> Days {
    data_dir
        .and_then(|dir| std::fs::read_to_string(dir.join(FILE)).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save(data_dir: &Path, days: &Days) {
    if let Ok(text) = serde_json::to_string(days)
        && let Err(problem) = crate::mine_kit::write_atomic(&data_dir.join(FILE), text.as_bytes())
    {
        log::warn!("privacy report not saved: {problem}");
    }
}

/// Adds what grew since the last look; a page whose address changed starts again from zero.
fn take_growth(seen: &mut Seen, profile: &str, read: &Value) -> Vec<(String, u64)> {
    let mut grown: Vec<(String, u64)> = Vec::new();
    let mut alive = Vec::new();
    for page in read.as_array().into_iter().flatten() {
        let (Some(id), Some(url)) = (page["id"].as_i64(), page["url"].as_str()) else {
            continue;
        };
        let hosts: HashMap<String, u64> = page["hosts"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(host, n)| Some((host.clone(), n.as_u64()?)))
            .collect();
        let key = (profile.to_owned(), id, url.to_owned());
        let before = seen.pages.get(&key);
        for (host, n) in &hosts {
            let was = before.and_then(|b| b.get(host)).copied().unwrap_or(0);
            if *n > was {
                grown.push((host.clone(), n - was));
            }
        }
        let mut listed: Vec<(String, u64)> = hosts.iter().map(|(h, n)| (h.clone(), *n)).collect();
        listed.sort_by(|a, b| b.1.cmp(&a.1));
        seen.by_url.insert(url.to_owned(), listed);
        seen.pages.insert(key.clone(), hosts);
        alive.push(key);
    }
    seen.pages.retain(|key, _| key.0 != profile || alive.contains(key));
    grown
}

fn add_to(days: &mut Days, today: &str, grown: &[(String, u64)]) {
    let day = days.entry(today.to_owned()).or_default();
    for (host, n) in grown {
        *day.entry(host.clone()).or_default() += n;
    }
    while days.len() > KEEP_DAYS {
        let Some(oldest) = days.keys().next().cloned() else {
            break;
        };
        days.remove(&oldest);
    }
}

/// Hosts uBlock blocked on the page at this address, the last time it was asked.
pub fn blocked_on(url: &str) -> Vec<(String, u64)> {
    SEEN.lock()
        .ok()
        .and_then(|seen| seen.as_ref()?.by_url.get(url).cloned())
        .unwrap_or_default()
}

/// The New Tab card: trackers blocked over the last 7 days, the companies behind them and the sites that had most.
pub fn report_card(days: &Days) -> Value {
    let recent: Vec<&BTreeMap<String, u64>> = days.values().rev().take(7).collect();
    let mut hosts: BTreeMap<String, u64> = BTreeMap::new();
    for day in &recent {
        for (host, n) in *day {
            *hosts.entry(host.clone()).or_default() += n;
        }
    }
    let listed: Vec<(String, u64)> = hosts.into_iter().collect();
    let total: u64 = listed.iter().map(|(_, n)| n).sum();
    let companies: Vec<Value> = by_company(&listed)
        .into_iter()
        .take(5)
        .map(|(name, n)| json!([name, n]))
        .collect();
    json!({ "total": total, "companies": companies, "days": recent.len() })
}

impl AppCoordinator {
    pub(crate) fn mine_privacy_event(&self, event: &EngineEvent) {
        if !matches!(event, EngineEvent::LoadingChanged { loading: false, .. }) {
            return;
        }
        if LOOKING.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.weak();
        self.spawn(async move {
            let _ = crate::content_blocker::delay(LOOK_AFTER).await;
            LOOKING.store(false, Ordering::SeqCst);
            let Some(me) = me.upgrade() else {
                return;
            };
            me.mine_privacy_look();
        });
    }

    fn mine_privacy_look(&self) {
        let state = self.store.snapshot();
        let data_dir = self.config().data_dir.clone();
        let mut calls = Vec::new();
        for profile in state.profiles.keys().filter(|p| !p.is_incognito()) {
            if let Some(engine_profile) = self.saved_engine_profile(profile) {
                calls.push((
                    profile.as_str().to_owned(),
                    self.blocker_call(engine_profile, READ_BLOCKED.to_owned(), false),
                ));
            }
        }
        self.spawn(async move {
            let mut grown = Vec::new();
            for (profile, call) in calls {
                let Ok(read) = call.await else {
                    continue;
                };
                let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
                grown.extend(take_growth(seen.get_or_insert_with(Seen::default), &profile, &read));
            }
            let Some(dir) = data_dir.filter(|_| !grown.is_empty()) else {
                return;
            };
            let mut all = days(Some(&dir));
            add_to(&mut all, &crate::mine_screentime::today_key(), &grown);
            save(&dir, &all);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_privacy_report_counts_growth_once_and_names_companies() {
        let mut seen = Seen::default();
        let first = json!([{"id": 3, "url": "https://news.example/a", "hosts": {"www.google-analytics.com": 2, "ads.criteo.com": 1}}]);
        let mut grown = take_growth(&mut seen, "default", &first);
        grown.sort();
        assert_eq!(grown, vec![("ads.criteo.com".into(), 1), ("www.google-analytics.com".into(), 2)]);
        let again = json!([{"id": 3, "url": "https://news.example/a", "hosts": {"www.google-analytics.com": 5, "ads.criteo.com": 1}}]);
        assert_eq!(take_growth(&mut seen, "default", &again), vec![("www.google-analytics.com".into(), 3)]);
        let moved = json!([{"id": 3, "url": "https://news.example/b", "hosts": {"ads.criteo.com": 1}}]);
        assert_eq!(take_growth(&mut seen, "default", &moved), vec![("ads.criteo.com".into(), 1)]);
        assert_eq!(blocked_on("https://news.example/b").len(), 0, "SEEN is the shared one, this test used its own");
        assert_eq!(company("stats.g.doubleclick.net"), "Google");
        assert_eq!(company("play.google.com"), "Google");
        assert_eq!(company("unagi.amazon.com"), "Amazon");
        assert_eq!(company("api.stores.us-east-1.prod.mt.paets.advertising.amazon.dev"), "Amazon");
        assert_eq!(company("cdn.tracker.co.uk"), "tracker.co.uk");
        let mut days = Days::new();
        add_to(&mut days, "2026-12-13", &[("connect.facebook.net".into(), 4), ("ads.criteo.com".into(), 1)]);
        let card = report_card(&days);
        assert_eq!(card["total"], 5);
        assert_eq!(card["companies"][0], json!(["Meta", 4]));
    }
}
