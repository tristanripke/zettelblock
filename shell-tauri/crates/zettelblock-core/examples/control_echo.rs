//! A control server that answers "ping" and echoes the other methods, for a
//! check with another client (for example the .NET pipe client). Like the app,
//! it refuses a name that is no method.
//! Usage: cargo run -p zettelblock-core --example control_echo -- <instance> <seconds>

use std::sync::Arc;
use std::time::Duration;

use serde_json::{Map, Value, json};
use zettelblock_core::control::{ControlServer, VERSION, channel_name};
use zettelblock_core::error::ShellError;
use zettelblock_core::protocol::Method;

fn main() {
    let mut args = std::env::args().skip(1);
    let instance = args.next().unwrap_or_else(|| "echo".into());
    let seconds: u64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(20);
    let Some(server) = ControlServer::try_bind(Some(&instance)).expect("bind") else {
        eprintln!("another process owns {}", channel_name(Some(&instance)));
        std::process::exit(2);
    };
    server.start(Arc::new(|method: Method, params: Map<String, Value>| -> Result<Value, ShellError> {
        match method {
            Method::Ping => Ok(json!({ "version": VERSION, "app": "zettelblock-core example" })),
            other => Ok(json!({ "method": other.name(), "params": params })),
        }
    }));
    println!("listening on {}", channel_name(Some(&instance)));
    std::thread::sleep(Duration::from_secs(seconds));
}
