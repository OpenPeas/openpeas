//! The account service over HTTPS, with device signatures ((b)): get a nonce, sign `pp-action-v1`,
//! send it in `x-device-id`, `x-nonce`, `x-signature`.

use super::store::Identity;
use pocketpane_crypto::pairing::{action_message, sign};
use serde_json::Value;
use std::time::Duration;

/// An answer: its status and JSON body (null when it is not JSON).
#[derive(Debug, Clone)]
pub struct ApiResult {
    /// HTTP status.
    pub status: u16,
    /// The body.
    pub body: Value,
    /// The `Retry-After` header, as sent.
    pub retry_after: Option<String>,
}

/// Whether to send `x-forwarded-proto: https`: only to a plain-HTTP development service (the
/// local dev stack trusts 127.0.0.1 and wants it); never over HTTPS, where a reverse proxy adds
/// its own and a doubled value is refused with 400 (backend report, as the phone does).
pub fn dev_proto_header(base: &str) -> bool {
    base.starts_with("http://")
}

/// As JavaScript's `encodeURIComponent`.
pub fn encode_component(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' => char::from(b).to_string(),
            b if b"-_.!~*'()".contains(&b) => char::from(b).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

/// How long to wait after an answer: for 429 the `Retry-After` seconds, 5 when missing or
/// unreadable (the service's own default, BE-26); none for anything else.
pub fn retry_after(status: u16, header: Option<&str>) -> Option<Duration> {
    if status != 429 {
        return None;
    }
    let s = header
        .and_then(|h| h.trim().parse::<u64>().ok())
        .unwrap_or(5);
    Some(Duration::from_secs(s.clamp(1, 600)))
}

/// One account service.
#[derive(Clone)]
pub struct AccountClient {
    base: String,
    extra: Vec<(String, String)>,
    http: reqwest::Client,
}

impl AccountClient {
    /// For `base` (no trailing slash). `extra` headers are for local tests (rate limits by address).
    pub fn new(base: &str, extra: Vec<(String, String)>) -> AccountClient {
        AccountClient {
            base: base.trim_end_matches('/').into(),
            extra,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(40))
                .build()
                .expect("an HTTP client"),
        }
    }

    /// The service's address.
    pub fn base(&self) -> &str {
        &self.base
    }

    /// One request; signed by `device` when given. `Err` when the service could not be reached.
    pub async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        device: Option<&Identity>,
    ) -> Result<ApiResult, String> {
        let headers = vec![("content-type".into(), "application/json".into())];
        let body = body.map(|b| b.to_string().into_bytes());
        self.send(method, path, headers, body, device).await
    }

    /// `POST`s a file as it is: `application/octet-stream`, its name in `X-File-Name` as
    /// `encodeURIComponent` writes it, its size in `Content-Length` (api-account 2.16).
    pub async fn upload(
        &self,
        path: &str,
        name: &str,
        bytes: Vec<u8>,
        device: &Identity,
    ) -> Result<ApiResult, String> {
        let headers = vec![
            ("content-type".into(), "application/octet-stream".into()),
            ("x-file-name".into(), encode_component(name)),
        ];
        self.send("POST", path, headers, Some(bytes), Some(device))
            .await
    }

    async fn send(
        &self,
        method: &str,
        path: &str,
        mut headers: Vec<(String, String)>,
        body: Option<Vec<u8>>,
        device: Option<&Identity>,
    ) -> Result<ApiResult, String> {
        if dev_proto_header(&self.base) {
            headers.push(("x-forwarded-proto".into(), "https".into()));
        }
        headers.extend(self.extra.iter().cloned());
        if let Some(d) = device {
            let c = Box::pin(self.request(
                "POST",
                &format!("/v1/devices/{}/challenge", d.id),
                None,
                None,
            ))
            .await?;
            if c.status != 200 {
                return Ok(c); // 403: this device is out of the account
            }
            let nonce = c.body["nonce"].as_str().unwrap_or("").to_string();
            headers.push(("x-device-id".into(), d.id.clone()));
            headers.push((
                "x-signature".into(),
                sign(&d.sign_priv, &action_message(&d.id, &nonce, method, path)),
            ));
            headers.push(("x-nonce".into(), nonce));
        }
        let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
        let mut req = self.http.request(m, format!("{}{path}", self.base));
        for (k, v) in headers {
            req = req.header(k, v);
        }
        if let Some(b) = body {
            req = req.body(b);
        }
        let res = req.send().await.map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        let retry_after = res
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let text = res.text().await.unwrap_or_default();
        Ok(ApiResult {
            status,
            body: serde_json::from_str(&text).unwrap_or(Value::Null),
            retry_after,
        })
    }
}

/// `GET /v1/server-config`: the server's name, login methods and downloads; `None` when it is not
/// a CouchShip server or cannot be reached (5 s).
pub async fn server_config(url: &str) -> Option<Value> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let mut req = http.get(format!("{url}/v1/server-config"));
    if dev_proto_header(url) {
        req = req.header("x-forwarded-proto", "https");
    }
    let r = req.send().await.ok()?;
    if r.status().as_u16() != 200 {
        return None;
    }
    let v: Value = r.json().await.ok()?;
    v["name"].is_string().then_some(v)
}
