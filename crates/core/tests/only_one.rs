//! One core per data folder: after an update the old and the new core ran side by side with one
//! identity and took the relay from each other every minute.

use pocketpane_core::daemon::only_one;
use std::time::Duration;

fn folder(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("cs-only-one-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[tokio::test]
async fn a_second_core_on_the_same_folder_gives_up() {
    let d = folder("second");
    let first = only_one(&d, Duration::ZERO).await.unwrap();
    assert!(first.is_some());
    assert!(
        only_one(&d, Duration::from_millis(250))
            .await
            .unwrap()
            .is_none()
    );
    // Another folder has nothing to do with it.
    assert!(
        only_one(&folder("other"), Duration::ZERO)
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn the_next_core_takes_over_once_the_one_before_is_gone() {
    let d = folder("next");
    let first = only_one(&d, Duration::ZERO).await.unwrap().unwrap();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        drop(first);
    });
    assert!(
        only_one(&d, Duration::from_secs(5))
            .await
            .unwrap()
            .is_some()
    );
}
