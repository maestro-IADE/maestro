//! Where agent code sends what the UI shows (issue #72, step 1 of the daemon).
//!
//! - Agent code (agent.rs, pty.rs, tui_wait.rs) never calls `AppHandle::emit`: it holds a `Sink` and calls
//!   `emit(event, payload)`. Today the one sink is the Tauri app (`impl EventSink for AppHandle`), so every event
//!   reaches the windows exactly as before.
//! - Later the daemon gives the same code a sink that writes to its WebSocket clients
//!   (docs/architecture/daemon.md).
//! - `Recorder` keeps what was sent, for tests.

use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
#[cfg(test)]
use std::sync::Mutex;

/// Something that delivers a named event with a JSON payload to whoever shows it.
pub trait EventSink: Send + Sync {
    fn emit_value(&self, event: &str, payload: Value);
}

/// The sink agent code holds.
pub type Sink = Arc<dyn EventSink>;

/// `emit` with any serializable payload (a payload that can't be serialized is dropped, as `app.emit` did).
pub trait EmitExt {
    fn emit<T: Serialize>(&self, event: &str, payload: T);
}

impl<S: EventSink + ?Sized> EmitExt for S {
    fn emit<T: Serialize>(&self, event: &str, payload: T) {
        if let Ok(v) = serde_json::to_value(payload) {
            self.emit_value(event, v);
        }
    }
}

impl EventSink for tauri::AppHandle {
    fn emit_value(&self, event: &str, payload: Value) {
        let _ = tauri::Emitter::emit(self, event, payload);
    }
}

/// The app as a sink.
pub fn of_app(app: &tauri::AppHandle) -> Sink {
    Arc::new(app.clone())
}

/// Keeps every event, in order (tests).
#[cfg(test)]
#[derive(Default)]
pub struct Recorder(Mutex<Vec<(String, Value)>>);

#[cfg(test)]
impl Recorder {
    pub fn new() -> Arc<Recorder> {
        Arc::new(Recorder::default())
    }

    pub fn events(&self) -> Vec<(String, Value)> {
        self.0.lock().unwrap().clone()
    }

    /// Payloads of the events named `event`.
    pub fn named(&self, event: &str) -> Vec<Value> {
        self.0.lock().unwrap().iter().filter(|(n, _)| n == event).map(|(_, v)| v.clone()).collect()
    }
}

#[cfg(test)]
impl EventSink for Recorder {
    fn emit_value(&self, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.into(), payload));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recorder_keeps_events_in_order_as_json() {
        let r = Recorder::new();
        let s: Sink = r.clone();
        s.emit("a://x", serde_json::json!({ "n": 1 }));
        s.emit("b://y", "text");
        assert_eq!(r.events(), vec![("a://x".to_string(), serde_json::json!({ "n": 1 })), ("b://y".to_string(), serde_json::json!("text"))]);
        assert_eq!(r.named("b://y"), vec![serde_json::json!("text")]);
    }
}
