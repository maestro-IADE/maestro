//! Process-tree helpers both runtimes share.

/// Kills `pid` and everything under it (Windows: the CLI's shells and MCP servers hang below it; a plain kill
/// would leave them running). Best effort: a process already gone is no error.
pub fn kill_tree(pid: u32) {
    // shared with the daemon (ptyproc.rs is in both binaries)
    crate::ptyproc::kill_tree(pid)
}


pub use crate::proctree::{contain, Tree};

#[cfg(test)]
mod tests {
    // its one test is Windows's: elsewhere nothing here is used
    #[cfg(windows)]
    use super::*;

    /// A child's own child outlives it; killing the tree still takes it.
    #[cfg(windows)]
    #[test]
    #[ignore = "starts processes and reads the live process list"]
    fn the_tree_takes_orphans_along() {
        use std::os::windows::process::CommandExt;
        // cmd waits a moment (so it's in the job by then), starts a long ping in the background and exits: the
        // ping is an orphan
        let mut cmd = std::process::Command::new("cmd");
        cmd.raw_arg("/C ping -n 2 127.0.0.1 >NUL & start \"\" /B ping -n 30 127.0.0.1 >NUL");
        let mut child = crate::cli::quiet(contain(&mut cmd)).spawn().unwrap();
        let tree = Tree::adopt(&child).expect("a job");
        let _ = child.wait();
        let pings = || crate::agent::processes().unwrap_or_default().into_iter().filter(|p| p.ppid == child.id() && p.name.eq_ignore_ascii_case("ping.exe")).count();
        // the orphan may take a moment to show up
        let start = std::time::Instant::now();
        while pings() == 0 && start.elapsed() < std::time::Duration::from_secs(5) {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(pings() > 0, "the orphan never started");
        assert_eq!(tree.empty(), Some(false), "the orphan is still in the job");
        tree.kill();
        let start = std::time::Instant::now();
        while pings() > 0 && start.elapsed() < std::time::Duration::from_secs(5) {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert_eq!(pings(), 0);
        assert_eq!(tree.empty(), Some(true));
    }
}
