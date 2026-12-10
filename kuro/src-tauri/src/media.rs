use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    pub active: bool,
    pub app: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub artwork: Option<String>,
    pub artwork_changed: bool,
}

struct MediaWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static WORKER: Mutex<Option<MediaWorker>> = Mutex::new(None);

const PS_SCRIPT: &str = r#"
$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(3000) | Out-Null
  if ($netTask.IsCompleted -and -not $netTask.IsFaulted) { return $netTask.Result }
  return $null
}

[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IInputStream,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null

$asStreamMethod = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [type[]]@([Windows.Storage.Streams.IInputStream]))
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$lastKey = ""

function Pick-Session {
  if ($null -eq $mgr) { return $null }
  try {
    $sessions = $mgr.GetSessions()
    foreach ($s in $sessions) {
      $id = $s.SourceAppUserModelId
      if ($id -and ($id -match 'AppleMusic|iTunes')) { return $s }
    }
  } catch {}
  try { return $mgr.GetCurrentSession() } catch { return $null }
}

function Read-Artwork($thumb) {
  if ($null -eq $thumb -or $null -eq $script:asStreamMethod) { return $null }
  try {
    $stream = Await ($thumb.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if ($null -eq $stream) { return $null }
    $ct = ""
    try { $ct = [string]$stream.ContentType } catch {}
    $netStream = $script:asStreamMethod.Invoke($null, @($stream))
    $ms = New-Object System.IO.MemoryStream
    $netStream.CopyTo($ms)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $netStream.Dispose()
    if ($bytes.Length -gt 0 -and $bytes.Length -lt 4000000) {
      if (-not $ct) {
        if ($bytes.Length -ge 4 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50) { $ct = "image/png" }
        elseif ($bytes.Length -ge 4 -and $bytes[0] -eq 0x52 -and $bytes[1] -eq 0x49) { $ct = "image/webp" }
        else { $ct = "image/jpeg" }
      }
      return "data:$ct;base64," + [Convert]::ToBase64String($bytes)
    }
  } catch {}
  return $null
}

function Get-Status($forceArt) {
  $s = Pick-Session
  if ($null -eq $s) {
    $script:lastKey = ""
    return @{ active = $false; app = ""; title = ""; artist = ""; album = ""; playing = $false; artwork = $null; artworkChanged = $true }
  }
  $props = $null
  try { $props = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) } catch {}
  $pb = $null
  try { $pb = $s.GetPlaybackInfo() } catch {}
  $tl = $null
  try { $tl = $s.GetTimelineProperties() } catch {}
  $posSecs = 0.0
  $durSecs = 0.0
  if ($null -ne $tl) {
    try {
      $posSecs = [Math]::Max(0.0, $tl.Position.TotalSeconds)
      $durSecs = [Math]::Max(0.0, $tl.EndTime.TotalSeconds)
    } catch {}
  }
  $app = if ($s.SourceAppUserModelId) { [string]$s.SourceAppUserModelId } else { "" }
  $title = if ($props -and $props.Title) { [string]$props.Title } else { "" }
  $artist = if ($props -and $props.Artist) { [string]$props.Artist } else { "" }
  $album = if ($props -and $props.AlbumTitle) { [string]$props.AlbumTitle } else { "" }
  $playing = ($null -ne $pb -and $pb.PlaybackStatus.ToString() -eq "Playing")
  $key = "$app|$title|$artist"
  $artChanged = $false
  $art = $null
  if ($forceArt -or $key -ne $script:lastKey) {
    $script:lastKey = $key
    $artChanged = $true
    if ($props -and $props.Thumbnail) {
      $art = Read-Artwork $props.Thumbnail
    }
  }
  return @{
    active = ($title.Length -gt 0 -or $playing)
    app = $app
    title = $title
    artist = $artist
    album = $album
    playing = $playing
    positionSecs = $posSecs
    durationSecs = $durSecs
    artwork = $art
    artworkChanged = $artChanged
  }
}

Write-Output "READY"
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $cmd = $line.Trim()
  if ($cmd -eq "EXIT") { break }
  $s = Pick-Session
  try {
    if ($s) {
      if ($cmd -eq "TOGGLE") {
        Await ($s.TryTogglePlayPauseAsync()) ([bool]) | Out-Null
        Start-Sleep -Milliseconds 120
      } elseif ($cmd -eq "NEXT") {
        Await ($s.TrySkipNextAsync()) ([bool]) | Out-Null
        Start-Sleep -Milliseconds 180
      } elseif ($cmd -match "^SEEK (\d+)$") {
        Await ($s.TryChangePlaybackPositionAsync([long]$Matches[1])) ([bool]) | Out-Null
        Start-Sleep -Milliseconds 120
      } elseif ($cmd -eq "PREV") {
        Await ($s.TrySkipPreviousAsync()) ([bool]) | Out-Null
        Start-Sleep -Milliseconds 180
      }
    }
  } catch {}
  $force = ($cmd -eq "STATUS_FULL")
  $res = Get-Status $force
  Write-Output ($res | ConvertTo-Json -Compress)
  [Console]::Out.Flush()
}
"#;

#[cfg(windows)]
fn spawn_worker() -> Result<MediaWorker, String> {
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_SCRIPT])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start media worker: {e}"))?;
    let stdin = child.stdin.take().ok_or("No stdin for media worker")?;
    let stdout = child.stdout.take().ok_or("No stdout for media worker")?;
    let mut reader = BufReader::new(stdout);

    let mut ready = String::new();
    reader
        .read_line(&mut ready)
        .map_err(|e| format!("Media worker init failed: {e}"))?;
    if !ready.trim().eq("READY") {
        return Err(format!("Unexpected media worker greeting: {}", ready.trim()));
    }

    Ok(MediaWorker {
        child,
        stdin,
        stdout: reader,
    })
}

#[cfg(windows)]
fn send_worker_cmd(cmd: &str) -> Result<MediaState, String> {
    let mut guard = WORKER.lock().map_err(|_| "Media worker lock poisoned".to_string())?;
    if guard.is_none() {
        *guard = Some(spawn_worker()?);
    }

    let attempt = |w: &mut MediaWorker| -> Result<MediaState, String> {
        writeln!(w.stdin, "{cmd}").map_err(|e| format!("Write failed: {e}"))?;
        w.stdin.flush().map_err(|e| format!("Flush failed: {e}"))?;
        let mut line = String::new();
        let n = w.stdout.read_line(&mut line).map_err(|e| format!("Read failed: {e}"))?;
        if n == 0 {
            return Err("Media worker closed".into());
        }
        let cleaned = line.trim_start_matches('\u{feff}').trim();
        serde_json::from_str::<MediaState>(cleaned)
            .map_err(|e| format!("Invalid media JSON: {e}"))
    };

    match attempt(guard.as_mut().unwrap()) {
        Ok(state) => Ok(state),
        Err(_) => {
            *guard = Some(spawn_worker()?);
            attempt(guard.as_mut().unwrap())
        }
    }
}

#[cfg(not(windows))]
fn send_worker_cmd(_cmd: &str) -> Result<MediaState, String> {
    Ok(MediaState::default())
}

pub fn stop_worker() {
    if let Ok(mut guard) = WORKER.lock() {
        if let Some(mut w) = guard.take() {
            let _ = writeln!(w.stdin, "EXIT");
            let _ = w.stdin.flush();
            let _ = w.child.kill();
        }
    }
}

#[tauri::command]
pub async fn media_stop() {
    let _ = tauri::async_runtime::spawn_blocking(stop_worker).await;
}

#[tauri::command]
pub async fn media_status(full: Option<bool>) -> Result<MediaState, String> {
    let cmd = if full.unwrap_or(false) { "STATUS_FULL" } else { "STATUS" };
    tauri::async_runtime::spawn_blocking(move || send_worker_cmd(cmd))
        .await
        .map_err(|e| format!("Media task failed: {e}"))?
}

#[tauri::command]
pub async fn media_action(action: String, position: Option<f64>) -> Result<MediaState, String> {
    let cmd = match action.as_str() {
        "toggle" => "TOGGLE".to_string(),
        "next" => "NEXT".to_string(),
        "prev" => "PREV".to_string(),
        // SMTC cuenta en intervalos de 100 ns.
        "seek" => format!("SEEK {}", (position.unwrap_or(0.0).clamp(0.0, 86_400.0) * 1e7) as u64),
        _ => return Err("Unknown media action".into()),
    };
    tauri::async_runtime::spawn_blocking(move || send_worker_cmd(&cmd))
        .await
        .map_err(|e| format!("Media action failed: {e}"))?
}
