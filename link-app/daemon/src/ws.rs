//! The connection to the box. `keep` holds it open for the background program; `once` is for one question.
use futures_util::{SinkExt, StreamExt};
use link_core::{conf::Conf, now_ms};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{sync::{mpsc, watch}, time::{Instant, sleep, sleep_until, timeout}};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};

type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

pub enum Ev {
    /// Connected but not signed in: send the hello.
    Opened,
    Msg(Value),
    /// Closed, with the code and when the next try is (0: none until told).
    Closed { code: u16, retry_at: u64 },
}
/// "https://box" or "box" → "wss://box/ws/link". Plain http only to this computer (tests).
pub fn address(url: &str) -> Result<(String, String), String> {
    let u = url.trim().trim_end_matches('/');
    let (scheme, rest) = u.split_once("://").unwrap_or(("https", u));
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let bare = host.rsplit_once(':').map_or(host, |h| h.0);
    if host.is_empty() || host.contains(|c: char| c.is_whitespace() || c == '@') {
        return Err("That address isn't right. It looks like https://my-box.example.net".into());
    }
    match scheme {
        "https" => Ok((format!("https://{host}"), format!("wss://{host}/ws/link"))),
        "http" if ["localhost", "127.0.0.1"].contains(&bare) => Ok((format!("http://{host}"), format!("ws://{host}/ws/link"))),
        _ => Err("The address must start with https://".into()),
    }
}
async fn open(url: &str) -> Result<Ws, String> {
    #[cfg(not(windows))]
    #[allow(deprecated)] // small and needs no C toolchain; Linux is only for tests
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (_, ws) = address(url)?;
    match timeout(Duration::from_secs(20), connect_async(ws)).await {
        Ok(Ok((s, _))) => Ok(s),
        Ok(Err(e)) => Err(format!("Can't reach your CCC: {e}")),
        Err(_) => Err("Can't reach your CCC: no answer".into()),
    }
}
fn parse(m: &Message) -> Option<Value> {
    serde_json::from_str(m.to_text().ok()?).ok()
}

/// Stay connected while `on` is true. A bump of `kick` tries again now.
pub async fn keep(mut target: watch::Receiver<Option<String>>, mut kick: watch::Receiver<u64>, mut out: mpsc::UnboundedReceiver<Value>, ev: mpsc::UnboundedSender<Ev>) {
    let mut wait = 1000u64;
    loop {
        let Some(url) = target.borrow_and_update().clone() else {
            if target.changed().await.is_err() {
                return;
            }
            wait = 1000;
            continue;
        };
        kick.borrow_and_update();
        while out.try_recv().is_ok() {} // meant for a connection that has gone
        let mut code = 0;
        if let Ok(mut ws) = open(&url).await {
            let _ = ev.send(Ev::Opened);
            // A laptop that slept has a dead socket that still looks open: 45 s without a word means it is gone.
            let (mut heard, mut ping) = (Instant::now(), Instant::now() + Duration::from_secs(15));
            loop {
                tokio::select! {
                    m = ws.next() => match m {
                        Some(Ok(Message::Close(f))) => { code = f.map_or(0, |f| u16::from(f.code)); break }
                        Some(Ok(m)) => {
                            heard = Instant::now();
                            if let Some(v) = parse(&m) {
                                if v["t"] == "welcome" { wait = 1000; }
                                let _ = ev.send(Ev::Msg(v));
                            }
                        }
                        _ => break,
                    },
                    m = out.recv() => match m { Some(v) => if ws.send(Message::text(v.to_string())).await.is_err() { break }, None => return },
                    () = sleep_until(ping) => {
                        if heard.elapsed() > Duration::from_secs(45) { break }
                        ping = Instant::now() + Duration::from_secs(15);
                        if ws.send(Message::text(r#"{"t":"ping"}"#)).await.is_err() { break }
                    }
                    _ = target.changed() => {
                        while let Ok(v) = out.try_recv() { let _ = ws.send(Message::text(v.to_string())).await; } // last words
                        let _ = timeout(Duration::from_secs(2), ws.close(None)).await;
                        break
                    }
                }
            }
        }
        if *target.borrow() != Some(url) {
            let _ = ev.send(Ev::Closed { code: 0, retry_at: 0 });
            continue;
        }
        if code == 4001 || code == 4003 {
            wait = wait.max(60_000); // refused or removed: don't hammer
        }
        let w = wait + now_ms() % 500;
        wait = (wait * 2).min(60_000);
        let _ = ev.send(Ev::Closed { code, retry_at: now_ms() + w });
        tokio::select! {
            () = sleep(Duration::from_millis(w)) => {}
            _ = kick.changed() => wait = 1000,
            _ = target.changed() => wait = 1000,
        }
    }
}

/// Sign in, ask one thing, wait for the answer called `want`.
pub async fn once(url: &str, hello: Value, first: Option<Value>, want: &str, ms: u64) -> Result<Value, String> {
    let work = async {
        let mut ws = open(url).await?;
        let say = async |ws: &mut Ws, v: &Value| ws.send(Message::text(v.to_string())).await.map_err(|e| e.to_string());
        say(&mut ws, &hello).await?;
        let mut first = first;
        loop {
            let Ok(m) = timeout(Duration::from_secs(20), ws.next()).await else {
                say(&mut ws, &json!({ "t": "ping" })).await?;
                continue;
            };
            let Some(v) = m.and_then(Result::ok).filter(|m| !m.is_close()).map(|m| parse(&m).unwrap_or_default()) else { return Err("The connection closed before an answer came".to_string()) };
            match v["t"].as_str() {
                Some("refused" | "error") => return Err(v["error"].as_str().unwrap_or("refused").into()),
                Some(t) if t == want => {
                    let _ = timeout(Duration::from_secs(1), ws.close(None)).await;
                    return Ok(v);
                }
                Some("welcome") => {
                    if let Some(f) = first.take() {
                        say(&mut ws, &f).await?;
                    }
                }
                _ => {}
            }
        }
    };
    timeout(Duration::from_millis(ms), work).await.unwrap_or_else(|_| Err("No answer in time".into()))
}
pub fn auth(c: &Conf, role: &str) -> Value {
    json!({ "t": "auth", "role": role, "id": c.id, "token": c.token })
}
/// Swap a one-time code for this computer's own token.
pub async fn pair(url: &str, code: &str, name: &str) -> Result<(String, String, String, String), String> {
    let (base, _) = address(url)?;
    let m = once(&base, json!({ "t": "pair", "code": code, "name": name }), None, "welcome", 25_000).await?;
    let s = |k: &str| m[k].as_str().map(String::from).ok_or("The box gave an odd answer");
    Ok((base, s("id")?, s("token")?, s("name")?))
}
#[cfg(test)]
mod tests {
    use super::address;
    #[test]
    fn addresses() {
        assert_eq!(address(" box.example.net/ ").unwrap().1, "wss://box.example.net/ws/link");
        assert_eq!(address("https://box.example.net/#/settings").unwrap().0, "https://box.example.net");
        assert_eq!(address("http://127.0.0.1:7700").unwrap().1, "ws://127.0.0.1:7700/ws/link");
        assert!(address("http://box.example.net").is_err() && address("").is_err() && address("http://localhost.evil.com").is_err() && address("https://a@b").is_err());
    }
}
