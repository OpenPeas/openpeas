//! A web page as a material: its address is fetched by this computer, only
//! the words are kept. The address is typed by the person, but what it leads to is anybody's: https
//! only, never this computer or the network it is in (looked at for every hop, and the connection
//! goes to the very address that was looked at), three hops, 2 MB, 20 seconds. Nothing on the page is
//! run or loaded.

use super::profile::Refused;
use crate::outgoing;
use std::collections::HashMap;
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

/// Hops after the first page.
pub const MAX_HOPS: usize = 3;
/// The most of a page, as sent.
pub const MAX_PAGE: usize = 2 * 1024 * 1024;
/// The whole of it, hops included.
pub const PATIENCE: Duration = Duration::from_secs(20);

/// A page as read.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Page {
    /// What it calls itself, else its address without `https://`.
    pub name: String,
    /// Its words.
    pub text: String,
    /// When it was read.
    pub at_ms: i64,
}

/// [`Page`] by address.
pub type Pages = HashMap<String, Page>;

/// Whether an entry of the materials is a page, not a file.
pub fn is_page(path: &str) -> bool {
    path.starts_with("https://")
}

fn no(error: &'static str, card: &str) -> Refused {
    Refused {
        error,
        field: "materials".into(),
        card_text: Some(card.into()),
    }
}

fn not_public() -> Refused {
    no(
        "bad_address",
        super::words::k(
            "That address won’t work: it needs to start with https and be a page anyone can open",
        ),
    )
}
fn no_page() -> Refused {
    no(
        "no_page",
        super::words::k("That page didn’t open. Check the address and the connection"),
    )
}
fn too_big() -> Refused {
    no(
        "page_too_big",
        super::words::k("That page is too big to read"),
    )
}
fn empty() -> Refused {
    no(
        "page_empty",
        super::words::k(
            "I couldn’t read any text on that page. Save the important part as a file and give me that",
        ),
    )
}

/// An address as kept: https, a name that is not this computer's, no password in it, no `#…`.
pub fn address(typed: &str) -> Result<reqwest::Url, Refused> {
    let mut u = reqwest::Url::parse(typed.trim()).map_err(|_| not_public())?;
    let host = u.host_str().unwrap_or("").trim_end_matches('.');
    let here = [
        "localhost",
        ".localhost",
        ".local",
        ".internal",
        ".lan",
        ".home.arpa",
    ]
    .iter()
    .any(|x| host == x.trim_start_matches('.') || x.starts_with('.') && host.ends_with(x));
    let number = literal(&u);
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || here
        || number.is_none() && !host.contains('.')
        || number.is_some_and(|ip| !public(ip))
        || u.as_str().len() > 1000
    {
        return Err(not_public());
    }
    if outgoing::looks_secret(u.as_str()) {
        return Err(no(
            "secret_address",
            super::words::k(
                "That address looks like it has a password or key in it. Use a public address instead",
            ),
        ));
    }
    u.set_fragment(None);
    Ok(u)
}

/// The number an address is written with, when it is one.
fn literal(u: &reqwest::Url) -> Option<IpAddr> {
    u.host_str()?.trim_matches(['[', ']']).parse().ok()
}

/// Out on the internet: not this computer, the network it is in, or a number set aside.
pub fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => {
            let [x, y, z, _] = a.octets();
            !(a.is_private()
                || a.is_loopback()
                || a.is_link_local()
                || a.is_documentation()
                || x == 0
                || x >= 224
                || x == 100 && (64..128).contains(&y)
                || x == 198 && (18..20).contains(&y)
                || x == 192 && y == 0 && z == 0
                || x == 192 && y == 88 && z == 99)
        }
        IpAddr::V6(a) => {
            let s = a.segments();
            // An IPv4 address behind a translator is what it stands for.
            if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
                let o = a.octets();
                return public(IpAddr::V4(Ipv4Addr::new(o[12], o[13], o[14], o[15])));
            }
            s[0] & 0xe000 == 0x2000
                && s[0] != 0x2002
                && !(s[0] == 0x2001 && (s[1] < 0x200 || s[1] == 0xdb8))
                && !(s[0] == 0x3fff && s[1] < 0x1000)
        }
    }
}

/// The number a proxy on the way out gives every name in place of its own (198.18.0.0/15, set aside
/// for tests, in nobody's network): the proxy knows which name it stands for and goes there.
fn stand_in(ip: &IpAddr) -> bool {
    matches!(ip, IpAddr::V4(a) if a.octets()[0] == 198 && a.octets()[1] & 0xfe == 18)
}

/// Which of the numbers of a name to go to; `typed`: it was written as a number. With a proxy's
/// stand-in there is nothing to look at, and nothing to fear either: only the page with the name's
/// own certificate is read, which nothing in this network has.
fn allowed(typed: bool, all: Vec<IpAddr>) -> Result<Vec<IpAddr>, Refused> {
    if all.is_empty() {
        return Err(no_page());
    }
    if !typed && all.iter().any(stand_in) {
        return Ok(all.into_iter().filter(stand_in).collect());
    }
    if all.iter().all(|a| public(*a)) {
        Ok(all)
    } else {
        Err(not_public())
    }
}

/// What one request brought.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Got {
    /// Its status.
    pub status: u16,
    /// Where it sends on to.
    pub location: Option<String>,
    /// `Content-Type`.
    pub kind: String,
    /// The bytes.
    pub body: Vec<u8>,
}

/// One address, without following it anywhere.
async fn get(u: reqwest::Url) -> Result<Got, Refused> {
    let host = u.host_str().unwrap_or("").to_string();
    let port = u.port_or_known_default().unwrap_or(443);
    let there: Vec<IpAddr> = match literal(&u) {
        Some(ip) => vec![ip],
        None => tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|_| no_page())?
            .map(|a| a.ip())
            .collect(),
    };
    let there: Vec<SocketAddr> = allowed(literal(&u).is_some(), there)?
        .into_iter()
        .map(|ip| SocketAddr::new(ip, port))
        .collect();
    // To the numbers just looked at: asked again, the name could lead elsewhere.
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .https_only(true)
        .resolve_to_addrs(&host, &there)
        .build()
        .map_err(|_| no_page())?;
    let mut r = http
        .get(u)
        .header("accept", "text/html,text/plain;q=0.9,*/*;q=0.1")
        .header("user-agent", "Mozilla/5.0 (compatible; CouchShip)")
        .send()
        .await
        .map_err(|_| no_page())?;
    let head = |k: &str| {
        r.headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(String::from)
    };
    let mut got = Got {
        status: r.status().as_u16(),
        location: head("location"),
        kind: head("content-type").unwrap_or_default().to_lowercase(),
        body: vec![],
    };
    if got.status != 200 {
        return Ok(got);
    }
    if r.content_length().is_some_and(|n| n > MAX_PAGE as u64) {
        return Err(too_big());
    }
    while let Some(c) = r.chunk().await.map_err(|_| no_page())? {
        if got.body.len() + c.len() > MAX_PAGE {
            return Err(too_big());
        }
        got.body.extend_from_slice(&c);
    }
    Ok(got)
}

/// The page at an address, by whatever fetches one (`get`, a stand-in in the tests).
pub async fn read<F, G>(typed: &str, now: i64, get: F) -> Result<Page, Refused>
where
    F: Fn(reqwest::Url) -> G,
    G: Future<Output = Result<Got, Refused>>,
{
    let first = address(typed)?;
    let mut u = first.clone();
    for _ in 0..=MAX_HOPS {
        let got = get(u.clone()).await?;
        if (300..400).contains(&got.status) {
            let to = got.location.as_deref().ok_or_else(no_page)?;
            // Where it leads is looked at as what was typed.
            u = address(u.join(to).map_err(|_| no_page())?.as_str())?;
            continue;
        }
        if got.status != 200 {
            return Err(no_page());
        }
        let plain = got.kind.starts_with("text/plain");
        if !plain && !got.kind.is_empty() && !got.kind.contains("html") {
            return Err(empty());
        }
        let t = decode(&got).await;
        let (title, text) = if plain { (String::new(), t) } else { words(&t) };
        if text.trim().is_empty() || text.contains('\0') {
            return Err(empty());
        }
        return Ok(Page {
            name: name(&first, &title),
            text,
            at_ms: now,
        });
    }
    Err(no_page())
}

/// The pages of a list that are new, or asked for again (`again: true`), by address. One that does
/// not come refuses the whole change: what was kept stays.
pub async fn gather(
    list: &serde_json::Value,
    known: &[String],
    now: i64,
) -> Result<Pages, Refused> {
    let mut out = Pages::new();
    let all = list.as_array().into_iter().flatten();
    for x in all {
        let p = x["path"].as_str().unwrap_or("").trim();
        if !p.contains("://") {
            continue;
        }
        let key = address(p)?.to_string();
        if out.contains_key(&key) || known.contains(&key) && x["again"] != true {
            continue;
        }
        let page = tokio::time::timeout(PATIENCE, read(&key, now, get))
            .await
            .map_err(|_| no_page())??;
        out.insert(key, page);
    }
    Ok(out)
}

/// What a page is called among the files.
fn name(u: &reqwest::Url, title: &str) -> String {
    let t: String = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = t.chars().take(60).collect();
    if !t.is_empty() && !outgoing::looks_secret(&t) && !outgoing::absolute(&t) {
        return t;
    }
    u.as_str()
        .trim_start_matches("https://")
        .trim_end_matches('/')
        .chars()
        .take(60)
        .collect()
}

/// The letters of a page: what it says it is written in, UTF-8 else. Others go through the system's
/// `iconv`.
async fn decode(g: &Got) -> String {
    let head = String::from_utf8_lossy(&g.body[..g.body.len().min(2048)]).to_lowercase();
    let after = |s: &str| {
        s.split("charset=").nth(1).map(|x| {
            x.trim_start_matches(['"', '\''])
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || "-_".contains(*c))
                .collect::<String>()
        })
    };
    let set = after(&g.kind)
        .or_else(|| after(&head))
        .filter(|s| !s.is_empty() && !["utf-8", "utf8"].contains(&s.as_str()));
    if let Some(s) = set
        && std::str::from_utf8(&g.body).is_err()
        && let Some(t) = iconv(&s, &g.body).await
    {
        return t;
    }
    String::from_utf8_lossy(&g.body).into_owned()
}

async fn iconv(from: &str, body: &[u8]) -> Option<String> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt as _;
    // What pages call GB2312 has letters of its successor in it.
    let from = if from.starts_with("gb") {
        "GB18030"
    } else {
        from
    };
    let mut c = tokio::process::Command::new("/usr/bin/iconv")
        .args(["-c", "-f", from, "-t", "UTF-8"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = c.stdin.take()?;
    let body = body.to_vec();
    let put = tokio::spawn(async move {
        let _ = stdin.write_all(&body).await;
    });
    let out = c.wait_with_output().await.ok()?;
    put.abort();
    (out.status.success() && !out.stdout.is_empty())
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Inside these nothing is read.
const SKIPPED: [&str; 10] = [
    "script", "style", "noscript", "template", "svg", "iframe", "object", "head", "title", "select",
];
/// These do not break a line.
const INLINE: [&str; 20] = [
    "a", "b", "i", "u", "s", "em", "strong", "span", "code", "small", "sub", "sup", "mark", "font",
    "abbr", "time", "label", "cite", "q", "wbr",
];

/// The title and the words of a page, its tags left out: once through from start to end.
pub fn words(html: &str) -> (String, String) {
    // ASCII only, so that the places are the same in both.
    let low = html.to_ascii_lowercase();
    let find = |from: usize, what: &str| low[from..].find(what).map(|i| from + i);
    let title = find(0, "<title")
        .and_then(|i| find(i, ">"))
        .and_then(|a| find(a, "</title").map(|b| plain(&html[a + 1..b])))
        .unwrap_or_default();
    let (mut out, mut at) = (String::new(), 0);
    // Looked for once and not found: not looked for again (a page made of unclosed tags).
    let mut open: Vec<&str> = vec![];
    while let Some(i) = find(at, "<") {
        out.push_str(&flat(&html[at..i]));
        let rest = &low[i + 1..];
        if rest.starts_with("!--") {
            at = match find(i + 4, "-->") {
                Some(e) => e + 3,
                None => low.len(),
            };
            continue;
        }
        let close = rest.starts_with('/');
        let tag: String = rest
            .trim_start_matches('/')
            .chars()
            .take(16)
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        if tag.is_empty() && !rest.starts_with(['!', '?', '/']) {
            out.push('<');
            at = i + 1;
            continue;
        }
        let Some(end) = find(i, ">") else {
            at = low.len();
            break;
        };
        at = end + 1;
        if let Some(t) = SKIPPED.iter().find(|t| **t == tag)
            && !close
            && !low[i..end].ends_with('/')
            && !open.contains(t)
        {
            // `</header>` does not end the head.
            match find(at, &format!("</{t}{}", if *t == "head" { ">" } else { "" })) {
                Some(e) => at = find(e, ">").map_or(low.len(), |e| e + 1),
                None => open.push(t),
            }
        }
        if !INLINE.contains(&tag.as_str()) {
            out.push('\n');
        }
    }
    out.push_str(&flat(&html[at.min(html.len())..]));
    let mut lines: Vec<String> = vec![];
    for l in plain(&out).lines() {
        let l = l.split_whitespace().collect::<Vec<_>>().join(" ");
        if !l.is_empty() {
            lines.push(l);
        }
    }
    (title, lines.join("\n"))
}

/// The page's own line breaks are only spaces.
fn flat(s: &str) -> String {
    s.replace(['\n', '\r', '\t'], " ")
}

/// `&amp;` and its like written out.
fn plain(s: &str) -> String {
    let (mut out, mut rest) = (String::with_capacity(s.len()), s);
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest
            .char_indices()
            .take(12)
            .find(|(_, c)| *c == ';')
            .map(|x| x.0);
        let one = end.and_then(|e| {
            let n = &rest[1..e];
            let c = match n {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" | "ensp" | "emsp" | "thinsp" => ' ',
                "mdash" => '—',
                "ndash" => '–',
                "hellip" => '…',
                "middot" => '·',
                "bull" => '•',
                "copy" => '©',
                "yen" => '¥',
                "euro" => '€',
                "pound" => '£',
                "ldquo" => '“',
                "rdquo" => '”',
                "lsquo" => '‘',
                "rsquo" => '’',
                _ => {
                    let d = n.strip_prefix('#')?;
                    let v = match d.strip_prefix(['x', 'X']) {
                        Some(h) => u32::from_str_radix(h, 16).ok()?,
                        None => d.parse().ok()?,
                    };
                    char::from_u32(v).filter(|c| !c.is_control())?
                }
            };
            Some((c, e))
        });
        match one {
            Some((c, e)) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn html(s: &str) -> Got {
        Got {
            status: 200,
            kind: "text/html; charset=utf-8".into(),
            body: s.as_bytes().to_vec(),
            ..Got::default()
        }
    }
    fn to(s: &str) -> Got {
        Got {
            status: 302,
            location: Some(s.into()),
            ..Got::default()
        }
    }

    /// The pages answered one after the other; what was asked for, and what came of it.
    async fn ask(typed: &str, answers: Vec<Got>) -> (Result<Page, Refused>, Vec<String>) {
        let (asked, left) = (Mutex::new(vec![]), Mutex::new(answers));
        let r = read(typed, 7, |u| {
            asked.lock().unwrap().push(u.to_string());
            let got = left.lock().unwrap().remove(0);
            async move { Ok(got) }
        })
        .await;
        (r, asked.into_inner().unwrap())
    }

    #[test]
    fn only_addresses_out_on_the_internet() {
        for ok in [
            "https://example.com/about?x=1#top",
            " https://example.com:8443/ ",
            "https://1.1.1.1/",
            "https://[2606:4700::1111]/",
        ] {
            assert!(address(ok).is_ok(), "{ok}");
        }
        assert_eq!(
            address("https://example.com/a#top").unwrap().as_str(),
            "https://example.com/a"
        );
        for no in [
            "",
            "example.com",
            "http://example.com/",
            "file:///etc/hosts",
            "https://localhost/",
            "https://LOCALHOST./",
            "https://x.localhost/",
            "https://printer.local/",
            "https://router/",
            "https://127.0.0.1/",
            "https://2130706433/",
            "https://0x7f.1/",
            "https://0/",
            "https://10.0.0.1/",
            "https://172.16.3.4/",
            "https://192.168.1.1/",
            "https://169.254.169.254/latest/meta-data",
            "https://100.100.100.200/",
            "https://198.18.0.1/",
            "https://[::1]/",
            "https://[::ffff:127.0.0.1]/",
            "https://[::ffff:10.0.0.1]/",
            "https://[fd00::1]/",
            "https://[fe80::1]/",
            "https://[64:ff9b::7f00:1]/",
            "https://[2002:7f00:1::]/",
            // Written to look like something else (the security check, 2026-12-12).
            "https://0177.0.0.1/",
            "https://127.1/",
            "https://0x7f000001/",
            "https://127.0.0.1./",
            "https://%31%32%37.0.0.1/",
            "https://１２７.０.０.１/",
            "https://①②⑦.0.0.1/",
            "https://127。0。0。1/",
            "https://ｌｏｃａｌｈｏｓｔ/",
            "https://localhost%2e/",
            "https://metadata.google.internal./",
            "https://example.com@127.0.0.1/",
            "https://[::]/",
            "https://[::127.0.0.1]/",
            "https://[::ffff:7f00:1]/",
            "https://[0:0:0:0:0:ffff:c0a8:101]/",
            "https://[2001:0:7f00:1::]/",
            "https://[64:ff9b:1::7f00:1]/",
            "https://[fec0::1]/",
            "https://[ff02::1]/",
            "https://255.255.255.255/",
            "https://192.0.0.192/",
            "https://ning:hunter2@example.com/",
            // Made up, and in two pieces: whole it looks like a real one to the check of the commits.
            concat!(
                "https://example.com/?token=gh",
                "p_0123456789abcdefghijABCDEFGHIJ012345"
            ),
        ] {
            assert!(address(no).is_err(), "{no}");
        }
    }

    #[test]
    fn the_numbers_of_a_name() {
        let go = |typed: bool, v: &[&str]| {
            allowed(typed, v.iter().map(|x| x.parse().unwrap()).collect())
                .map(|v| v.iter().map(ToString::to_string).collect::<Vec<_>>())
        };
        assert_eq!(go(false, &["1.1.1.1"]).unwrap(), ["1.1.1.1"]);
        // One inside is enough: which one it goes to is not ours to choose.
        for no in [
            &["1.1.1.1", "10.0.0.1"][..],
            &["127.0.0.1"],
            &["::1", "1.1.1.1"],
            &[],
        ] {
            assert!(go(false, no).is_err(), "{no:?}");
        }
        // Behind a proxy that answers for every name.
        assert_eq!(
            go(false, &["198.18.3.108", "fdfe::1"]).unwrap(),
            ["198.18.3.108"]
        );
        assert!(go(true, &["198.18.3.108"]).is_err());
    }

    #[tokio::test]
    async fn three_hops_each_looked_at() {
        let page = html("<title> 小店\n价目 </title><p>剪发 80 元"); // zh-ok
        let (r, asked) = ask(
            "https://a.com/1",
            vec![to("/2"), to("https://b.com/3"), to("4"), page.clone()],
        )
        .await;
        let r = r.unwrap();
        assert_eq!(
            (r.name.as_str(), r.text.as_str(), r.at_ms),
            ("小店 价目", "剪发 80 元", 7) // zh-ok
        );
        assert_eq!(
            asked,
            [
                "https://a.com/1",
                "https://a.com/2",
                "https://b.com/3",
                "https://b.com/4"
            ]
        );
        // A fourth is not followed.
        let (r, asked) = ask(
            "https://a.com/",
            vec![to("/1"), to("/2"), to("/3"), to("/4")],
        )
        .await;
        assert_eq!((r.unwrap_err().error, asked.len()), ("no_page", 4));
        // Sent into the network it is in, or off https: not even asked.
        for bad in [
            "http://a.com/",
            "https://192.168.1.1/",
            "//localhost/",
            "file:///etc/hosts",
        ] {
            let (r, asked) = ask("https://a.com/", vec![to(bad)]).await;
            assert_eq!((r.unwrap_err().error, asked.len()), ("bad_address", 1));
        }
    }

    #[tokio::test]
    async fn what_is_no_page() {
        let mut gone = html("not here");
        gone.status = 404;
        let mut picture = html("x");
        picture.kind = "image/png".into();
        for (g, e) in [
            (gone, "no_page"),
            (picture, "page_empty"),
            (
                html("<script>app()</script><div id=root></div>"),
                "page_empty",
            ),
        ] {
            assert_eq!(ask("https://a.com/", vec![g]).await.0.unwrap_err().error, e);
        }
        // Without a title it is called by its address.
        let (r, _) = ask("https://a.com/about/", vec![html("<p>你好")]).await; // zh-ok
        assert_eq!(r.unwrap().name, "a.com/about");
        let mut plain = html("a < b\n<b>不动</b>"); // zh-ok
        plain.kind = "text/plain".into();
        let (r, _) = ask("https://a.com/", vec![plain]).await;
        assert_eq!(r.unwrap().text, "a < b\n<b>不动</b>"); // zh-ok
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn letters_of_another_kind() {
        let mut g = html("");
        g.kind = "text/html".into();
        // "price list" in GBK.
        g.body = b"<meta charset=\"gb2312\"><p>\xbc\xdb\xc4\xbf".to_vec();
        assert_eq!(ask("https://a.com/", vec![g]).await.0.unwrap().text, "价目"); // zh-ok
    }

    /// The real thing, over the network: by hand (`-- --ignored a_real_page`).
    #[tokio::test]
    #[ignore = "needs the network"]
    async fn a_real_page() {
        let list =
            serde_json::json!([{ "path": "https://example.com/" }, { "path": "/a/file.md" }]);
        let got = gather(&list, &[], 7).await.unwrap();
        let p = &got["https://example.com/"];
        assert_eq!((got.len(), p.name.as_str()), (1, "Example Domain"));
        assert!(p.text.contains("documentation"), "{}", p.text);
        // There already: not asked for again.
        let known = ["https://example.com/".to_string()];
        assert!(gather(&list, &known, 7).await.unwrap().is_empty());
    }

    #[test]
    fn the_words_of_a_page() {
        let (t, w) = words(
            "<html><head><title>A &amp; B</title><style>p{}</style></head><body><header>\u{5c0f}\u{5e97}</header>\
             <!-- \u{4e0d}\u{8981} --><p>\u{526a}\u{53d1}&nbsp;&#56;0\n\u{5143} <b>\u{8d77}</b></p><script>if (a < b) x('<p>')</script>\
             <ul><li>\u{70eb}\u{53d1}<li>\u{67d3}\u{53d1}</ul>3 < 5 &bogus; &#x4f60;</body></html>",
        );
        assert_eq!(t, "A & B");
        assert_eq!(w, "小店\n剪发 80 元 起\n烫发\n染发\n3 < 5 &bogus; 你"); // zh-ok
        // Made to be slow: done at once.
        let at = std::time::Instant::now();
        for s in ["<script>", "<", "<!--", "<svg ", "&", "<title"] {
            words(&s.repeat(MAX_PAGE / s.len()));
        }
        assert!(at.elapsed() < crate::ci_time::scaled(Duration::from_secs(20)));
    }
}
