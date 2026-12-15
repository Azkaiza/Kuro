//! Autocompletado FIM: petición corta, sin streaming y cancelable.
//!
//! Lo local va por un `TcpStream` propio porque `ureq` no permite abortar una
//! lectura en curso: al cancelar se cierra la conexión y el servidor deja de generar.

use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const TIMEOUT: Duration = Duration::from_millis(1500);
pub const DEFAULT_TOKENS: u64 = 64;
const MAX_TOKENS: u64 = 256;
const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const POLL: Duration = Duration::from_millis(10);
const SLOW: &str = "El modelo tardó demasiado";
pub const CANCELLED: &str = "cancelled";
/// El modelo se está cargando: la interfaz lo muestra en vez de un error.
pub const LOADING: &str = "loading";
/// Plazo de la carga en segundo plano.
const WARM_TIMEOUT: Duration = Duration::from_secs(120);

type Result<T> = std::result::Result<T, String>;

/// La única petición FIM viva. Empezar otra cancela la anterior.
#[derive(Default)]
pub struct Fim {
    current: Mutex<Option<Arc<AtomicBool>>>,
    loading: Arc<Loading>,
}

/// Carga en segundo plano: si hay una en marcha y si se ha pedido abandonarla.
#[derive(Default)]
pub struct Loading {
    active: AtomicBool,
    abort: AtomicBool,
}

impl Fim {
    pub fn begin(&self) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut current = self.current.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(previous) = current.replace(Arc::clone(&flag)) {
            previous.store(true, Ordering::Relaxed);
        }
        flag
    }

    pub fn loading(&self) -> Arc<Loading> {
        Arc::clone(&self.loading)
    }

    /// Abandona la carga: el agente va a usar la memoria para su modelo.
    pub fn abort_loading(&self) {
        self.loading.abort.store(true, Ordering::Release);
    }

    pub fn cancel(&self) {
        let mut current = self.current.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(previous) = current.take() {
            previous.store(true, Ordering::Relaxed);
        }
    }
}

/// Fuerza `stream: false` y limita los tokens, venga lo que venga de la interfaz.
pub fn clamp_body(body: &mut serde_json::Value, ollama: bool) -> Result<()> {
    if !body.is_object() {
        return Err("Petición FIM no válida".into());
    }
    body["stream"] = false.into();
    let slot = if ollama {
        if !body["options"].is_object() {
            body["options"] = serde_json::json!({});
        }
        &mut body["options"]["num_predict"]
    } else {
        &mut body["max_tokens"]
    };
    let tokens = slot.as_u64().unwrap_or(DEFAULT_TOKENS).clamp(1, MAX_TOKENS);
    *slot = tokens.into();
    Ok(())
}

/// Texto generado, tanto de `/v1/completions` como de `/api/generate`.
pub fn completion_text(response: &str) -> Result<String> {
    let value: serde_json::Value = serde_json::from_str(response).map_err(|e| e.to_string())?;
    value["choices"][0]["text"]
        .as_str()
        .or_else(|| value["response"].as_str())
        .map(str::to_string)
        .ok_or_else(|| "Respuesta sin texto".to_string())
}

/// `http://host:puerto/ruta` → (dirección, cabecera Host, ruta). Solo bucle local.
fn parse_local(url: &str) -> Result<(SocketAddr, String, String)> {
    let denied = || format!("No es una dirección local: {url}");
    let rest = url.strip_prefix("http://").ok_or_else(denied)?;
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    if !(host.starts_with("127.0.0.1:") || host.starts_with("localhost:")) {
        return Err(denied());
    }
    // LM Studio y Ollama escuchan en IPv4: así `localhost` no pierde tiempo en `::1`.
    let address = host
        .replacen("localhost", "127.0.0.1", 1)
        .to_socket_addrs()
        .map_err(|_| denied())?
        .next()
        .ok_or_else(denied)?;
    Ok((address, host.to_string(), format!("/{path}")))
}

/// POST a un servidor local con plazo total `timeout`, abortable con `cancelled`.
pub fn post_local(url: &str, body: &str, cancelled: &AtomicBool, timeout: Duration) -> Result<String> {
    let deadline = Instant::now() + timeout;
    let (address, host, path) = parse_local(url)?;
    let stop = || -> Result<()> {
        if cancelled.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        if Instant::now() >= deadline {
            return Err(SLOW.into());
        }
        Ok(())
    };
    stop()?;
    let mut socket = TcpStream::connect_timeout(&address, Duration::from_millis(500)).map_err(|e| e.to_string())?;
    socket.set_write_timeout(Some(Duration::from_millis(500))).map_err(|e| e.to_string())?;
    // HTTP/1.0: el servidor no puede responder troceado y cierra al terminar.
    let request = format!(
        "POST {path} HTTP/1.0\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;

    let mut data = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        stop()?;
        match socket.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                data.extend_from_slice(&chunk[..n]);
                if data.len() > MAX_RESPONSE_BYTES {
                    return Err("Respuesta demasiado grande".into());
                }
                if complete(&data) {
                    break;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(POLL),
            Err(e) => return Err(e.to_string()),
        }
    }
    let text = String::from_utf8_lossy(&data);
    let (head, payload) = text.split_once("\r\n\r\n").ok_or("Respuesta HTTP incompleta")?;
    let status = head.split_whitespace().nth(1).unwrap_or("");
    if status != "200" {
        return Err(format!("HTTP {status}: {}", payload.chars().take(400).collect::<String>()));
    }
    Ok(payload.to_string())
}

/// Como `post_local`, pero con el modelo sin cargar. LM Studio y Ollama abandonan la
/// carga si el cliente corta, así que se carga aparte con una petición de un token que
/// no se cancela al teclear; mientras dura se responde `LOADING`.
pub fn complete_local(
    url: &str,
    body: &serde_json::Value,
    ollama: bool,
    cancelled: &AtomicBool,
    loading: &Arc<Loading>,
    timeout: Duration,
) -> Result<String> {
    if loading.active.load(Ordering::Acquire) {
        return Err(LOADING.into());
    }
    let error = match post_local(url, &body.to_string(), cancelled, timeout) {
        Ok(response) => return completion_text(&response),
        Err(error) => error,
    };
    if !needs_loading(&error) {
        return Err(error);
    }
    if !loading.active.swap(true, Ordering::AcqRel) {
        loading.abort.store(false, Ordering::Release);
        let mut warm = body.clone();
        if ollama {
            warm["options"]["num_predict"] = 1.into();
        } else {
            warm["max_tokens"] = 1.into();
        }
        let (url, loading) = (url.to_string(), Arc::clone(loading));
        std::thread::spawn(move || {
            warm_up(&url, &warm.to_string(), &loading.abort);
            loading.active.store(false, Ordering::Release);
        });
    }
    Err(LOADING.into())
}

/// Insiste hasta que conteste: la primera petición suele heredar la carga que se acaba de
/// cancelar y recibe «Model is unloaded».
fn warm_up(url: &str, body: &str, abort: &AtomicBool) {
    let deadline = Instant::now() + WARM_TIMEOUT;
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match post_local(url, body, abort, left) {
            Err(error) if needs_loading(&error) => std::thread::sleep(Duration::from_millis(300)),
            _ => return,
        }
    }
}

/// Plazo agotado, o LM Studio avisando de que el modelo no está en memoria.
fn needs_loading(error: &str) -> bool {
    let low = error.to_ascii_lowercase();
    error == SLOW || low.contains("model is unloaded") || low.contains("model is loading")
}

/// Ya llegó todo lo que anuncia `Content-Length`.
fn complete(data: &[u8]) -> bool {
    let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") else {
        return false;
    };
    String::from_utf8_lossy(&data[..end])
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse::<usize>().ok())
        .is_some_and(|length| data.len() >= end + 4 + length)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// Servidor de un solo uso; devuelve la URL y avisa cuando el cliente cierra.
    fn server(reply: Option<&'static str>) -> (String, std::sync::mpsc::Receiver<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/v1/completions", listener.local_addr().unwrap().port());
        let (closed_tx, closed_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            // Se lee la petición entera antes de responder, para no cortar con un RST.
            let mut request = Vec::new();
            let mut chunk = [0u8; 4096];
            while !request.ends_with(b"{}") {
                match socket.read(&mut chunk) {
                    Ok(n) if n > 0 => request.extend_from_slice(&chunk[..n]),
                    _ => break,
                }
            }
            if let Some(body) = reply {
                let _ = write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}", body.len());
            }
            while matches!(socket.read(&mut chunk), Ok(n) if n > 0) {}
            let _ = closed_tx.send(());
        });
        (url, closed_rx)
    }

    #[test]
    fn reads_a_completion_from_a_local_server() {
        let (url, _closed) = server(Some(r#"{"choices":[{"text":"a + b"}]}"#));
        let flag = AtomicBool::new(false);
        let response = post_local(&url, "{}", &flag, TIMEOUT).unwrap();
        assert_eq!(completion_text(&response).unwrap(), "a + b");
    }

    #[test]
    fn a_new_request_aborts_the_previous_one_and_closes_its_connection() {
        let (url, closed) = server(None);
        let fim = Fim::default();
        let first = fim.begin();
        let worker = std::thread::spawn(move || post_local(&url, "{}", &first, Duration::from_secs(10)));
        std::thread::sleep(Duration::from_millis(100));
        let started = Instant::now();
        let second = fim.begin();
        assert_eq!(worker.join().unwrap().unwrap_err(), CANCELLED);
        assert!(started.elapsed() < Duration::from_millis(500));
        assert!(closed.recv_timeout(Duration::from_secs(2)).is_ok());
        assert!(!second.load(Ordering::Relaxed));
        fim.cancel();
        assert!(second.load(Ordering::Relaxed));
    }

    #[test]
    fn gives_up_at_the_deadline() {
        let (url, _closed) = server(None);
        let flag = AtomicBool::new(false);
        let started = Instant::now();
        assert!(post_local(&url, "{}", &flag, Duration::from_millis(200)).is_err());
        assert!(started.elapsed() < Duration::from_millis(900));
    }

    #[test]
    fn a_slow_model_is_loaded_in_the_background_without_being_cancelled() {
        let (url, closed) = server(None);
        let body = serde_json::json!({});
        let loading = Arc::new(Loading::default());
        let flag = AtomicBool::new(false);
        let call = || complete_local(&url, &body, false, &flag, &loading, Duration::from_millis(100));
        assert_eq!(call().unwrap_err(), LOADING);
        // La carga sigue en marcha y las siguientes no envían nada.
        assert!(loading.active.load(Ordering::Acquire));
        assert_eq!(call().unwrap_err(), LOADING);
        assert!(closed.recv_timeout(Duration::from_secs(2)).is_ok());
        // Abandonar la carga la termina sin esperar a su plazo.
        loading.abort.store(true, Ordering::Release);
        let started = Instant::now();
        while loading.active.load(Ordering::Acquire) && started.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!loading.active.load(Ordering::Acquire));
    }

    /// Contra un LM Studio real: `KURO_LIVE_MODEL=<id> cargo test live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_lm_studio_cold_then_warm() {
        let model = std::env::var("KURO_LIVE_MODEL").expect("KURO_LIVE_MODEL");
        let url = "http://localhost:1234/v1/completions";
        let body = serde_json::json!({"model": model, "prompt": "def add(a, b):\n    return ", "max_tokens": 64, "temperature": 0.1, "stream": false});
        let loading = Arc::new(Loading::default());
        let started = Instant::now();
        let mut answered = 0;
        while answered < 4 {
            assert!(started.elapsed() < Duration::from_secs(90), "no llegó a cargar");
            let attempt = Instant::now();
            match complete_local(url, &body, false, &AtomicBool::new(false), &loading, TIMEOUT) {
                Ok(text) => {
                    answered += 1;
                    println!("ok {} ms (desde el inicio {} ms): {:?}", attempt.elapsed().as_millis(), started.elapsed().as_millis(), text.chars().take(40).collect::<String>());
                }
                Err(error) => {
                    println!("{error} tras {} ms", attempt.elapsed().as_millis());
                    std::thread::sleep(Duration::from_millis(1000));
                }
            }
        }
    }

    #[test]
    fn refuses_addresses_outside_this_machine() {
        let flag = AtomicBool::new(false);
        for url in ["http://example.com:80/v1", "https://127.0.0.1:1/v1", "http://127.0.0.1.evil.com:80/"] {
            assert!(post_local(url, "{}", &flag, TIMEOUT).is_err(), "{url}");
        }
    }

    #[test]
    fn body_is_never_streamed_and_tokens_are_bounded() {
        let mut body = serde_json::json!({"stream": true, "max_tokens": 9000});
        clamp_body(&mut body, false).unwrap();
        assert_eq!(body["stream"], false);
        assert_eq!(body["max_tokens"], 256);
        let mut ollama = serde_json::json!({});
        clamp_body(&mut ollama, true).unwrap();
        assert_eq!(ollama["options"]["num_predict"], 64);
    }
}
