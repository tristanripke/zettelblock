//! Starts a program that runs on after this process ends, and gives it nothing of this process: no
//! console, no standard streams and no handle. A caller that reads this process's output through a
//! pipe then sees that output end when this process ends, also when the program it started runs on.

use std::io;
use std::path::Path;

/// Starts `program` with `args` in the current folder and environment, and does not wait for it.
pub fn spawn(program: &Path, args: &[&str]) -> io::Result<()> {
    imp::spawn(program, args)
}

#[cfg(windows)]
mod imp {
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{CREATE_NEW_PROCESS_GROUP, CreateProcessW, DETACHED_PROCESS, PROCESS_INFORMATION, STARTUPINFOW};

    /// CreateProcessW with handle inheritance off. Rust's Command passes every inheritable handle of
    /// this process, and the standard handles that this process's caller made inheritable for it
    /// would keep the caller's pipes open while the program runs. DETACHED_PROCESS: no console.
    /// CREATE_NEW_PROCESS_GROUP: a Ctrl+C in the caller's console does not reach the program.
    pub fn spawn(program: &Path, args: &[&str]) -> io::Result<()> {
        let app: Vec<u16> = program.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut line: Vec<u16> = command_line(&program.to_string_lossy(), args).encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: plain structs of numbers and null pointers, in which zero is a valid value.
        let mut startup: STARTUPINFOW = unsafe { std::mem::zeroed() };
        startup.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        // SAFETY: as above.
        let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: the two strings end with a zero and live through the call, the command line is
        // writable as CreateProcessW requires, and the two structs are valid for the call.
        let ok = unsafe {
            CreateProcessW(
                app.as_ptr(),
                line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
                std::ptr::null(),
                std::ptr::null(),
                &startup,
                &mut info,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the two handles that CreateProcessW gave, closed once.
        unsafe {
            CloseHandle(info.hProcess);
            CloseHandle(info.hThread);
        }
        Ok(())
    }

    /// The command line of the program and its arguments, quoted so that the C runtime's rules
    /// give each argument back as it is.
    pub fn command_line(program: &str, args: &[&str]) -> String {
        let mut line = String::new();
        // The program's path never holds a quote, and its rules differ: only spaces need quotes.
        line.push('"');
        line.push_str(program);
        line.push('"');
        for arg in args {
            line.push(' ');
            line.push_str(&quote(arg));
        }
        line
    }

    fn quote(arg: &str) -> String {
        if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
            return arg.to_owned();
        }
        let mut out = String::from('"');
        let mut backslashes = 0;
        for c in arg.chars() {
            match c {
                '\\' => backslashes += 1,
                '"' => {
                    out.push_str(&"\\".repeat(backslashes * 2 + 1));
                    out.push('"');
                    backslashes = 0;
                }
                _ => {
                    out.push_str(&"\\".repeat(backslashes));
                    out.push(c);
                    backslashes = 0;
                }
            }
        }
        out.push_str(&"\\".repeat(backslashes * 2));
        out.push('"');
        out
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::Read;
        use std::os::windows::io::FromRawHandle;
        use std::time::{Duration, Instant};

        use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
        use windows_sys::Win32::System::Pipes::CreatePipe;

        #[test]
        fn the_command_line_gives_each_argument_back() {
            assert_eq!(command_line(r"C:\Program Files\Z\Zettelblock.exe", &["--background"]), r#""C:\Program Files\Z\Zettelblock.exe" --background"#);
            assert_eq!(quote("a b"), r#""a b""#);
            assert_eq!(quote(r#"say "hi""#), r#""say \"hi\"""#);
            assert_eq!(quote(r"C:\dir\ x\"), r#""C:\dir\ x\\""#);
            assert_eq!(quote(""), r#""""#);
        }

        /// The program does not get an inheritable handle of this process: the reader of a pipe whose
        /// write end this process holds as inheritable sees its end as soon as this process closes it,
        /// while the program still runs.
        #[test]
        fn the_program_gets_no_handle_of_this_process() {
            let attributes = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: std::ptr::null_mut(), bInheritHandle: 1 };
            let (mut read, mut write) = (std::ptr::null_mut(), std::ptr::null_mut());
            // SAFETY: two out pointers and a valid struct. Both ends are inheritable on purpose.
            assert_ne!(unsafe { CreatePipe(&mut read, &mut write, &attributes, 0) }, 0);
            // SAFETY: the handles that CreatePipe gave, each owned by one File from here on.
            let (mut reader, writer) = unsafe { (std::fs::File::from_raw_handle(read), std::fs::File::from_raw_handle(write)) };
            // ping runs for about 4 s: long enough to keep an inherited write end open.
            let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
            spawn(&Path::new(&system).join(r"System32\PING.EXE"), &["-n", "5", "127.0.0.1"]).unwrap();
            drop(writer);
            let started = Instant::now();
            let mut rest = Vec::new();
            reader.read_to_end(&mut rest).unwrap();
            assert!(started.elapsed() < Duration::from_secs(2), "the program held the pipe: {:?}", started.elapsed());
        }
    }
}

#[cfg(unix)]
mod imp {
    use std::io;
    use std::os::unix::process::CommandExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    /// The child's standard streams go to /dev/null, and its own process group keeps a closing
    /// terminal of the caller from ending it.
    pub fn spawn(program: &Path, args: &[&str]) -> io::Result<()> {
        Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn().map(|_| ())
    }
}
