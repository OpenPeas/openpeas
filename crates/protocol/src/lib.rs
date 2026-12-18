//! What CouchShip's parts say to each other: the desktop and the phone over the relay,
//! and the plugin and the desktop on the same machine.
//!
//! The protocol document (docs/protocol.md) and docs/protocol/ (schemas, samples, vectors) are
//! the source of these formats, not this crate: the phone (TypeScript) and this crate are both
//! tested against the same samples, so neither can drift from them.
//!
//! Compatibility: adding a field or a message type keeps the version; changing a meaning or
//! removing anything raises it. Unknown fields are ignored. An unknown message type is answered
//! with "unsupported", never dropped, so the sender is not left waiting.

pub mod bridge;
pub mod pairing;
pub mod sync;

/// A range of protocol versions, both ends included.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Versions {
    /// Oldest version spoken.
    pub min: u32,
    /// Newest version spoken.
    pub max: u32,
}

/// The versions this build speaks.
pub const SUPPORTED: Versions = Versions { min: 1, max: 1 };

impl Versions {
    /// The newest version both sides speak, or `None` when they share none
    /// (then the older side is told to upgrade).
    pub fn agree(self, other: Versions) -> Option<u32> {
        let newest = self.max.min(other.max);
        (newest >= self.min.max(other.min)).then_some(newest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_newest_shared_version() {
        let old = Versions { min: 1, max: 2 };
        let new = Versions { min: 2, max: 4 };
        assert_eq!(old.agree(new), Some(2));
        assert_eq!(new.agree(old), Some(2));
    }

    #[test]
    fn no_shared_version_means_no_agreement() {
        assert_eq!(
            Versions { min: 1, max: 1 }.agree(Versions { min: 2, max: 3 }),
            None
        );
    }
}
