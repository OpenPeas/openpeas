//! The QR code of the pairing payload: error correction M (as the Node version), drawn as SVG.

use qrcode::{EcLevel, QrCode};

/// The code's modules (dark = true), row by row, and its version; `Err` when the text is too long.
pub fn modules(text: &str) -> Result<(usize, Vec<Vec<bool>>), String> {
    let q = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::M)
        .map_err(|e| e.to_string())?;
    let w = q.width();
    let colors = q.to_colors();
    let rows = colors
        .chunks(w)
        .map(|r| r.iter().map(|c| *c == qrcode::Color::Dark).collect())
        .collect();
    let version = match q.version() {
        qrcode::Version::Normal(v) => v as usize,
        qrcode::Version::Micro(v) => v as usize,
    };
    Ok((version, rows))
}

/// An SVG, starting at `<svg`, with a `viewBox`.
pub fn svg(text: &str) -> Result<String, String> {
    let q = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::M)
        .map_err(|e| e.to_string())?;
    let s = q
        .render::<qrcode::render::svg::Color>()
        .quiet_zone(true)
        .min_dimensions(240, 240)
        .build();
    // The renderer puts an XML declaration first; the page embeds the element.
    Ok(s.find("<svg").map(|i| s[i..].to_string()).unwrap_or(s))
}
