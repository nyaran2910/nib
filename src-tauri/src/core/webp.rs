//! WebP encoding. The web views on Apple devices can show WebP but not write it: asked for one, they
//! hand back a PNG.

use std::io::Cursor;

/// Turns an 8-bit RGB or RGBA PNG, as a canvas makes it, into WebP. `quality` (0-100) is for lossy only.
pub fn from_png(png: &[u8], lossless: bool, quality: u8) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(Cursor::new(png));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|e| format!("Not a PNG: {e}"))?;
    let size = reader.output_buffer_size().ok_or("The image is too large")?;
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels).map_err(|e| format!("Damaged PNG: {e}"))?;
    let pixels = &pixels[..frame.buffer_size()];
    let encoder = match frame.color_type {
        png::ColorType::Rgba => webp::Encoder::from_rgba(pixels, frame.width, frame.height),
        png::ColorType::Rgb => webp::Encoder::from_rgb(pixels, frame.width, frame.height),
        other => return Err(format!("Cannot convert {other:?} images")),
    };
    encoder
        .encode_simple(lossless, f32::from(quality.min(100)))
        .map(|webp| webp.to_vec())
        .map_err(|e| format!("The image cannot be converted to WebP: {e:?}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gradient(size: u32) -> (Vec<u8>, Vec<u8>) {
        let pixels: Vec<u8> = (0..size * size)
            .flat_map(|i| {
                let (x, y) = (i % size, i / size);
                [(x * 3) as u8, (y * 5) as u8, ((x * y) / 7) as u8, 255]
            })
            .collect();
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, size, size);
        encoder.set_color(png::ColorType::Rgba);
        encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
        (pixels, png)
    }

    #[test]
    fn lossless_keeps_every_pixel_and_lossy_is_smaller() {
        let (pixels, png) = gradient(128);
        let lossless = from_png(&png, true, 85).unwrap();
        let decoded = webp::Decoder::new(&lossless).decode().unwrap();
        let kept: Vec<u8> = if decoded.is_alpha() {
            decoded.to_vec()
        } else {
            decoded.chunks(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect()
        };
        assert_eq!(kept, pixels);

        let lossy = from_png(&png, false, 85).unwrap();
        let rough = from_png(&png, false, 20).unwrap();
        assert!(lossy.starts_with(b"RIFF") && &lossy[8..12] == b"WEBP");
        assert!(rough.len() < lossy.len());
        assert!(from_png(b"not a picture", false, 85).is_err());
    }
}
