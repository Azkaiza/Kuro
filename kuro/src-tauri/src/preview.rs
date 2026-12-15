//! Vista previa de HTML. El documento se sirve desde un protocolo propio porque un `srcdoc`
//! heredaría la CSP de la app; la suya permite los scripts de la página y ninguna red.

use crate::files::Access;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::http::{Request, Response};
use tauri::ipc;
use tauri::{AppHandle, Manager, State};

pub const SCHEME: &str = "kuro-preview";
const CSP: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data:; style-src 'unsafe-inline' data:; \
img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; \
sandbox allow-scripts allow-forms allow-modals";
const MAX_DOCUMENT: usize = 30 * 1024 * 1024;
const MAX_ASSET: u64 = 5 * 1024 * 1024;
const ASSETS: [&str; 14] = ["css", "js", "mjs", "png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "woff", "woff2", "ttf", "otf"];

#[derive(Default)]
pub struct Preview(Mutex<(u32, String)>);

/// Guarda el documento que se va a mostrar y devuelve su número.
#[tauri::command]
pub fn preview_set(preview: State<'_, Preview>, html: String) -> Result<u32, String> {
    if html.len() > MAX_DOCUMENT {
        return Err("La vista previa supera 30 MB".into());
    }
    let mut current = preview.0.lock().map_err(|_| "Estado interno dañado".to_string())?;
    *current = (current.0.wrapping_add(1), html);
    Ok(current.0)
}

pub fn serve(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let wanted = request.uri().path().trim_start_matches('/');
    let body = app
        .state::<Preview>()
        .0
        .lock()
        .ok()
        .filter(|current| current.0.to_string() == wanted)
        .map(|current| current.1.clone().into_bytes());
    Response::builder()
        .status(if body.is_some() { 200 } else { 404 })
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", CSP)
        .header("Cache-Control", "no-store")
        .body(body.unwrap_or_else(|| b"<!doctype html><p>Not available in preview</p>".to_vec()))
        .unwrap_or_default()
}

/// Un recurso solo puede ser un tipo web dentro de la carpeta del documento o de su proyecto.
fn allowed_asset(real: &Path, document: &Path, root: Option<&Path>) -> bool {
    let kind_ok = real
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ASSETS.iter().any(|known| known.eq_ignore_ascii_case(ext)));
    let inside = document.parent().is_some_and(|dir| real.starts_with(dir)) || root.is_some_and(|root| real.starts_with(root));
    kind_ok && inside
}

#[tauri::command]
pub async fn preview_asset(access: State<'_, Access>, document: String, path: String) -> Result<ipc::Response, String> {
    let document = access.check(&document)?;
    let root = access.root_of(&document);
    let wanted = PathBuf::from(&path);
    // Las rutas de red podrían filtrar datos con solo consultarlas.
    if path.starts_with(r"\\") || path.starts_with("//") || !wanted.is_absolute() {
        return Err("Ruta no válida".into());
    }
    let real = match dunce::canonicalize(&wanted) {
        Ok(real) => real,
        Err(error) => {
            // Aún no existe: se vigila por si se crea.
            if let (Some(Ok(parent)), Some(name)) = (wanted.parent().map(dunce::canonicalize), wanted.file_name()) {
                let future = parent.join(name);
                if allowed_asset(&future, &document, root.as_deref()) {
                    access.allow_watch(&future);
                }
            }
            return Err(error.to_string());
        }
    };
    if !allowed_asset(&real, &document, root.as_deref()) {
        return Err("Recurso fuera de la carpeta del documento".into());
    }
    access.allow_watch(&real);
    if std::fs::metadata(&real).map_err(|error| error.to_string())?.len() > MAX_ASSET {
        return Err("El recurso supera 5 MB".into());
    }
    std::fs::read(&real).map(ipc::Response::new).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assets_are_limited_to_web_files_near_the_document() {
        let document = Path::new(r"C:\site\pages\index.html");
        let root = Path::new(r"C:\site");
        let ok = |path: &str, root: Option<&Path>| allowed_asset(Path::new(path), document, root);
        assert!(ok(r"C:\site\pages\css\App.CSS", None));
        assert!(ok(r"C:\site\shared.js", Some(root)));
        assert!(!ok(r"C:\site\shared.js", None));
        assert!(!ok(r"C:\other\a.css", Some(root)));
        assert!(!ok(r"C:\site\pages\.env", Some(root)));
        assert!(!ok(r"C:\site\pages\secret.json", Some(root)));
    }
}
