//! Values the pairing service ([`crate::pairing`]) reads or writes in the form older versions used.

/// What older account servers say when this device was removed from the account (before they
/// sent `reason: device_removed`).
pub const REMOVED_MESSAGE_ZH: &str = "这台设备已经移出账号";

/// The official server's name as the pairing state sends it to the Mac: the Mac turns exactly
/// this (or "CouchShip") into the product's current name.
pub const OFFICIAL_SERVER_NAME: &str = "CouchShip 官方";
