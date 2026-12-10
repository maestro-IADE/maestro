//! Provider and API key setup for the agents that pick them inside their own TUI (OpenCode, pi), from Settings:
//! the key goes into the agent's own `auth.json`, merged with what is there, as its own login command would write it.
//! Only provider names are ever read back, never a key.

use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// (id, name) of the providers Settings offers; the ids are the same in OpenCode and pi.
pub const PROVIDERS: &[(&str, &str)] = &[
    ("anthropic", "Anthropic"),
    ("openai", "OpenAI"),
    ("google", "Google Gemini"),
    ("openrouter", "OpenRouter"),
    ("xai", "xAI"),
    ("groq", "Groq"),
    ("mistral", "Mistral"),
    ("deepseek", "DeepSeek"),
];

/// The agent's auth file: pi's `~/.pi/agent/auth.json` (`PI_CODING_AGENT_DIR`), OpenCode's
/// `<XDG data>/opencode/auth.json` (`~/.local/share`, Windows too).
pub fn auth_file(agent: &str, home: &Path, env: &dyn Fn(&str) -> Option<String>) -> Result<PathBuf, String> {
    match agent {
        "pi" => Ok(env("PI_CODING_AGENT_DIR").map(PathBuf::from).unwrap_or_else(|| home.join(".pi").join("agent")).join("auth.json")),
        "opencode" => Ok(env("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".local").join("share")).join("opencode").join("auth.json")),
        _ => Err(format!("{agent}는 여기서 키를 넣지 않아요")),
    }
}

/// One provider's entry in the agent's format: pi `{type: "api_key", key}`, OpenCode `{type: "api", key}`.
fn entry(agent: &str, key: &str) -> Value {
    json!({ "type": if agent == "pi" { "api_key" } else { "api" }, "key": key })
}

/// `auth` with `provider` set to `key` (an empty key removes it); other providers stay as they are.
pub fn merged(agent: &str, auth: Option<Value>, provider: &str, key: &str) -> Result<Value, String> {
    if !PROVIDERS.iter().any(|(id, _)| *id == provider) {
        return Err(format!("모르는 공급자예요: {provider}"));
    }
    let mut map = match auth {
        Some(Value::Object(m)) => m,
        None => Map::new(),
        Some(_) => return Err("auth.json이 객체가 아니에요. 건드리지 않았어요".into()),
    };
    let key = key.trim();
    if key.is_empty() {
        map.remove(provider);
    } else {
        map.insert(provider.into(), entry(agent, key));
    }
    Ok(Value::Object(map))
}

fn read(file: &Path) -> Result<Option<Value>, String> {
    match std::fs::read_to_string(file) {
        Ok(t) if t.trim().is_empty() => Ok(None),
        Ok(t) => serde_json::from_str(&t).map(Some).map_err(|_| "auth.json을 읽지 못했어요. 건드리지 않았어요".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Saves (or with "" removes) one provider's key in `file`, readable by the user only.
pub fn save(agent: &str, file: &Path, provider: &str, key: &str) -> Result<(), String> {
    let next = merged(agent, read(file)?, provider, key)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = file.with_extension("json.maestro-tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&next).unwrap()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, file).map_err(|e| e.to_string())
}

/// The providers with a key in `file`, by id (never the keys).
pub fn saved(file: &Path) -> Vec<String> {
    match read(file) {
        Ok(Some(Value::Object(m))) => m.keys().cloned().collect(),
        _ => vec![],
    }
}

fn home() -> Result<PathBuf, String> {
    dirs_home().ok_or_else(|| "홈 폴더를 찾지 못했어요".into())
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().filter(|v| !v.is_empty())
}

pub fn file_for(agent: &str) -> Result<PathBuf, String> {
    auth_file(agent, &home()?, &env)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_one_provider_in_each_agents_format() {
        let had = json!({ "openai": { "type": "oauth", "refresh": "r" } });
        let pi = merged("pi", Some(had.clone()), "anthropic", " sk-1 ").unwrap();
        assert_eq!(pi, json!({ "openai": { "type": "oauth", "refresh": "r" }, "anthropic": { "type": "api_key", "key": "sk-1" } }));
        let oc = merged("opencode", None, "openrouter", "k").unwrap();
        assert_eq!(oc, json!({ "openrouter": { "type": "api", "key": "k" } }));
        assert_eq!(merged("pi", Some(pi), "anthropic", "").unwrap(), had);
        assert!(merged("pi", None, "nope", "k").is_err());
        assert!(merged("pi", Some(json!([1])), "openai", "k").is_err());
    }

    #[test]
    fn finds_the_auth_file_and_saves_into_it() {
        let home = std::env::temp_dir().join(format!("maestro-pkey-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let none = |_: &str| None;
        assert_eq!(auth_file("pi", &home, &none).unwrap(), home.join(".pi/agent/auth.json"));
        assert_eq!(auth_file("opencode", &home, &none).unwrap(), home.join(".local/share/opencode/auth.json"));
        assert_eq!(auth_file("pi", &home, &|k| (k == "PI_CODING_AGENT_DIR").then(|| "/x".into())).unwrap(), Path::new("/x/auth.json"));
        assert!(auth_file("codex", &home, &none).is_err());
        let f = auth_file("opencode", &home, &none).unwrap();
        assert!(saved(&f).is_empty());
        save("opencode", &f, "groq", "k1").unwrap();
        save("opencode", &f, "xai", "k2").unwrap();
        let mut got = saved(&f);
        got.sort();
        assert_eq!(got, ["groq", "xai"]);
        // a file it can't read is left alone
        std::fs::write(&f, "not json").unwrap();
        assert!(save("opencode", &f, "groq", "k").is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "not json");
        let _ = std::fs::remove_dir_all(home);
    }
}
