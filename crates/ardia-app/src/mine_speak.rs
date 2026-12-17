//! mine: Listen. Kokoro (Bella) on this Mac through the speech server in ~/cubit-support/listen-voice; no text leaves the machine.
//! assets/reader/speak.js plays the audio and highlights words; this makes it.

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

const SERVER: &str = "http://127.0.0.1:18457";
const LABEL: &str = "com.cubit.listen";
const VOICE: &str = "af_bella";

pub fn player() -> &'static str {
    crate::mine_kit::asset!("reader/speak.js")
}

/// A script that runs one player method in the reader's world and returns its answer as JSON.
pub fn call(method: &str) -> String {
    format!("(async () => {{\nconst listen = {};\nreturn JSON.stringify(await listen.{method});\n}})()", player())
}

fn curl(args: &[&str], body: Option<&[u8]>) -> bool {
    let child = Command::new("/usr/bin/curl")
        .args(["-sf"])
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return false;
    };
    if let (Some(mut input), Some(body)) = (child.stdin.take(), body) {
        let _ = input.write_all(body);
    }
    child.wait().is_ok_and(|status| status.success())
}

fn ensure_server() -> bool {
    let health = format!("{SERVER}/health");
    let up = || curl(&["-m", "2", &health], None);
    if up() {
        return true;
    }
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return false;
    };
    let kokoro = home.join("projects/cubit-support/listen-voice");
    let python = kokoro.join(".venv/bin/python");
    let logs = home.join("projects/cubit-support/logs");
    if !python.exists() || std::fs::create_dir_all(&logs).is_err() {
        return false;
    }
    let log = logs.join("listen-voice.log");
    let _ = Command::new("/bin/launchctl").args(["remove", LABEL]).status();
    let started = Command::new("/bin/launchctl")
        .args(["submit", "-l", LABEL, "-o"])
        .arg(&log)
        .arg("-e")
        .arg(&log)
        .arg("--")
        .arg(&python)
        .arg(kokoro.join("server.py"))
        .status()
        .is_ok_and(|status| status.success());
    started
        && (0..240).any(|_| {
            std::thread::sleep(Duration::from_millis(500));
            up()
        })
}

fn synthesize(text: &str, speed: f64, out: &Path) -> bool {
    let body = serde_json::json!({ "text": text, "voice": VOICE, "speed": speed }).to_string();
    let url = format!("{SERVER}/tts");
    let out = out.to_string_lossy();
    curl(
        &["-m", "90", "-H", "content-type: application/json", "--data-binary", "@-", "-o", &out, &url],
        Some(body.as_bytes()),
    )
}

/// One sentence as MP3 bytes, starting the server first if it is asleep.
pub fn voice(text: &str, speed: f64) -> Option<Vec<u8>> {
    if !ensure_server() {
        return None;
    }
    let file = crate::mine_kit::temp_file("cubit-listen", "mp3");
    let made = synthesize(text, speed.clamp(0.5, 2.0), &file);
    let audio = made.then(|| std::fs::read(&file).ok()).flatten();
    let _ = std::fs::remove_file(&file);
    audio
}

/// Runs blocking work off the main thread.
pub async fn off_main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (send, receive) = futures::channel::oneshot::channel();
    // A thread that fails to start drops the sender, which reads as None.
    let _ = crate::counted::thread_under("mine-work", crate::counted::token(), move || {
        let _ = send.send(work());
    });
    receive.await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mine_listen_calls_one_player_method() {
        let script = call("need()");
        assert!(script.contains("await listen.need()") && script.contains("cubit.listen"));
    }
}
