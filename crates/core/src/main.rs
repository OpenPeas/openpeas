//! `couchship-core`: the resident desktop program.
//!
//! - `couchship-core run --config <file>`: the core (store, plugin socket, relay, timers).
//! - `couchship-core hook`: the plain PermissionRequest hook for windows without the plugin.
//! - `couchship-core test-stdio`: the test transport for the phone's sync scenario tests (C4).

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        // The plain fallback hook (C21): Claude Code runs it for PermissionRequest.
        Some("hook") => std::process::exit(pocketpane_core::hookcmd::run()),
        Some("test-stdio") => {
            if let Err(e) = pocketpane_core::testio::run() {
                eprintln!("test-stdio: {e}");
                std::process::exit(1);
            }
        }
        Some("run") => {
            let path = match (args.get(2).map(String::as_str), args.get(3)) {
                (Some("--config"), Some(p)) => p.clone(),
                _ => usage(),
            };
            let cfg = std::fs::read_to_string(&path)
                .map_err(|e| e.to_string())
                .and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string()));
            let cfg = match cfg {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("config {path}: {e}");
                    std::process::exit(2);
                }
            };
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("a tokio runtime");
            if let Err(e) = rt.block_on(pocketpane_core::daemon::run(cfg)) {
                eprintln!("core: {e}");
                std::process::exit(1);
            }
        }
        Some("pairing-stdio") => {
            let cfg = args.get(2).cloned().unwrap_or_default();
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("a tokio runtime");
            if let Err(e) = rt.block_on(pocketpane_core::pairing::stdio::run(&cfg)) {
                eprintln!("pairing-stdio: {e}");
                std::process::exit(1);
            }
        }
        Some("pairing-tool") => match pocketpane_core::pairing::stdio::tool(&args[2..]) {
            Ok(v) => println!("{v}"),
            Err(e) => {
                eprintln!("pairing-tool: {e}");
                std::process::exit(1);
            }
        },
        _ => usage(),
    }
}

fn usage() -> ! {
    eprintln!(
        "usage: couchship-core run --config <file> | test-stdio | pairing-stdio <config> | pairing-tool <command>"
    );
    std::process::exit(2);
}
