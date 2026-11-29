//! Locks and threads of the app, the core and zblock, each through one helper.

use std::sync::{Mutex, MutexGuard};
use std::thread::{self, JoinHandle};

/// The lock of a mutex. A panic while a thread holds a lock poisons it. The release
/// build aborts on a panic, so a poisoned lock is seen only in a debug build or a test,
/// and there the next lock panics too, with this message.
pub trait Locked<T> {
    fn locked(&self) -> MutexGuard<'_, T>;
}

impl<T> Locked<T> for Mutex<T> {
    fn locked(&self) -> MutexGuard<'_, T> {
        self.lock().expect("a thread panicked while it held this lock")
    }
}

/// Starts a thread with a name, so a panic message and a debugger show what it does.
/// When the system cannot start a thread, it logs that and returns None, where a bare
/// `thread::spawn` would panic.
pub fn spawn<F>(name: &str, work: F) -> Option<JoinHandle<()>>
where
    F: FnOnce() + Send + 'static,
{
    match thread::Builder::new().name(name.to_owned()).spawn(work) {
        Ok(handle) => Some(handle),
        Err(e) => {
            log::error!("Cannot start the thread {name}: {e}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn locked_gives_the_guard() {
        let m = Mutex::new(1);
        *m.locked() += 1;
        assert_eq!(*m.locked(), 2);
    }

    #[test]
    fn a_poisoned_lock_panics_with_the_message() {
        let m = Arc::new(Mutex::new(0));
        let held = m.clone();
        let _ = thread::spawn(move || {
            let _guard = held.locked();
            panic!("a panic while the lock is held");
        })
        .join();
        let caught = std::panic::catch_unwind(|| *m.locked());
        let message = caught.unwrap_err();
        let text = message.downcast_ref::<String>().map(String::as_str).or_else(|| message.downcast_ref::<&str>().copied()).unwrap_or_default();
        assert!(text.contains("a thread panicked while it held this lock"), "{text}");
    }

    #[test]
    fn spawn_names_the_thread() {
        let handle = spawn("zettelblock-test", || assert_eq!(thread::current().name(), Some("zettelblock-test"))).unwrap();
        handle.join().unwrap();
    }
}
