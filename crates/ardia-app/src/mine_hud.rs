//! Network numbers for the stats overlay (assets/video/hud.js). Option-click on the video button starts it.

use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::coordinator::AppCoordinator;

/// Odd while the overlay is on. A loop ends as soon as this moves on from its own number.
static TURN: AtomicU64 = AtomicU64::new(0);

const CLEAR: &str = r#"delete document.documentElement.dataset.cubitNet; post("result", "true")"#;

#[derive(Clone, Copy)]
struct Count {
    at: Instant,
    down: u64,
    up: u64,
}

fn output(program: &str, args: &[&str]) -> String {
    Command::new(program)
        .args(args)
        .output()
        .map(|done| String::from_utf8_lossy(&done.stdout).into_owned())
        .unwrap_or_default()
}

/// Bytes in and out from `netstat -ibn`, read from the end because the address column can be empty.
fn bytes(netstat: &str) -> Option<(u64, u64)> {
    let row: Vec<&str> = netstat
        .lines()
        .find(|line| line.contains("<Link#"))?
        .split_whitespace()
        .collect();
    let from_end = |back: usize| row.get(row.len().checked_sub(back)?)?.parse().ok();
    Some((from_end(5)?, from_end(2)?))
}

fn round_trip(ping: &str) -> Option<f64> {
    ping.split("time=")
        .nth(1)?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

fn sample(before: Option<Count>) -> (Value, Option<Count>) {
    let route = output("/sbin/route", &["-n", "get", "default"]);
    let interface = route
        .lines()
        .find_map(|line| line.trim().strip_prefix("interface: "));
    let now = interface
        .and_then(|name| bytes(&output("/usr/sbin/netstat", &["-ibn", "-I", name])))
        .map(|(down, up)| Count {
            at: Instant::now(),
            down,
            up,
        });
    let (down, up) = match (before, now) {
        (Some(before), Some(now)) => {
            let seconds = now.at.duration_since(before.at).as_secs_f64().max(0.001);
            let mbps = |a: u64, b: u64| b.saturating_sub(a) as f64 * 8.0 / 1e6 / seconds;
            (mbps(before.down, now.down), mbps(before.up, now.up))
        }
        _ => (0.0, 0.0),
    };
    let ping = round_trip(&output("/sbin/ping", &["-n", "-c1", "-t1", "1.1.1.1"]));
    (json!({ "down": down, "up": up, "ping": ping }), now)
}

fn show(net: &Value) -> String {
    let text = Value::String(net.to_string());
    format!(r#"document.documentElement.dataset.cubitNet = {text}; post("result", "true")"#)
}

impl AppCoordinator {
    fn mine_hud_send(&self, script: &str) {
        let shown = self.store.snapshot();
        for window in shown.windows.values() {
            if let Some(tab) = window.active_tab_ids.get(&window.profile_id) {
                let reply = self.evaluate_page_within(tab, script, Duration::from_secs(2));
                self.spawn(async move {
                    reply.await;
                });
            }
        }
    }

    pub(crate) fn mine_hud_toggle(&self) {
        let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
        if turn % 2 == 0 {
            self.mine_hud_send(CLEAR);
            return;
        }
        let weak = self.weak();
        self.spawn(async move {
            let mut count = None;
            while TURN.load(Ordering::SeqCst) == turn {
                let _ = crate::counted::sleep_under("mine-hud", Duration::from_secs(1)).await;
                let Some((net, next)) = crate::mine_speak::off_main(move || sample(count)).await else {
                    return;
                };
                count = next;
                let Some(app) = weak.upgrade() else {
                    return;
                };
                if TURN.load(Ordering::SeqCst) == turn {
                    app.mine_hud_send(&show(&net));
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_hud_reads_netstat_and_ping() {
        let netstat = "Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll\n\
            en0 1500 <Link#14> aa:bb:cc:dd:ee:ff 10 0 2000 5 0 300 0\n";
        assert_eq!(bytes(netstat), Some((2000, 300)));
        assert_eq!(bytes("utun4 1280 <Link#20> 10 0 7 5 0 9 0"), Some((7, 9)));
        assert_eq!(bytes(""), None);
        assert_eq!(
            round_trip("64 bytes from 1.1.1.1: icmp_seq=0 ttl=57 time=12.4 ms"),
            Some(12.4)
        );
        assert_eq!(
            round_trip("1 packets transmitted, 0 packets received"),
            None
        );
        assert!(show(&json!({"down": 1.0})).contains(r#"post("result", "#));
    }
}
