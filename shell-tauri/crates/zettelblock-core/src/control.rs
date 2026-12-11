//! The control channel (ARCHITECTURE.md section 7 and 18.3.5). One JSON object
//! per line: a request `{id, method, params}`, a reply `{id, result}` or
//! `{id, error: {message}}`. Many clients at the same time, and each connection
//! handles one request at a time.
//!
//! - Windows: the named pipe `Zettelblock.Control.<user>[.<instance>]`. The
//!   test client in `tests/client` uses the same name.
//!   `FILE_FLAG_FIRST_PIPE_INSTANCE` decides the first instance,
//!   `PIPE_REJECT_REMOTE_CLIENTS` refuses other computers, and a DACL gives
//!   access only to the current user. The client checks that the current
//!   user owns the server end.
//! - macOS and Linux: a Unix socket in a folder with mode 0700 that the user
//!   owns. An exclusive `flock` on `control.lock` decides the first instance.
//!   The server checks the user ID of each peer.
//!
//! The control server is also the single-instance check.
//!
//! The server reads the method, and for `editor` the operation, by their names
//! (`protocol::Call`). A name that is neither is refused first, so nothing
//! unknown reaches the app or the page.
//!
//! Agent permissions (8.2): before a method runs, the server asks the handler
//! whether the user allows each action of the call (`permissions::actions_for`).
//! A call that a switch turns off gets `{message, code: "permissionDenied",
//! action}`. A client whose process is this app itself (the second start that
//! forwards its files) is the user, not an agent: the server finds that from the
//! process of the peer, never from the request, and skips the check.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::error::ShellError;
use crate::protocol::{Call, Method};

pub const VERSION: &str = "1.0.0";

/// Runs one request. The app runs it on its main thread and returns the
/// result, or the error for the reply: its message, and its code when its kind has one.
pub trait Handler: Send + Sync + 'static {
    fn handle(&self, method: Method, params: Map<String, Value>) -> Result<Value, ShellError>;

    /// True when the user allows the agent action (8.2). The default allows all.
    fn allowed(&self, _action: &str) -> bool {
        true
    }
}

impl<F> Handler for F
where
    F: Fn(Method, Map<String, Value>) -> Result<Value, ShellError> + Send + Sync + 'static,
{
    fn handle(&self, method: Method, params: Map<String, Value>) -> Result<Value, ShellError> {
        self(method, params)
    }
}

/// The reply to one request line from an agent client: the agent permissions apply.
pub fn reply_to_line(line: &str, handler: &dyn Handler) -> Value {
    reply(line, handler, false)
}

/// The reply to one request line. `from_app` is true when the client's
/// process is this app itself. Then only the two calls of the second start
/// (open and window) skip the check, nothing else, even if that process sent more.
fn reply(line: &str, handler: &dyn Handler, from_app: bool) -> Value {
    let request: Value = match serde_json::from_str(line) {
        Ok(Value::Object(o)) => Value::Object(o),
        Ok(_) => return error(Value::Null, "The request is not a JSON object: A message must be a JSON object."),
        Err(e) => return error(Value::Null, &format!("The request is not a JSON object: {e}")),
    };
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let Some(method) = request.get("method").and_then(Value::as_str) else { return error(id, "The request has no method.") };
    let params = request.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
    // An unknown method or editor operation needs no switch to be refused.
    let call = match Call::parse(method, &params) {
        Ok(call) => call,
        Err(e) => return shell_error(id, &e),
    };
    let second_start = from_app && matches!(call.method, Method::Open | Method::Window);
    let off = if second_start { None } else { crate::permissions::actions_for(call, &params).into_iter().find(|a| !handler.allowed(a)) };
    if let Some(off) = off {
        return json!({ "id": id, "error": {
            "message": crate::permissions::message(off),
            "code": crate::permissions::ERROR_CODE,
            "action": off,
        } });
    }
    // What only the user changes (8.2, 3.5): the switches and the keys of Undo agent change.
    if !second_start {
        if let Some(refusal) = crate::permissions::agent_refusal(call, &params) {
            return error(id, refusal);
        }
    }
    match handler.handle(call.method, params) {
        Ok(result) => json!({ "id": id, "result": result }),
        Err(e) => shell_error(id, &e),
    }
}

fn error(id: Value, message: &str) -> Value {
    json!({ "id": id, "error": { "message": message } })
}

/// The reply to a request that failed: the message, and the public code of its kind beside it.
/// An error of no kind is the message alone, as it has always been.
fn shell_error(id: Value, e: &ShellError) -> Value {
    let mut reply = error(id, &e.message);
    if let Some(code) = e.code() {
        reply["error"]["code"] = json!(code);
    }
    reply
}

/// The longest request line in bytes, without its line break. The largest real
/// request is `replace` with an old and a new text, each at most as long as a
/// document that the app opens (`OPEN_LIMIT`). JSON escaping doubles a line
/// break, a tab, a quote, or a backslash, and only a control character grows
/// more (six bytes), which text documents hardly hold. The limit adds 1 MiB for
/// the rest of the request.
pub const MAX_REQUEST_LINE: u64 = 4 * crate::document_file::OPEN_LIMIT + 1024 * 1024;

/// Serves one connection until the client goes away. `from_app` is true when
/// the process of the client is this app itself (the second start, 8.2).
fn serve_connection<S: io::Read + io::Write>(stream: S, handler: &dyn Handler, from_app: bool) {
    serve_lines(stream, handler, from_app, MAX_REQUEST_LINE);
}

/// Serves request lines of at most `max_line` bytes. The rest of a longer line
/// is read and dropped without being kept, then the line gets an error reply,
/// and the next line is served as usual. So the client finishes its write and
/// reads the reason.
fn serve_lines<S: io::Read + io::Write>(stream: S, handler: &dyn Handler, from_app: bool, max_line: u64) {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    loop {
        line.clear();
        // A long-lived connection (zblock mcp) does not keep the memory of one large request.
        line.shrink_to(64 * 1024);
        // The line break may come as the byte after `max_line`.
        match reader.by_ref().take(max_line + 1).read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        if !line.ends_with('\n') && line.len() as u64 > max_line {
            if skip_line(&mut reader).is_err() {
                return;
            }
            let refusal = error(Value::Null, &format!("The request is too long. A request line can have at most {max_line} bytes."));
            if send(reader.get_mut(), &refusal).is_err() {
                return;
            }
            continue;
        }
        let text = line.trim_end_matches(['\r', '\n']);
        if text.is_empty() {
            continue;
        }
        if send(reader.get_mut(), &reply(text, handler, from_app)).is_err() {
            return;
        }
    }
}

/// The most connections that the server serves at the same time. Each one has
/// its own thread. A client that comes on top gets an error reply, and the
/// connection closes.
pub const MAX_CONNECTIONS: usize = 64;

/// Counts the open connections of a server.
#[derive(Default)]
struct Connections(Arc<AtomicUsize>);

/// One open connection. Its count ends when the slot drops.
struct Slot(Arc<AtomicUsize>);

impl Connections {
    fn take(&self, max: usize) -> Option<Slot> {
        self.0.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| (n < max).then_some(n + 1)).ok()?;
        Some(Slot(self.0.clone()))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Serves a new connection on its own thread, or refuses it when
/// `MAX_CONNECTIONS` are open.
fn spawn_connection<S: io::Read + io::Write + Send + 'static>(mut stream: S, handler: &Arc<dyn Handler>, from_app: bool, connections: &Connections) {
    let Some(slot) = connections.take(MAX_CONNECTIONS) else {
        let _ = send(&mut stream, &error(Value::Null, "The app has too many open connections. Try again later."));
        return;
    };
    let handler = handler.clone();
    let _ = thread::Builder::new().name("zettelblock-control-client".into()).spawn(move || {
        let _slot = slot;
        serve_connection(stream, &*handler, from_app);
    });
}

/// Reads up to and including the next line break, and keeps none of it. An
/// error when the client goes away first.
fn skip_line(reader: &mut impl BufRead) -> io::Result<()> {
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        match buffer.iter().position(|&b| b == b'\n') {
            Some(end) => {
                reader.consume(end + 1);
                return Ok(());
            }
            None => {
                let all = buffer.len();
                reader.consume(all);
            }
        }
    }
}

/// Writes one reply line.
fn send(stream: &mut impl io::Write, reply: &Value) -> io::Result<()> {
    let mut out = serde_json::to_vec(reply).expect("a JSON value serializes");
    out.push(b'\n');
    stream.write_all(&out)?;
    stream.flush()
}

/// An error reply: the message, and the code when the app sent one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallError {
    pub message: String,
    pub code: Option<String>,
    pub kind: CallErrorKind,
}

/// Where a call failed. Only the kind says whether a second try is safe: an error text of
/// the app can contain any words, for example "(os error 5)" of a failed write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallErrorKind {
    /// The app answered with an error: the call ran, and the message says why it failed.
    Reply,
    /// The request did not leave this process (the write failed): the app did not see it.
    NotSent,
    /// The request went out, then the connection ended before an answer: the call may
    /// have run.
    Lost,
}

/// A client connection to the running app.
pub struct ControlClient {
    reader: BufReader<imp::Stream>,
    next_id: u64,
}

impl ControlClient {
    /// Connects to the app of the instance. Ok(None) when no app answers
    /// within the timeout.
    pub fn connect(instance: Option<&str>, timeout: Duration) -> io::Result<Option<Self>> {
        Ok(imp::connect(instance, timeout)?.map(|s| Self { reader: BufReader::new(s), next_id: 0 }))
    }

    /// The process of the running app (Windows, None on other systems). A
    /// second start gives it the right to come to the front.
    pub fn server_process_id(&self) -> Option<u32> {
        imp::server_process_id(self.reader.get_ref())
    }

    /// Sends one request and returns its result, or the error message.
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.call_with_code(method, params).map_err(|e| e.message)
    }

    /// As `call`, with the code of an error (for example `permissionDenied`, 8.2).
    pub fn call_with_code(&mut self, method: &str, params: Value) -> Result<Value, CallError> {
        let failed = |kind: CallErrorKind| move |message: String| CallError { message, code: None, kind };
        self.next_id += 1;
        let request = json!({ "id": self.next_id, "method": method, "params": params });
        let mut out = serde_json::to_vec(&request).map_err(|e| failed(CallErrorKind::Reply)(e.to_string()))?;
        out.push(b'\n');
        let stream = self.reader.get_mut();
        stream.write_all(&out).and_then(|()| stream.flush()).map_err(|e| failed(CallErrorKind::NotSent)(e.to_string()))?;
        let mut line = String::new();
        if self.reader.read_line(&mut line).map_err(|e| failed(CallErrorKind::Lost)(e.to_string()))? == 0 {
            return Err(failed(CallErrorKind::Lost)("The app closed the connection.".into()));
        }
        let reply: Value = serde_json::from_str(&line).map_err(|e| failed(CallErrorKind::Lost)(e.to_string()))?;
        if let Some(error) = reply.get("error") {
            let message = error.get("message").and_then(Value::as_str).unwrap_or("Unknown error.").to_owned();
            return Err(CallError { message, code: error.get("code").and_then(Value::as_str).map(str::to_owned), kind: CallErrorKind::Reply });
        }
        Ok(reply.get("result").cloned().unwrap_or(Value::Null))
    }
}

/// The server of the first instance.
pub struct ControlServer {
    inner: imp::Server,
}

impl ControlServer {
    /// Takes the control channel of the instance. Ok(None) when another
    /// process of the same user and instance already owns it.
    pub fn try_bind(instance: Option<&str>) -> io::Result<Option<Self>> {
        Ok(imp::Server::try_bind(instance)?.map(|inner| Self { inner }))
    }

    /// Starts to accept clients on a background thread. Clients that
    /// connected before this call wait until it runs.
    pub fn start(self, handler: Arc<dyn Handler>) {
        thread::Builder::new().name("zettelblock-control".into()).spawn(move || self.inner.accept_loop(handler)).expect("the control thread starts");
    }
}

/// The name of the channel: on Windows the pipe name, elsewhere the socket path.
pub fn channel_name(instance: Option<&str>) -> String {
    imp::channel_name(instance)
}

#[cfg(windows)]
mod imp {
    //! The named pipe. Win32 constants are written as numbers with their names.
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use std::ptr::{null, null_mut};
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE, LocalFree};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo,
    };
    use windows_sys::Win32::Security::{EqualSid, GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_USER};
    use windows_sys::Win32::Storage::FileSystem::CreateFileW;
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, WaitNamedPipeW};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::System::WindowsProgramming::GetUserNameW;

    use super::{Connections, Handler, spawn_connection};

    pub type Stream = File;

    pub fn server_process_id(stream: &File) -> Option<u32> {
        use std::os::windows::io::AsRawHandle;
        let mut pid = 0u32;
        // SAFETY: a valid pipe handle and an out value.
        let ok = unsafe { windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId(stream.as_raw_handle() as HANDLE, &mut pid) };
        (ok != 0 && pid != 0).then_some(pid)
    }

    /// True when the client of the pipe is a process of this app's own
    /// executable (the second start, 8.2). The pipe gives the process id, and a
    /// request cannot claim it.
    pub fn client_is_this_app(stream: &File) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
        let mut pid = 0u32;
        // SAFETY: a valid pipe handle and an out value.
        if unsafe { GetNamedPipeClientProcessId(stream.as_raw_handle() as HANDLE, &mut pid) } == 0 || pid == 0 {
            return false;
        }
        // SAFETY: a plain call with a process id. The handle closes below.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() {
            return false;
        }
        let mut buf = vec![0u16; 32768];
        let mut len = buf.len() as u32;
        // SAFETY: the buffer holds `len` characters.
        let ok = unsafe { QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len) } != 0;
        // SAFETY: the handle came from OpenProcess.
        unsafe { CloseHandle(process) };
        let (Some(own), true) = (std::env::current_exe().ok(), ok) else { return false };
        let image = String::from_utf16_lossy(&buf[..len as usize]);
        crate::paths::same_path(&image, &own.to_string_lossy())
    }

    const PIPE_ACCESS_DUPLEX: u32 = 0x3;
    const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
    const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x8;
    const PIPE_UNLIMITED_INSTANCES: u32 = 255;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_EXISTING: u32 = 3;
    const SECURITY_SQOS_PRESENT: u32 = 0x0010_0000;
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    const ERROR_PIPE_CONNECTED: u32 = 535;
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const ERROR_PIPE_BUSY: u32 = 231;
    const ERROR_SEM_TIMEOUT: u32 = 121;
    const TOKEN_QUERY: u32 = 0x8;
    const TOKEN_USER_CLASS: i32 = 1;
    const SDDL_REVISION_1: u32 = 1;
    const SE_KERNEL_OBJECT: i32 = 6;
    const OWNER_SECURITY_INFORMATION: u32 = 1;

    fn wide(text: &str) -> Vec<u16> {
        OsStr::new(text).encode_wide().chain([0]).collect()
    }

    /// The Windows user name, as .NET `Environment.UserName` gives it.
    pub fn user_name() -> String {
        let mut buffer = [0u16; 257];
        let mut len = buffer.len() as u32;
        // SAFETY: the buffer holds `len` UTF-16 units. The call writes at most that many.
        if unsafe { GetUserNameW(buffer.as_mut_ptr(), &mut len) } == 0 || len == 0 {
            return std::env::var("USERNAME").unwrap_or_default();
        }
        String::from_utf16_lossy(&buffer[..len as usize - 1])
    }

    pub fn channel_name(instance: Option<&str>) -> String {
        match instance {
            Some(i) => format!("Zettelblock.Control.{}.{i}", user_name()),
            None => format!("Zettelblock.Control.{}", user_name()),
        }
    }

    fn pipe_path(instance: Option<&str>) -> String {
        format!(r"\\.\pipe\{}", channel_name(instance))
    }

    /// The token user SID of this process as an owned byte copy.
    fn current_user_sid() -> io::Result<Vec<u8>> {
        let mut token: HANDLE = null_mut();
        // SAFETY: plain Win32 calls with valid out pointers. The token handle is closed below.
        unsafe {
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut needed = 0u32;
            GetTokenInformation(token, TOKEN_USER_CLASS, null_mut(), 0, &mut needed);
            let mut buffer = vec![0u8; needed as usize];
            let ok = GetTokenInformation(token, TOKEN_USER_CLASS, buffer.as_mut_ptr().cast(), needed, &mut needed);
            CloseHandle(token);
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(buffer)
        }
    }

    /// Security attributes whose DACL gives access only to the current user.
    struct UserOnly {
        descriptor: PSECURITY_DESCRIPTOR,
        attributes: SECURITY_ATTRIBUTES,
    }

    impl UserOnly {
        fn new() -> io::Result<Self> {
            let token_user = current_user_sid()?;
            // SAFETY: the buffer holds a TOKEN_USER written by GetTokenInformation.
            let sid = unsafe { (*(token_user.as_ptr() as *const TOKEN_USER)).User.Sid };
            let mut sid_text: *mut u16 = null_mut();
            // SAFETY: `sid` points into `token_user`, which lives for this block.
            if unsafe { ConvertSidToStringSidW(sid, &mut sid_text) } == 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: ConvertSidToStringSidW returned a NUL-terminated string that LocalFree releases.
            let sid_string = unsafe {
                let len = (0..).take_while(|&i| *sid_text.add(i) != 0).count();
                let s = String::from_utf16_lossy(std::slice::from_raw_parts(sid_text, len));
                LocalFree(sid_text.cast());
                s
            };
            // The current user owns the pipe (the .NET CurrentUserOnly client checks
            // the owner, where an elevated token would give the Administrators group),
            // and a protected DACL gives generic all to the current user only.
            let sddl = wide(&format!("O:{sid_string}D:P(A;;GA;;;{sid_string})"));
            let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
            // SAFETY: `sddl` is NUL-terminated. The descriptor is freed in Drop.
            if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut descriptor, null_mut()) } == 0 {
                return Err(io::Error::last_os_error());
            }
            let attributes = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            Ok(Self { descriptor, attributes })
        }
    }

    impl Drop for UserOnly {
        fn drop(&mut self) {
            // SAFETY: the descriptor came from ConvertStringSecurityDescriptorToSecurityDescriptorW.
            unsafe { LocalFree(self.descriptor) };
        }
    }

    // SAFETY: the descriptor is only read by CreateNamedPipeW after creation.
    unsafe impl Send for UserOnly {}

    pub struct Server {
        path: Vec<u16>,
        security: UserOnly,
        first: HANDLE,
    }

    // SAFETY: the pipe handle is used by one thread at a time.
    unsafe impl Send for Server {}

    impl Server {
        fn create(&self, first: bool) -> io::Result<HANDLE> {
            let flags = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
            // SAFETY: valid NUL-terminated name and security attributes that outlive the call.
            let handle = unsafe {
                CreateNamedPipeW(self.path.as_ptr(), flags, PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES, 4096, 4096, 0, &self.security.attributes)
            };
            if handle == INVALID_HANDLE_VALUE { Err(io::Error::last_os_error()) } else { Ok(handle) }
        }

        pub fn try_bind(instance: Option<&str>) -> io::Result<Option<Self>> {
            let mut server = Server { path: wide(&pipe_path(instance)), security: UserOnly::new()?, first: INVALID_HANDLE_VALUE };
            match server.create(true) {
                Ok(handle) => {
                    server.first = handle;
                    Ok(Some(server))
                }
                // Another process owns the first instance (access denied or pipe busy).
                Err(e) if matches!(e.raw_os_error(), Some(5 | 231)) => Ok(None),
                Err(e) => Err(e),
            }
        }

        pub fn accept_loop(self, handler: Arc<dyn Handler>) {
            let connections = Connections::default();
            let mut pipe = self.first;
            loop {
                // SAFETY: `pipe` is a valid server handle, and the connect blocks.
                let connected = unsafe { ConnectNamedPipe(pipe, null_mut()) } != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                if connected {
                    // SAFETY: the handle is owned from here on by the File, which closes it.
                    let stream = unsafe { File::from_raw_handle(pipe as RawHandle) };
                    let from_app = client_is_this_app(&stream);
                    spawn_connection(stream, &handler, from_app, &connections);
                } else {
                    // SAFETY: closing a handle that this loop owns.
                    unsafe { CloseHandle(pipe) };
                }
                // The old handle now belongs to the File or is closed, so the loop goes on
                // only with a new instance.
                pipe = self.create_next();
            }
        }

        /// The next pipe instance. It tries again until Windows makes one.
        fn create_next(&self) -> HANDLE {
            loop {
                match self.create(false) {
                    Ok(pipe) => return pipe,
                    Err(_) => thread::sleep(Duration::from_millis(200)),
                }
            }
        }
    }

    pub fn connect(instance: Option<&str>, timeout: Duration) -> io::Result<Option<File>> {
        let path = wide(&pipe_path(instance));
        let deadline = Instant::now() + timeout;
        loop {
            // SAFETY: valid NUL-terminated path. The handle goes into a File.
            let handle = unsafe {
                CreateFileW(path.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, null(), OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, null_mut())
            };
            if handle != INVALID_HANDLE_VALUE {
                // SAFETY: a valid handle that the File owns from here on.
                let file = unsafe { File::from_raw_handle(handle as RawHandle) };
                check_server_owner(handle)?;
                return Ok(Some(file));
            }
            // SAFETY: reads the error of the failed call above.
            let code = unsafe { GetLastError() };
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() || !matches!(code, ERROR_FILE_NOT_FOUND | ERROR_PIPE_BUSY | ERROR_SEM_TIMEOUT) {
                return if matches!(code, ERROR_FILE_NOT_FOUND | ERROR_PIPE_BUSY | ERROR_SEM_TIMEOUT) {
                    Ok(None)
                } else {
                    Err(io::Error::from_raw_os_error(code as i32))
                };
            }
            if code == ERROR_PIPE_BUSY {
                // SAFETY: valid NUL-terminated path.
                unsafe { WaitNamedPipeW(path.as_ptr(), left.as_millis().min(u32::MAX as u128) as u32) };
            } else {
                thread::sleep(Duration::from_millis(50).min(left));
            }
        }
    }

    /// The current user must own the server end (as .NET `CurrentUserOnly`).
    fn check_server_owner(handle: HANDLE) -> io::Result<()> {
        let token_user = current_user_sid()?;
        // SAFETY: the buffer holds a TOKEN_USER.
        let me = unsafe { (*(token_user.as_ptr() as *const TOKEN_USER)).User.Sid };
        let mut owner = null_mut();
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: valid handle and out pointers. The descriptor is freed below.
        let rc = unsafe {
            GetSecurityInfo(handle, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &mut owner, null_mut(), null_mut(), null_mut(), &mut descriptor)
        };
        if rc != 0 {
            return Err(io::Error::from_raw_os_error(rc as i32));
        }
        // SAFETY: both SIDs are valid while the descriptor and the buffer live.
        let same = unsafe { EqualSid(owner, me) } != 0;
        // SAFETY: the descriptor came from GetSecurityInfo.
        unsafe { LocalFree(descriptor) };
        if same { Ok(()) } else { Err(io::Error::new(io::ErrorKind::PermissionDenied, "the control pipe belongs to another user")) }
    }
}

#[cfg(unix)]
mod imp {
    use std::fs::{self, File, OpenOptions};
    use std::io;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};

    use super::{Connections, Handler, spawn_connection};

    pub type Stream = UnixStream;

    pub fn server_process_id(_stream: &UnixStream) -> Option<u32> {
        None
    }

    fn uid() -> u32 {
        // SAFETY: getuid has no arguments and cannot fail.
        unsafe { libc::getuid() }
    }

    /// The folder of the socket: Linux `$XDG_RUNTIME_DIR/zettelblock` (else
    /// `/tmp/zettelblock-<uid>`), macOS `$TMPDIR/zettelblock`.
    pub fn folder() -> PathBuf {
        if cfg!(target_os = "macos") {
            let base = std::env::var_os("TMPDIR").map_or_else(|| PathBuf::from("/tmp"), PathBuf::from);
            return base.join("zettelblock");
        }
        match std::env::var_os("XDG_RUNTIME_DIR").filter(|v| !v.is_empty()) {
            Some(dir) => PathBuf::from(dir).join("zettelblock"),
            None => PathBuf::from(format!("/tmp/zettelblock-{}", uid())),
        }
    }

    pub fn channel_name(instance: Option<&str>) -> String {
        let name = match instance {
            Some(i) => format!("control-{i}.sock"),
            None => "control.sock".to_owned(),
        };
        folder().join(name).to_string_lossy().into_owned()
    }

    /// Makes the folder with mode 0700, or checks an old one: the current
    /// user must own it and no one else may use it.
    fn safe_folder() -> io::Result<PathBuf> {
        let dir = folder();
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        let metadata = fs::symlink_metadata(&dir)?;
        if !metadata.is_dir() || metadata.uid() != uid() || metadata.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is not a private folder of this user", dir.display())));
        }
        Ok(dir)
    }

    /// The user ID of the other end of a socket.
    fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
        #[cfg(target_os = "linux")]
        {
            let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
            let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
            // SAFETY: valid socket and an out buffer of the right size.
            let rc = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&mut cred as *mut libc::ucred).cast(), &mut len) };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(cred.uid)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let (mut uid, mut gid) = (0, 0);
            // SAFETY: valid socket and out pointers.
            if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(uid)
        }
    }

    /// The process id of the other end of a socket.
    fn peer_pid(stream: &UnixStream) -> Option<i32> {
        #[cfg(target_os = "linux")]
        {
            let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
            let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
            // SAFETY: valid socket and an out buffer of the right size.
            let rc = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&mut cred as *mut libc::ucred).cast(), &mut len) };
            (rc == 0 && cred.pid > 0).then_some(cred.pid)
        }
        #[cfg(target_os = "macos")]
        {
            let mut pid: libc::pid_t = 0;
            let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
            // SAFETY: valid socket and an out buffer of the right size.
            let rc = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&mut pid as *mut libc::pid_t).cast(), &mut len) };
            (rc == 0 && pid > 0).then_some(pid)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = stream;
            None
        }
    }

    /// The executable of a process.
    fn process_exe(pid: i32) -> Option<PathBuf> {
        #[cfg(target_os = "linux")]
        {
            fs::read_link(format!("/proc/{pid}/exe")).ok()
        }
        #[cfg(target_os = "macos")]
        {
            let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
            // SAFETY: the buffer holds `buf.len()` bytes.
            let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
            (n > 0).then(|| PathBuf::from(String::from_utf8_lossy(&buf[..n as usize]).into_owned()))
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = pid;
            None
        }
    }

    /// True when two executables have the same bytes. Each start of an
    /// AppImage runs from its own mount, so the second start of the same
    /// AppImage has another path but the same program. The check reads the
    /// files through /proc, never the environment of the peer, which any
    /// process of the user can set.
    #[cfg(target_os = "linux")]
    fn same_program(peer: &std::path::Path, own: &std::path::Path) -> bool {
        use std::io::Read;
        let (Ok(a), Ok(b)) = (fs::metadata(peer), fs::metadata(own)) else { return false };
        if a.len() != b.len() || a.len() == 0 {
            return false;
        }
        let (Ok(mut fa), Ok(mut fb)) = (File::open(peer), File::open(own)) else { return false };
        let (mut ba, mut bb) = (vec![0u8; 1 << 16], vec![0u8; 1 << 16]);
        loop {
            let (Ok(na), Ok(nb)) = (fa.read(&mut ba), fb.read(&mut bb)) else { return false };
            if na != nb || ba[..na] != bb[..nb] {
                return false;
            }
            if na == 0 {
                return true;
            }
        }
    }

    /// True when the peer is a process of this app's own executable (the second
    /// start, 8.2). The socket gives the process id. A request cannot claim it.
    pub fn client_is_this_app(stream: &UnixStream) -> bool {
        let Some(pid) = peer_pid(stream) else { return false };
        let (Some(peer), Ok(own)) = (process_exe(pid), std::env::current_exe()) else { return false };
        let canon = |p: &std::path::Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        if canon(&peer) == canon(&own) {
            return true;
        }
        // In an AppImage (the variable of this process, set by its runtime): the
        // second start runs the same program from another mount. zblock run
        // through the AppImage is another program, so it does not pass.
        #[cfg(target_os = "linux")]
        if std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty()) {
            return same_program(&std::path::PathBuf::from(format!("/proc/{pid}/exe")), &own);
        }
        false
    }

    pub struct Server {
        listener: UnixListener,
        /// Holds the flock for the life of the process.
        _lock: File,
    }

    impl Server {
        pub fn try_bind(instance: Option<&str>) -> io::Result<Option<Self>> {
            let dir = safe_folder()?;
            let lock_name = match instance {
                Some(i) => format!("control-{i}.lock"),
                None => "control.lock".to_owned(),
            };
            let lock = OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(dir.join(lock_name))?;
            // SAFETY: a valid file descriptor.
            if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
                let error = io::Error::last_os_error();
                return if error.kind() == io::ErrorKind::WouldBlock { Ok(None) } else { Err(error) };
            }
            // Only the lock owner removes an old socket file and binds the new one.
            let path = PathBuf::from(channel_name(instance));
            let _ = fs::remove_file(&path);
            let listener = UnixListener::bind(&path)?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            Ok(Some(Self { listener, _lock: lock }))
        }

        pub fn accept_loop(self, handler: Arc<dyn Handler>) {
            let me = uid();
            let connections = Connections::default();
            for stream in self.listener.incoming() {
                let Ok(stream) = stream else { continue };
                // Close a connection from another user.
                if peer_uid(&stream).ok() != Some(me) {
                    continue;
                }
                let from_app = client_is_this_app(&stream);
                spawn_connection(stream, &handler, from_app, &connections);
            }
        }
    }

    pub fn connect(instance: Option<&str>, timeout: Duration) -> io::Result<Option<UnixStream>> {
        let path = channel_name(instance);
        let deadline = Instant::now() + timeout;
        loop {
            match UnixStream::connect(&path) {
                Ok(stream) => {
                    if peer_uid(&stream)? != uid() {
                        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the control socket belongs to another user"));
                    }
                    return Ok(Some(stream));
                }
                Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused) => {
                    if Instant::now() >= deadline {
                        return Ok(None);
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                Err(e) => return Err(e),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::Locked;

    /// Answers ping with the version and save with its own params. Every other
    /// method is an error that names it.
    fn echo(method: Method, params: Map<String, Value>) -> Result<Value, ShellError> {
        match method {
            Method::Ping => Ok(json!({ "version": VERSION })),
            Method::Save => Ok(Value::Object(params)),
            other => Err(format!("No test answer for {}.", other.name()).into()),
        }
    }

    #[test]
    fn replies() {
        assert_eq!(reply_to_line(r#"{"id":1,"method":"ping"}"#, &echo), json!({ "id": 1, "result": { "version": VERSION } }));
        assert_eq!(reply_to_line(r#"{"id":"a","method":"nope"}"#, &echo), json!({ "id": "a", "error": { "message": "Unknown method \"nope\".", "code": "unknownMethod" } }));
        assert_eq!(reply_to_line(r#"{"id":2}"#, &echo)["error"]["message"], "The request has no method.");
        assert!(reply_to_line("[1]", &echo)["error"]["message"].as_str().unwrap().starts_with("The request is not a JSON object"));
        assert!(reply_to_line("{", &echo)["error"].is_object());
    }

    /// A handler with "replace" turned off (8.2).
    struct ReplaceOff;
    impl Handler for ReplaceOff {
        fn handle(&self, method: Method, params: Map<String, Value>) -> Result<Value, ShellError> {
            echo(method, params)
        }
        fn allowed(&self, action: &str) -> bool {
            action != "replace"
        }
    }

    /// A handler with "open" and "window" turned off.
    struct OpenOff;
    impl Handler for OpenOff {
        fn handle(&self, method: Method, params: Map<String, Value>) -> Result<Value, ShellError> {
            echo(method, params)
        }
        fn allowed(&self, action: &str) -> bool {
            !matches!(action, "open" | "window")
        }
    }

    #[test]
    fn agent_permissions() {
        let off = reply_to_line(r#"{"id":3,"method":"editor","params":{"op":"replace"}}"#, &ReplaceOff);
        assert_eq!(off, json!({ "id": 3, "error": {
            "message": "'replace' is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.",
            "code": "permissionDenied", "action": "replace" } }));
        assert_eq!(reply_to_line(r#"{"id":4,"method":"ping"}"#, &ReplaceOff)["result"]["version"], VERSION, "ping has no switch");
        // The app itself skips the check only for open and window (the second start).
        assert_eq!(reply(r#"{"id":5,"method":"editor","params":{"op":"replace"}}"#, &ReplaceOff, true)["error"]["code"], "permissionDenied");
        assert!(reply(r#"{"id":6,"method":"open","params":{}}"#, &OpenOff, true)["error"]["code"].is_null());
        assert!(reply(r#"{"id":7,"method":"window","params":{}}"#, &OpenOff, true)["error"]["code"].is_null());
        assert_eq!(reply(r#"{"id":8,"method":"open","params":{}}"#, &OpenOff, false)["error"]["code"], "permissionDenied");
    }

    /// A connection in memory: the client's bytes in, the replies out.
    struct Memory {
        input: io::Cursor<Vec<u8>>,
        output: Vec<u8>,
    }
    impl io::Read for Memory {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.input.read(buf)
        }
    }
    impl io::Write for Memory {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.output.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn replies_to(input: &str, max_line: u64) -> Vec<Value> {
        let mut memory = Memory { input: io::Cursor::new(input.as_bytes().to_vec()), output: Vec::new() };
        serve_lines(&mut memory, &echo, false, max_line);
        String::from_utf8(memory.output).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    #[test]
    fn a_request_line_has_a_size_limit() {
        let ping = r#"{"id":1,"method":"ping"}"#;
        let limit = ping.len() as u64;
        // A line of exactly the limit, with or without the line break, gets its reply.
        assert_eq!(replies_to(&format!("{ping}\n{ping}"), limit).len(), 2);
        // A longer line gets one refusal, and the next line its reply.
        let long = r#"{"id":2,"method":"ping","x":1}"#;
        let out = replies_to(&format!("{long}\n{ping}\n"), limit);
        assert_eq!(out.len(), 2);
        assert!(out[0]["error"]["message"].as_str().unwrap().starts_with("The request is too long."));
        assert!(out[0]["id"].is_null());
        assert_eq!(out[1]["id"], 1);
        // A long line that never ends gets no reply: the client went away.
        assert!(replies_to(&long.repeat(3), limit).is_empty());
        // The real limit takes a replace of two whole documents.
        assert!(MAX_REQUEST_LINE >= 4 * crate::document_file::OPEN_LIMIT);
    }

    #[test]
    fn open_connections_have_a_cap() {
        let connections = Connections::default();
        let a = connections.take(2).expect("the first");
        let b = connections.take(2).expect("the second");
        assert!(connections.take(2).is_none(), "the third is over the cap");
        drop(a);
        let c = connections.take(2).expect("a closed connection frees its slot");
        drop((b, c));
        assert_eq!(connections.0.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_connection_over_the_cap_gets_a_refusal() {
        let connections = Connections::default();
        let held: Vec<Slot> = (0..MAX_CONNECTIONS).map(|_| connections.take(MAX_CONNECTIONS).unwrap()).collect();
        // The stream moves into the server, so the test keeps the replies in a shared buffer.
        struct Shared(Arc<std::sync::Mutex<Vec<u8>>>);
        impl io::Read for Shared {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Ok(0)
            }
        }
        impl io::Write for Shared {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.0.locked().write(buf)
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let output = Arc::new(std::sync::Mutex::new(Vec::new()));
        let handler: Arc<dyn Handler> = Arc::new(echo);
        spawn_connection(Shared(output.clone()), &handler, false, &connections);
        let reply: Value = serde_json::from_slice(&output.locked()).unwrap();
        assert!(reply["error"]["message"].as_str().unwrap().starts_with("The app has too many open connections."));
        drop(held);
    }

    /// Answers every call with the method it ran. Its switches are all on or all off.
    struct Switches(bool);
    impl Handler for Switches {
        fn handle(&self, method: Method, _: Map<String, Value>) -> Result<Value, ShellError> {
            Ok(json!({ "ran": method.name() }))
        }
        fn allowed(&self, _: &str) -> bool {
            self.0
        }
    }

    /// The wire contract of the agent permissions: for each method and editor op,
    /// the actions it needs and the reply with all switches on, with all off, and
    /// for the app's own second start with all off.
    ///
    /// An unknown method or editor op (`noSuchMethod`, `noSuchOp`) has no actions:
    /// the server refuses it before the switches, with every switch on or off.
    /// `debug` needs no action here: its gate is in the app (the test of
    /// `debug_hooks_on`).
    #[test]
    fn golden_permission_contract() {
        let requests = [
            json!({ "method": "ping" }),
            json!({ "method": "resolveTab", "params": { "tab": "a.md" } }),
            json!({ "method": "listTabs" }),
            json!({ "method": "getSettings" }),
            json!({ "method": "open", "params": { "paths": ["a.md"] } }),
            json!({ "method": "open", "params": { "paths": ["a.md"], "place": { "side": "right", "tabId": "t1" } } }),
            json!({ "method": "new" }),
            json!({ "method": "focusTab", "params": { "tabId": "t1" } }),
            json!({ "method": "save", "params": { "tabId": "t1" } }),
            json!({ "method": "closeTab", "params": { "tabId": "t1" } }),
            json!({ "method": "rename", "params": { "tabId": "t1", "name": "b.md" } }),
            json!({ "method": "setTheme", "params": { "mode": "dark" } }),
            json!({ "method": "setContentWidth", "params": { "width": 900 } }),
            json!({ "method": "setViewMode", "params": { "tabId": "t1", "mode": "plain" } }),
            json!({ "method": "window", "params": { "action": "show" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "read" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "outline" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "getSelection" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "replace" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "insert" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "setText" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "scrollTo" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "setSelection" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "flush" } }),
            json!({ "method": "editor", "params": { "tabId": "t1", "op": "noSuchOp" } }),
            json!({ "method": "updateSettings", "params": { "zoom": 1.2 } }),
            json!({ "method": "updateSettings", "params": { "mode": "dark" } }),
            json!({ "method": "updateSettings", "params": { "name": "moos" } }),
            json!({ "method": "updateSettings", "params": { "contentWidth": 800 } }),
            json!({ "method": "updateSettings", "params": { "keymap": { "save": "ctrl+s" } } }),
            json!({ "method": "updateSettings", "params": { "spellcheck": { "enabled": false } } }),
            json!({ "method": "updateSettings", "params": { "zoom": 1.1, "keymap": {} } }),
            json!({ "method": "updateSettings", "params": {} }),
            json!({ "method": "updateSettings", "params": { "agentPermissions": { "replace": true } } }),
            json!({ "method": "updateSettings", "params": { "updateMode": "off" } }),
            json!({ "method": "updateSettings", "params": { "flashSeconds": 0 } }),
            json!({ "method": "updateSettings", "params": { "flashSeconds": 2 } }),
            json!({ "method": "debug", "params": { "action": "eval" } }),
            json!({ "method": "noSuchMethod" }),
        ];
        let cases: Vec<Value> = requests
            .iter()
            .map(|r| {
                let mut request = r.clone();
                request["id"] = json!(1);
                let line = request.to_string();
                let method = r["method"].as_str().unwrap();
                let params = r.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
                json!({
                    "request": r,
                    "actions": Call::parse(method, &params).map(|call| crate::permissions::actions_for(call, &params)).unwrap_or_default(),
                    "allOn": reply(&line, &Switches(true), false),
                    "allOff": reply(&line, &Switches(false), false),
                    "appAllOff": reply(&line, &Switches(false), true),
                })
            })
            .collect();
        let actions: Vec<Value> = crate::permissions::ALL
            .iter()
            .map(|a| json!({ "key": a.key, "command": a.command, "group": a.group, "label": a.label, "defaultOn": crate::permissions::default_on(a.key), "message": crate::permissions::message(a.key) }))
            .collect();
        let golden = json!({ "actions": actions, "errorCode": crate::permissions::ERROR_CODE, "cases": cases });
        crate::testing::assert_golden(env!("CARGO_MANIFEST_DIR"), "permission_contract.json", &crate::testing::golden_json(&golden));
    }

    /// One error of each kind, as an agent gets it on the control channel (golden): the whole
    /// error object. The handler's errors come from a stub, with the app's wording and the kind
    /// of the case. Every kind with a public code is here.
    #[test]
    fn the_error_objects() {
        struct Fails;
        impl Handler for Fails {
            fn handle(&self, _: Method, params: Map<String, Value>) -> Result<Value, ShellError> {
                let kind = crate::error::ErrorKind::from_code(params["case"].as_str().unwrap_or_default());
                Err(ShellError::new(kind, params["message"].as_str().unwrap_or_default()))
            }
            fn allowed(&self, action: &str) -> bool {
                action != "replace"
            }
        }
        let from_handler = [
            ("noSuchTab", "No tab with id \"t9\"."),
            ("fileNotFound", "File not found: C:\\n\\a.md. Set create to true to make it."),
            ("fileTooLarge", "big.md is 60\u{a0}MB. Zettelblock opens files up to 50\u{a0}MB."),
            ("fileNotText", "a.png is not a text file that Zettelblock can read, so it stays unchanged."),
            ("changedOnDisk", crate::disk_sync::SAVE_CHANGED_ON_DISK),
            ("unsavedText", "Untitled has unsaved text and no file, so it stays open. Save it to a path first, or ask the user to close it."),
            ("editorTimeout", "The editor did not load within 15 s."),
            ("tabRequired", "Name the tab whose whole text to replace, by its tab id or file path (the focused tab is t1, notes.md)."),
            ("other", "Parameter zoom must be from 0.5 to 2.0 (50 % to 200 %)."),
        ];
        let mut cases = vec![
            json!({ "case": "permissionDenied", "reply": reply_to_line(r#"{"id":1,"method":"editor","params":{"op":"replace"}}"#, &Fails) }),
            json!({ "case": "unknownMethod", "reply": reply_to_line(r#"{"id":1,"method":"nope"}"#, &Fails) }),
        ];
        for (case, message) in from_handler {
            let line = json!({ "id": 1, "method": "listTabs", "params": { "case": case, "message": message } }).to_string();
            cases.push(json!({ "case": case, "reply": reply_to_line(&line, &Fails) }));
        }
        let covered: Vec<&str> = cases.iter().filter_map(|c| c["case"].as_str()).collect();
        assert!(crate::error::CODES.iter().all(|(_, code)| covered.contains(code)), "a code without a case: {covered:?}");
        crate::testing::assert_golden(env!("CARGO_MANIFEST_DIR"), "error_objects.json", &crate::testing::golden_json(&json!({ "cases": cases })));
    }

    #[test]
    fn a_client_in_this_process_is_the_app() {
        let instance = format!("test-self-{}", std::process::id());
        let server = ControlServer::try_bind(Some(&instance)).unwrap().unwrap();
        server.start(Arc::new(OpenOff));
        let mut client = ControlClient::connect(Some(&instance), Duration::from_secs(5)).unwrap().unwrap();
        // The test process is the server's own executable: open and window
        // (the second start) pass the switch, and the echo handler then answers.
        let reply = client.call_with_code("open", json!({}));
        assert_eq!(reply.unwrap_err(), CallError { message: "No test answer for open.".into(), code: None, kind: CallErrorKind::Reply });
        assert!(client.call_with_code("window", json!({})).unwrap_err().code.is_none());
    }

    #[test]
    fn server_and_client_end_to_end() {
        // A test instance name per process, so parallel test runs do not meet.
        let instance = format!("test-{}", std::process::id());
        let server = ControlServer::try_bind(Some(&instance)).unwrap().expect("the first instance gets the channel");
        assert!(ControlServer::try_bind(Some(&instance)).unwrap().is_none(), "a second instance does not");
        server.start(Arc::new(echo));
        let mut client = ControlClient::connect(Some(&instance), Duration::from_secs(5)).unwrap().expect("the client connects");
        assert_eq!(client.call("ping", json!({})).unwrap()["version"], VERSION);
        assert_eq!(client.call("save", json!({ "a": [1, "ü"] })).unwrap(), json!({ "a": [1, "ü"] }));
        assert_eq!(client.call("nope", json!({})).unwrap_err(), "Unknown method \"nope\".");
        // Several clients at the same time.
        let mut other = ControlClient::connect(Some(&instance), Duration::from_secs(5)).unwrap().unwrap();
        assert!(other.call("ping", json!({})).is_ok());
        assert!(client.call("ping", json!({})).is_ok());
        assert!(ControlClient::connect(Some("no-such-instance"), Duration::from_millis(100)).unwrap().is_none());
    }
}
