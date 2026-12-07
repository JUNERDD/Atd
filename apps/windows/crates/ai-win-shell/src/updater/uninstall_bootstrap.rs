use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
};
use windows::Win32::System::SystemInformation::GetSystemDirectoryW;

// The outside-root system process owns the temporary native worker, waits for its actual
// outcome, and removes it after it exits. Windows PowerShell's script execution policy and
// publisher stores are untouched. All target mutations are performed by the signed worker.
pub(super) fn command(current: &Path, silent: bool) -> Result<String, String> {
    let pin = option_env!("ATD_WINDOWS_PUBLISHER_SHA256")
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Missing uninstall signing pin.")?;
    for_leaf(current, silent, pin)
}

pub(super) fn for_leaf(current: &Path, silent: bool, pin: &str) -> Result<String, String> {
    fn literal(path: &Path) -> Result<String, String> {
        let path = path.to_str().ok_or("Invalid Windows installation path.")?;
        if path.chars().any(|c| c == '"' || c.is_control()) {
            return Err("Invalid Windows installation path.".into());
        }
        Ok(format!("'{}'", path.replace('\'', "''")))
    }
    let mut buf = vec![0u16; 32768];
    // SAFETY: The system directory is read into a bounded live UTF-16 buffer.
    let n = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    if n == 0 || n >= buf.len() {
        return Err("Cannot find Windows PowerShell.".into());
    }
    let host = PathBuf::from(OsString::from_wide(&buf[..n]))
        .join(r"WindowsPowerShell\v1.0\powershell.exe");
    let source = literal(&current.join("atd-install-integration.exe"))?;
    let root = literal(current.parent().ok_or("Missing install root.")?)?;
    let flag = if silent { " '--silent'" } else { "" };
    let code = format!(
        concat!(
            "$ErrorActionPreference='Stop'; $exit=1; $tmp=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()); ",
            "$file=Join-Path $tmp 'atd-uninstall.exe'; $created=$false; try {{ $null=New-Item -Path $tmp -ItemType Directory -ErrorAction Stop; $created=$true; ",
            "Copy-Item -LiteralPath {source} -Destination $file -ErrorAction Stop; $held=[IO.File]::Open($file,'Open','Read','Read'); ",
            "try {{ $sig=Get-AuthenticodeSignature -LiteralPath $file; ",
            "if ($sig.Status -ne 'Valid' -or [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($sig.SignerCertificate.RawData)).Replace('-','') -ine '{pin}') {{throw 'Unverified Atd uninstall worker'}}; ",
            "& $file '--uninstall-target' {root}{flag} | Out-Host; $exit=$LASTEXITCODE ",
            "}} finally {{ $held.Dispose() }} }} finally {{ if ($created -and (Test-Path -LiteralPath $file)) {{Remove-Item -LiteralPath $file -Force}}; ",
            "if ($created -and (Test-Path -LiteralPath $tmp)) {{Remove-Item -LiteralPath $tmp}} }}; exit $exit"
        ),
        source = source,
        root = root,
        pin = pin,
        flag = flag
    );
    Ok(format!(
        r#""{}" -NoProfile -NonInteractive -Command "{}""#,
        host.display(),
        code
    ))
}
