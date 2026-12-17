use std::{fs, io, path::Path, time::SystemTime};
use zed_extension_api as zed;

struct Atproto;

impl zed::Extension for Atproto {
    fn new() -> Self {
        Self
    }

    fn context_server_command(
        &mut self,
        id: &zed::ContextServerId,
        _: &zed::Project,
    ) -> zed::Result<zed::Command> {
        if id.as_ref() != "atagent" {
            return Err(format!("Unknown context server: {id}"));
        }
        // Zed joins relative executable names to the extension work directory.
        // Ask the host for its Node executable so version managers work too.
        let node = zed::node_binary_path().map_err(|e| {
            format!("atagent needs Node 24 or newer. Check node.path in Zed settings: {e}")
        })?;
        std::env::current_dir()
            .and_then(|dir| server_command(&dir, node))
            .map_err(|e| format!("Could not prepare the bundled atagent MCP server: {e}"))
    }
}

fn server_command(dir: &Path, node: String) -> io::Result<zed::Command> {
    const BUNDLE: &[u8] = include_bytes!("../../cli/dist/atagent.mjs");
    let script = dir.join("atagent.mjs");
    if fs::read(&script).as_deref().ok() != Some(BUNDLE) {
        // Publish a complete file even when two windows start together.
        let stamp = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let temp = dir.join(format!("atagent-{stamp}.tmp"));
        fs::write(&temp, BUNDLE)?;
        fs::rename(temp, &script)?;
    }
    Ok(zed::Command {
        command: node,
        args: vec![script.to_string_lossy().into_owned(), "mcp".into()],
        env: vec![],
    })
}

zed::register_extension!(Atproto);

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    #[test]
    fn bundled_server_runs_from_a_clean_directory_and_can_be_repaired() {
        let dir = std::env::temp_dir().join(format!("atagent Zed test {}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let output = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let node = String::from_utf8(output.stdout).unwrap().trim().to_owned();
        let command = server_command(&dir, node.clone()).unwrap();
        let path = &command.args[0];
        assert!(std::path::Path::new(path).starts_with(&dir));
        std::fs::write(path, b"stale").unwrap();
        let command = server_command(&dir, node.clone()).unwrap();
        // Zed resolves extension executables relative to its work directory.
        // Command::new("node") alone would search PATH and mask a broken launch.
        let executable = dir.join(&command.command);
        assert_eq!(executable, Path::new(&node));
        let mut child = Command::new(executable)
            .args(command.args)
            .current_dir(&dir)
            .env("ATAGENT_HOME", &dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        input.write_all(br#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
"#).unwrap();
        drop(input);
        let output = child.wait_with_output().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(output.status.success());
        let replies = String::from_utf8(output.stdout).unwrap();
        assert!(replies.contains("atproto-onboarding"));
        assert!(replies.contains("atagent_whois"));
    }
}
