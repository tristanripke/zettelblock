//! The Shell side of the editor transport (ARCHITECTURE.md 6, 18.4, and
//! 19.4).
//!
//! Messages to the page go through the Tauri `Channel` that the page gives
//! with `editor_connect`. Until the page sends `ready`, they wait in a
//! queue. A later `ready` is a reload: the queue is dropped and the app sends
//! the full state again. Requests (`request` / `response`) carry an id "rN".

use std::collections::HashMap;
use zettelblock_core::sync::Locked;
#[cfg(debug_assertions)]
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tauri::ipc::Channel;
use zettelblock_core::error::{ErrorKind, ShellError};
use zettelblock_core::i18n::{self, Lang};

/// The editor did not load in time, for a call that a user can see the error of: editorTimeout,
/// with the catalog text, so the page shows it in the user's language.
pub fn not_loaded() -> ShellError {
    let key = "native.shell.the_editor_did_not_load";
    ShellError::new(ErrorKind::EditorTimeout, i18n::t_in(Lang::En, key)).with_key(key, vec![])
}

/// The editor did not load within `waited`, for an agent: editorTimeout, naming the wait.
pub fn not_loaded_within(waited: Duration) -> ShellError {
    ShellError::new(ErrorKind::EditorTimeout, format!("The editor did not load within {} s.", waited.as_secs()))
}

/// The debug outbox keeps this many messages. Only a debug build has the outbox,
/// so a release build keeps no copies of documents for the debug hook.
#[cfg(debug_assertions)]
const OUTBOX: usize = 200;

#[derive(Default)]
struct Inner {
    channel: Option<Channel<Value>>,
    ready: bool,
    ever_ready: bool,
    /// A connect came since the last `ready`: the next `ready` belongs to that page.
    connected: bool,
    /// A `ready` came before its page's connect (editor_connect runs on the main thread,
    /// editor_message on a worker, so a reload can deliver them in either order). The
    /// connect then completes it, and the old channel never gets the state.
    early_ready: bool,
    queue: Vec<Value>,
    #[cfg(debug_assertions)]
    outbox: VecDeque<Value>,
    pending: HashMap<String, Sender<Result<Value, String>>>,
}

#[derive(Default)]
pub struct EditorBridge {
    inner: Mutex<Inner>,
    ready_changed: Condvar,
    next_request: AtomicU64,
}

impl EditorBridge {
    /// The page gave its channel (a load or a reload). The page is not ready
    /// until it sends `ready`. Returns true when its `ready` already came and this is a
    /// reload: the caller sends the full state again, as for `on_ready`.
    pub fn connect(&self, channel: Channel<Value>) -> bool {
        self.attach(Some(channel))
    }

    fn attach(&self, channel: Option<Channel<Value>>) -> bool {
        let mut inner = self.inner.locked();
        inner.channel = channel;
        inner.ready = false;
        if inner.early_ready {
            inner.early_ready = false;
            inner.connected = false;
            return self.mark_ready(inner);
        }
        inner.connected = true;
        false
    }

    pub fn is_ready(&self) -> bool {
        self.inner.locked().ready
    }

    /// Sends a message, or queues it until `ready`.
    pub fn post(&self, message: Value) {
        let mut inner = self.inner.locked();
        #[cfg(debug_assertions)]
        {
            inner.outbox.push_back(message.clone());
            while inner.outbox.len() > OUTBOX {
                inner.outbox.pop_front();
            }
        }
        if inner.ready {
            if let Some(channel) = &inner.channel {
                if channel.send(message.clone()).is_ok() {
                    return;
                }
            }
        }
        inner.queue.push(message);
    }

    /// The page sent `ready`. Returns true for a reload (a later `ready`):
    /// the queue is dropped, and the caller sends the full state again.
    pub fn on_ready(&self) -> bool {
        let mut inner = self.inner.locked();
        if !inner.connected {
            // The connect of this page has not come yet: the channel is the old page's.
            // Keep the messages queued. The connect finishes the ready.
            inner.early_ready = true;
            inner.ready = false;
            log::warn!("The page sent ready before its connect. The Shell waits for the connect.");
            return false;
        }
        inner.connected = false;
        self.mark_ready(inner)
    }

    fn mark_ready(&self, mut inner: std::sync::MutexGuard<'_, Inner>) -> bool {
        inner.ready = true;
        let reload = inner.ever_ready;
        inner.ever_ready = true;
        let queued: Vec<Value> = inner.queue.drain(..).collect();
        if !reload {
            if let Some(channel) = &inner.channel {
                for message in queued {
                    let _ = channel.send(message);
                }
            }
        }
        drop(inner);
        self.ready_changed.notify_all();
        reload
    }

    /// Waits until the page is ready. Returns false at the timeout.
    pub fn wait_until_ready(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut inner = self.inner.locked();
        while !inner.ready {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            inner = self.ready_changed.wait_timeout(inner, left).unwrap().0;
        }
        true
    }

    /// Sends an editor operation and waits for its `response`. An error of the page's own is of no
    /// kind. No answer in time is `EditorTimeout`.
    pub fn request(&self, doc_id: &str, op: &str, args: Option<Value>, timeout: Duration) -> Result<Value, ShellError> {
        let req_id = format!("r{}", self.next_request.fetch_add(1, Ordering::SeqCst) + 1);
        let (tx, rx) = mpsc::channel();
        self.inner.locked().pending.insert(req_id.clone(), tx);
        let args = args.filter(Value::is_object).unwrap_or_else(|| json!({}));
        self.post(json!({ "type": "request", "reqId": req_id, "op": op, "docId": doc_id, "args": args }));
        let result = rx.recv_timeout(timeout);
        self.inner.locked().pending.remove(&req_id);
        match result {
            Ok(reply) => reply.map_err(ShellError::other),
            Err(_) => Err(ShellError::new(ErrorKind::EditorTimeout, format!("The editor did not answer \"{op}\" within {} s.", timeout.as_secs()))),
        }
    }

    /// The page sent `response`.
    pub fn on_response(&self, message: &Map<String, Value>) {
        let Some(req_id) = message.get("reqId").map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned)) else { return };
        let Some(tx) = self.inner.locked().pending.remove(&req_id) else { return };
        let reply = match message.get("error") {
            Some(Value::Null) | None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
            Some(Value::Object(e)) => Err(e.get("message").and_then(Value::as_str).map_or_else(|| Value::Object(e.clone()).to_string(), str::to_owned)),
            Some(Value::String(s)) => Err(s.clone()),
            Some(other) => Err(other.to_string()),
        };
        let _ = tx.send(reply);
    }

    /// The messages that the Shell sent to the page, oldest first (debug `posted`).
    #[cfg(debug_assertions)]
    pub fn outbox(&self, type_filter: Option<&str>) -> Vec<Value> {
        let inner = self.inner.locked();
        inner.outbox.iter().filter(|m| type_filter.is_none_or(|t| m.get("type").and_then(Value::as_str) == Some(t))).cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ready_and_then_a_connect_are_a_load_and_a_reload() {
        let e = EditorBridge::default();
        assert!(!e.attach(None) && !e.on_ready() && e.is_ready(), "the first load");
        assert!(!e.attach(None) && !e.is_ready());
        assert!(e.on_ready() && e.is_ready(), "a reload");
    }

    /// The blank page after F5: the reloaded page's ready came
    /// before its connect, the state went into the dead channel, and the connect then
    /// left the new page waiting forever.
    #[test]
    fn a_ready_before_its_connect_waits_for_the_connect() {
        let e = EditorBridge::default();
        e.attach(None);
        e.on_ready();
        // F5: the new page's ready wins the race.
        assert!(!e.on_ready(), "no reload into the old channel");
        assert!(!e.is_ready());
        e.post(json!({ "type": "x" }));
        assert!(e.attach(None), "the connect finishes the ready: the caller sends the state");
        assert!(e.is_ready());
        // The next reload in the normal order still works.
        assert!(!e.attach(None) && e.on_ready());
    }

    #[test]
    fn a_first_ready_before_the_first_connect_sends_the_queue_at_the_connect() {
        let e = EditorBridge::default();
        e.post(json!({ "type": "open" }));
        assert!(!e.on_ready() && !e.is_ready());
        assert!(!e.attach(None), "the first load is no reload");
        assert!(e.is_ready() && e.inner.locked().queue.is_empty());
    }

    /// An editor that does not load is editorTimeout, with the words each caller had.
    #[test]
    fn an_editor_that_does_not_load_is_a_timeout() {
        assert!(!EditorBridge::default().wait_until_ready(Duration::from_millis(20)), "a page that never sends ready");
        let user = not_loaded();
        assert_eq!((user.kind, user.message.as_str(), user.key), (ErrorKind::EditorTimeout, "The editor did not load in time.", Some("native.shell.the_editor_did_not_load")));
        let agent = not_loaded_within(Duration::from_secs(15));
        assert_eq!((agent.kind, agent.message.as_str()), (ErrorKind::EditorTimeout, "The editor did not load within 15 s."));
    }

    /// No answer in time is EditorTimeout. An error of the page's own is of no kind, with its text.
    #[test]
    fn a_late_editor_is_a_timeout_and_the_pages_error_has_no_kind() {
        let e = EditorBridge::default();
        let late = e.request("d1", "read", None, Duration::from_millis(20)).unwrap_err();
        assert_eq!(late.kind, ErrorKind::EditorTimeout);
        assert_eq!(late.message, "The editor did not answer \"read\" within 0 s.");
        let e = std::sync::Arc::new(EditorBridge::default());
        let answer = e.clone();
        let page = std::thread::spawn(move || {
            while answer.inner.locked().pending.is_empty() {
                std::thread::sleep(Duration::from_millis(1));
            }
            let id = answer.inner.locked().pending.keys().next().cloned().unwrap();
            answer.on_response(json!({ "reqId": id, "error": { "message": "Unknown op \"x\"." } }).as_object().unwrap());
        });
        let own = e.request("d1", "x", None, Duration::from_secs(10)).unwrap_err();
        page.join().unwrap();
        assert_eq!((own.kind, own.message.as_str()), (ErrorKind::Other, "Unknown op \"x\"."));
    }
}
