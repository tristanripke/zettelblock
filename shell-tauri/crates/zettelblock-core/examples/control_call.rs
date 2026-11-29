//! Sends one control request to a running Zettelblock and prints the reply.
//! Usage: cargo run -p zettelblock-core --example control_call -- <instance|-> <method> [<params JSON>]
//! "-" is the normal instance. Works on every system (pipe or Unix socket).

use std::time::Duration;

use serde_json::Value;
use zettelblock_core::control::ControlClient;

fn main() {
    let mut args = std::env::args().skip(1);
    let instance = args.next().filter(|i| i != "-");
    let method = args.next().expect("a method name");
    let params: Value = args.next().map_or(Value::Object(Default::default()), |p| serde_json::from_str(&p).expect("params must be JSON"));
    let Some(mut client) = ControlClient::connect(instance.as_deref(), Duration::from_secs(10)).expect("connect") else {
        eprintln!("no app answers");
        std::process::exit(2);
    };
    match client.call(&method, params) {
        Ok(result) => println!("{result}"),
        Err(message) => {
            println!("ERROR {message}");
            std::process::exit(1);
        }
    }
}
