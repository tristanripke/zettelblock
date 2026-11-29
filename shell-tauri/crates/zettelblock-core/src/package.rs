//! Starts outside a packaged parent (ARCHITECTURE.md 18.3).
//!
//! An agent in a packaged (MSIX) app, for example the Claude desktop app,
//! runs zblock inside that package. A process that zblock starts inherits the
//! package: Windows then redirects its AppData and HKCU writes into the
//! package, and the app reads and writes a copy of its settings that the
//! user's own app never sees. So, inside a package, the program starts
//! through the desktop shell (the running Explorer). The shell starts it as
//! the user, outside the package.
//!
//! The shell does not pass the environment, so a development or test
//! instance goes with the argument `--instance=<name>`.

/// The argument that names the instance when the environment cannot.
pub const INSTANCE_ARG: &str = "--instance=";

/// The argument of a start that the app made itself through the shell, so
/// it never starts itself again.
pub const RELAUNCHED_ARG: &str = "--relaunched";

/// True when this process runs inside a package container: it has the
/// identity of a package (MSIX), or Windows redirects its AppData writes
/// into a package. The Claude desktop app starts its terminals without a
/// package identity, but their AppData writes still go into its package
/// (found in a test run), so the redirection check is necessary.
pub fn in_package() -> bool {
    imp::has_package_identity() || appdata_writes_redirected()
}

/// Writes an empty marker file into %APPDATA% and looks for it in the
/// `LocalCache\Roaming` folder of each package of the user. Found there
/// means: Windows redirects the AppData of this process into that package.
/// The marker goes away at once. No admin rights are necessary.
pub fn appdata_writes_redirected() -> bool {
    use std::path::Path;
    let (Some(appdata), Some(local)) = (std::env::var_os("APPDATA"), std::env::var_os("LOCALAPPDATA")) else { return false };
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let name = format!("zettelblock-package-probe-{}-{nanos}.tmp", std::process::id());
    let marker = Path::new(&appdata).join(&name);
    if std::fs::write(&marker, b"").is_err() {
        return false;
    }
    let found = std::fs::read_dir(Path::new(&local).join("Packages"))
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| entry.path().join("LocalCache").join("Roaming").join(&name).exists());
    let _ = std::fs::remove_file(&marker);
    found
}

/// Starts `program` with `args` through the desktop shell, so it runs
/// outside any package. `dir` is its working folder.
pub fn start_through_shell(program: &str, args: &str, dir: &str) -> Result<(), String> {
    imp::start_through_shell(program, args, dir)
}

/// The arguments of a start through the shell: the instance, if one is set,
/// and then the other arguments, each quoted.
pub fn shell_args(instance: Option<&str>, rest: &[String]) -> String {
    let mut out: Vec<String> = Vec::new();
    if let Some(i) = instance {
        out.push(format!("{INSTANCE_ARG}{i}"));
    }
    out.extend(rest.iter().map(|a| if a.contains(' ') || a.is_empty() { format!("\"{a}\"") } else { a.clone() }));
    out.join(" ")
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    use windows::Win32::System::Com::{
        CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, IServiceProvider,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Shell::{
        IShellBrowser, IShellDispatch2, IShellFolderViewDual, IShellView, IShellWindows, SID_STopLevelBrowser, SVGIO_BACKGROUND,
        SWC_DESKTOP, SWFO_NEEDDISPATCH, ShellWindows,
    };
    use windows::core::{BSTR, Interface};

    pub fn has_package_identity() -> bool {
        let mut len = 0u32;
        // SAFETY: a length query with no buffer, so the call writes only `len`.
        let result = unsafe { GetCurrentPackageFullName(&mut len, None) };
        result != APPMODEL_ERROR_NO_PACKAGE
    }

    pub fn start_through_shell(program: &str, args: &str, dir: &str) -> Result<(), String> {
        // SAFETY: COM calls on this thread, between CoInitializeEx and CoUninitialize.
        unsafe {
            let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
            let result = run(program, args, dir);
            if initialized {
                CoUninitialize();
            }
            result.map_err(|e| format!("The desktop shell cannot start {program}: {e}"))
        }
    }

    /// The shell of the desktop: ShellWindows, its desktop window, the view of
    /// the desktop, and its Shell.Application object (IShellDispatch2).
    unsafe fn run(program: &str, args: &str, dir: &str) -> windows::core::Result<()> {
        unsafe {
            let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
            let empty = VARIANT::default();
            let mut hwnd = 0i32;
            let desktop: IDispatch = windows.FindWindowSW(&empty, &empty, SWC_DESKTOP, &mut hwnd, SWFO_NEEDDISPATCH)?;
            let provider: IServiceProvider = desktop.cast()?;
            let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
            let view: IShellView = browser.QueryActiveShellView()?;
            let background: IDispatch = view.GetItemObject(SVGIO_BACKGROUND)?;
            let folder_view: IShellFolderViewDual = background.cast()?;
            let shell: IShellDispatch2 = folder_view.Application()?.cast()?;
            shell.ShellExecute(
                &BSTR::from(program),
                &VARIANT::from(BSTR::from(args)),
                &VARIANT::from(BSTR::from(dir)),
                &VARIANT::from(BSTR::from("open")),
                &VARIANT::from(1i32),
            )
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn has_package_identity() -> bool {
        false
    }

    pub fn start_through_shell(program: &str, _args: &str, _dir: &str) -> Result<(), String> {
        Err(format!("Only Windows starts {program} through the desktop shell."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments() {
        assert_eq!(shell_args(None, &[]), "");
        assert_eq!(shell_args(Some("dev"), &[]), "--instance=dev");
        assert_eq!(shell_args(Some("t"), &[RELAUNCHED_ARG.to_owned(), "C:\\My Notes\\a.md".to_owned()]), "--instance=t --relaunched \"C:\\My Notes\\a.md\"");
    }
}
