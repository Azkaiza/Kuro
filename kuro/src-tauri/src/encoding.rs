//! Codificaciones de texto: detectar al abrir y volver a escribir los mismos bytes.

use encoding_rs::WINDOWS_1252;

pub const UTF8: &str = "utf-8";
const UTF16_LE: &str = "utf-16le";
const UTF16_BE: &str = "utf-16be";
const LATIN: &str = "windows-1252";
const BOM: char = '\u{feff}';
const SAMPLE: usize = 8192;

pub struct Decoded {
    /// Sin BOM; los finales de línea, tal cual.
    pub text: String,
    pub bom: bool,
    pub encoding: &'static str,
}

/// Controles que solo aparecen en binarios: todos salvo tabulador, saltos, avance de página y Esc.
fn is_binary_char(c: char) -> bool {
    c < ' ' && !matches!(c, '\t' | '\n' | '\r' | '\x0c' | '\x1b')
}

fn utf16(bytes: &[u8], little: bool) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units = bytes.chunks_exact(2).map(|pair| {
        let pair = [pair[0], pair[1]];
        if little {
            u16::from_le_bytes(pair)
        } else {
            u16::from_be_bytes(pair)
        }
    });
    let text = char::decode_utf16(units).collect::<Result<String, _>>().ok()?;
    (!text.chars().any(is_binary_char)).then_some(text)
}

/// UTF-16 sin BOM: en texto occidental, uno de cada dos bytes es cero, siempre el mismo.
/// Devuelve si es little-endian.
fn guess_utf16(bytes: &[u8]) -> Option<bool> {
    let sample = &bytes[..bytes.len().min(SAMPLE) & !1];
    let zeros = |start: usize| sample.iter().skip(start).step_by(2).filter(|b| **b == 0).count();
    let (even, odd, half) = (zeros(0), zeros(1), sample.len() / 2);
    if even == 0 && odd * 10 > half * 3 {
        Some(true)
    } else if odd == 0 && even * 10 > half * 3 {
        Some(false)
    } else {
        None
    }
}

/// `None` si es un archivo binario.
pub fn decode(bytes: Vec<u8>) -> Option<Decoded> {
    let marked = match bytes.get(..2) {
        Some([0xff, 0xfe]) => Some(true),
        Some([0xfe, 0xff]) => Some(false),
        _ => None,
    };
    let has_nul = bytes.iter().take(SAMPLE).any(|byte| *byte == 0);
    if let Some(little) = marked.or_else(|| has_nul.then(|| guess_utf16(&bytes)).flatten()) {
        let body = if marked.is_some() { &bytes[2..] } else { &bytes[..] };
        let text = utf16(body, little)?;
        let encoding = if little { UTF16_LE } else { UTF16_BE };
        return Some(Decoded { text, bom: marked.is_some(), encoding });
    }
    if has_nul {
        return None;
    }
    match String::from_utf8(bytes) {
        Ok(mut text) => {
            let bom = text.starts_with(BOM);
            if bom {
                text.remove(0);
            }
            Some(Decoded { text, bom, encoding: UTF8 })
        }
        Err(error) => {
            let bytes = error.into_bytes();
            if bytes.iter().any(|b| is_binary_char(*b as char)) {
                return None;
            }
            // Todo byte tiene un carácter en windows-1252 (superconjunto de Latin-1).
            let (text, _) = WINDOWS_1252.decode_without_bom_handling(&bytes);
            Some(Decoded { text: text.into_owned(), bom: false, encoding: LATIN })
        }
    }
}

/// Falla en vez de escribir un sustituto cuando un carácter no cabe en la codificación.
pub fn encode(text: &str, bom: bool, encoding: &str) -> Result<Vec<u8>, String> {
    match encoding {
        UTF16_LE | UTF16_BE => {
            let little = encoding == UTF16_LE;
            let mark = bom.then_some(0xfeffu16);
            Ok(mark
                .into_iter()
                .chain(text.encode_utf16())
                .flat_map(|unit| if little { unit.to_le_bytes() } else { unit.to_be_bytes() })
                .collect())
        }
        LATIN => {
            let (bytes, _, failed) = WINDOWS_1252.encode(text);
            if !failed {
                return Ok(bytes.into_owned());
            }
            let bad = text
                .chars()
                .find(|c| WINDOWS_1252.encode(c.encode_utf8(&mut [0; 4])).2)
                .unwrap_or('?');
            Err(format!("Este archivo está en Windows-1252 y no admite el carácter «{bad}»; no se ha guardado"))
        }
        UTF8 => {
            let mut out = String::with_capacity(text.len() + 3);
            if bom {
                out.push(BOM);
            }
            out.push_str(text);
            Ok(out.into_bytes())
        }
        other => Err(format!("Codificación desconocida: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Escribe, abre, guarda sin cambios y compara byte a byte.
    fn round_trip(name: &str, original: &[u8]) -> Decoded {
        let path = std::env::temp_dir().join(format!("kuro_enc_{}_{name}", std::process::id()));
        std::fs::write(&path, original).unwrap();
        let file = decode(std::fs::read(&path).unwrap()).expect("no es binario");
        std::fs::write(&path, encode(&file.text, file.bom, file.encoding).unwrap()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), original, "{name}");
        std::fs::remove_file(path).unwrap();
        file
    }

    #[test]
    fn latin1_opens_and_saves_without_losing_bytes() {
        let file = round_trip("latin", b"ni\xf1o = 'caf\xe9'\r\n\x80 \x81 \x9d fin\r\n");
        assert_eq!(file.encoding, "windows-1252");
        assert!(file.text.starts_with("niño = 'café'"));
        // Todos los bytes imprimibles van y vuelven.
        let all: Vec<u8> = (0x20..=0xff).collect();
        assert_eq!(round_trip("latin_all", &all).encoding, "windows-1252");
    }

    #[test]
    fn utf16_keeps_byte_order_and_bom() {
        let text = "año = 1 — 🎌\r\nfin\r\n";
        for (encoding, bom) in [("utf-16le", true), ("utf-16be", true), ("utf-16le", false), ("utf-16be", false)] {
            let original = encode(text, bom, encoding).unwrap();
            let file = round_trip(&format!("{encoding}_{bom}"), &original);
            assert_eq!((file.encoding, file.bom, file.text.as_str()), (encoding, bom, text));
        }
    }

    #[test]
    fn utf8_is_still_utf8() {
        assert_eq!(round_trip("utf8", "ñ\n".as_bytes()).encoding, "utf-8");
        assert!(round_trip("utf8_bom", "\u{feff}a".as_bytes()).bom);
    }

    #[test]
    fn binaries_are_refused() {
        assert!(decode(vec![0x89, b'P', b'N', b'G', 0, 0, 0, 13]).is_none());
        assert!(decode(vec![0xff, 0x01, 0x02, 0x80]).is_none());
        assert!(decode(vec![0xff, 0xfe, 0x00]).is_none());
    }

    #[test]
    fn a_character_outside_the_encoding_is_not_replaced() {
        let error = encode("precio: 5 → 6", false, "windows-1252").unwrap_err();
        assert!(error.contains('→'));
        assert!(encode("x", false, "shift-jis").is_err());
    }
}
