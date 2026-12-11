//! Who is at the other end of a local connection (issue #72; docs/architecture/daemon-approvals.md "누가 답하나").
//!
//! The daemon's token is in a file every process of the user can read, agents included, so a request carrying it
//! says nothing about who sent it. For what only the user may do the daemon asks the OS which process holds the other
//! end of the TCP connection and which executable it runs. Used today for answering and listing permission prompts
//! (daemon_approval.rs); the terminal routes (`/api/pty/*`, `pty.write` on the WebSocket) are guarded in step 4
//! (an owner key), not here. How it's told:
//!
//! - Windows: `GetExtendedTcpTable` (the connection's owning pid), then `QueryFullProcessImageNameW`.
//! - Linux: `/proc/net/tcp` (the connection's socket inode), the process holding `socket:[inode]` among
//!   `/proc/<pid>/fd`, then `/proc/<pid>/exe`.
//! - macOS: libproc (`proc_listallpids`, `proc_pidinfo(PROC_PIDLISTFDS)`, `proc_pidfdinfo(PROC_PIDFDSOCKETINFO)`),
//!   then `proc_pidpath`.
//!
//! None when it can't be told: callers refuse then. Shared by both binaries (std + windows-sys only), like daemon.rs.

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;

/// The process at the other end of `s`, a connection accepted on 127.0.0.1: (pid, its executable's full path).
pub fn of(s: &TcpStream) -> Option<(u32, String)> {
    let (me, them) = (s.local_addr().ok()?, s.peer_addr().ok()?);
    if !them.ip().is_loopback() {
        return None;
    }
    let pid = owner(them, me)?;
    Some((pid, exe(pid)?.to_string_lossy().into_owned()))
}

/// Whether two executables' paths are the same file's (Windows paths ignore case).
pub fn same_exe(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

// ---- Windows ------------------------------------------------------------------------------------------------

/// The pid owning the TCP connection whose local end is `local` and remote end `remote`.
#[cfg(windows)]
fn owner(local: SocketAddr, remote: SocketAddr) -> Option<u32> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_CONNECTIONS};
    const AF_INET: u32 = 2;
    let (SocketAddr::V4(local), SocketAddr::V4(remote)) = (local, remote) else { return None };
    let mut size = 0u32;
    // the table can grow between the size asked and the copy: a few tries
    for _ in 0..4 {
        let mut buf = vec![0u64; (size as usize).div_ceil(8).max(1)];
        let r = unsafe { GetExtendedTcpTable(buf.as_mut_ptr().cast(), &mut size, 0, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) };
        if r == 122 {
            // ERROR_INSUFFICIENT_BUFFER: `size` says how much now
            continue;
        }
        if r != 0 {
            return None;
        }
        let base = buf.as_ptr().cast::<u8>();
        let n = unsafe { *(base as *const u32) } as usize;
        let rows = unsafe { std::slice::from_raw_parts(base.add(4).cast::<MIB_TCPROW_OWNER_PID>(), n) };
        // addresses as the bytes on the wire, ports in network order in the low 16 bits
        let addr = |a: u32| std::net::Ipv4Addr::from(a.to_ne_bytes());
        let port = |p: u32| u16::from_be(p as u16);
        return rows
            .iter()
            .find(|r| addr(r.dwLocalAddr) == *local.ip() && port(r.dwLocalPort) == local.port() && addr(r.dwRemoteAddr) == *remote.ip() && port(r.dwRemotePort) == remote.port())
            .map(|r| r.dwOwningPid);
    }
    None
}

#[cfg(windows)]
fn exe(pid: u32) -> Option<PathBuf> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use std::os::windows::ffi::OsStringExt;
    let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if h.is_null() {
        return None;
    }
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len) };
    unsafe { CloseHandle(h) };
    (ok != 0).then(|| PathBuf::from(std::ffi::OsString::from_wide(&buf[..len as usize])))
}

// ---- Linux --------------------------------------------------------------------------------------------------

/// One row of `/proc/net/tcp`: (local, remote, socket inode).
#[cfg(any(target_os = "linux", test))]
fn tcp_row(line: &str) -> Option<(SocketAddr, SocketAddr, u64)> {
    let f: Vec<&str> = line.split_whitespace().collect();
    // "sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode ..."
    let addr = |s: &str| -> Option<SocketAddr> {
        let (a, p) = s.split_once(':')?;
        // the address is the wire's bytes printed as a native u32, the port in host order
        let a = u32::from_str_radix(a, 16).ok()?.to_ne_bytes();
        Some(SocketAddr::from((a, u16::from_str_radix(p, 16).ok()?)))
    };
    Some((addr(f.get(1)?)?, addr(f.get(2)?)?, f.get(9)?.parse().ok()?))
}

/// The socket inode of the connection `local` → `remote` in `/proc/net/tcp`'s text. One still waiting in a
/// listener's accept queue (a client asking right after its connect, before the server took it) belongs to no
/// process yet (inode 0): then the listening socket on `local`'s is the one, its owner being the server.
#[cfg(any(target_os = "linux", test))]
fn tcp_inode(table: &str, local: SocketAddr, remote: SocketAddr) -> Option<u64> {
    let rows: Vec<(SocketAddr, SocketAddr, u64)> = table.lines().skip(1).filter_map(tcp_row).collect();
    let exact = rows.iter().find(|(l, r, _)| *l == local && *r == remote).map(|(_, _, i)| *i)?;
    if exact != 0 {
        return Some(exact);
    }
    rows.iter().find(|(l, r, i)| *l == local && r.port() == 0 && r.ip().is_unspecified() && *i != 0).map(|(_, _, i)| *i)
}

#[cfg(target_os = "linux")]
fn owner(local: SocketAddr, remote: SocketAddr) -> Option<u32> {
    let table = std::fs::read_to_string("/proc/net/tcp").ok()?;
    let inode = tcp_inode(&table, local, remote)?;
    let want = format!("socket:[{inode}]");
    for p in std::fs::read_dir("/proc").ok()?.flatten() {
        let Some(pid) = p.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let Ok(fds) = std::fs::read_dir(p.path().join("fd")) else { continue };
        if fds.flatten().any(|fd| std::fs::read_link(fd.path()).is_ok_and(|t| t.as_os_str() == want.as_str())) {
            return Some(pid);
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn exe(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

// ---- macOS --------------------------------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod libproc {
    use std::ffi::{c_int, c_void};
    extern "C" {
        pub fn proc_listallpids(buffer: *mut c_void, buffersize: c_int) -> c_int;
        pub fn proc_pidinfo(pid: c_int, flavor: c_int, arg: u64, buffer: *mut c_void, buffersize: c_int) -> c_int;
        pub fn proc_pidfdinfo(pid: c_int, fd: c_int, flavor: c_int, buffer: *mut c_void, buffersize: c_int) -> c_int;
        pub fn proc_pidpath(pid: c_int, buffer: *mut c_void, buffersize: u32) -> c_int;
    }
    pub const PROC_PIDLISTFDS: c_int = 1;
    pub const PROX_FDTYPE_SOCKET: u32 = 2;
    pub const PROC_PIDFDSOCKETINFO: c_int = 3;
    // struct socket_fdinfo (xnu bsd/sys/proc_info.h), offsets from its start: proc_fileinfo (24 bytes), then
    // socket_info: vinfo_stat (136) to 160, soi_so and soi_pcb (u64) to 176, soi_type, soi_protocol, soi_family
    // (int) at 176/180/184, eight shorts to 204, soi_oobmark to 208, soi_rcv and soi_snd (sockbuf_info, 24 each) to
    // 256, soi_kind at 256, rfu_1 at 260, the soi_proto union at 264
    pub const SOI_FAMILY: usize = 184;
    pub const SOI_KIND: usize = 256;
    pub const SOI_PROTO: usize = 264;
    /// in_sockinfo: insi_fport, insi_lport (ints, network order), then at 32 insi_faddr and at 48 insi_laddr
    /// (16-byte unions; an IPv4 address is their last 4 bytes)
    pub const INSI_FPORT: usize = SOI_PROTO;
    pub const INSI_LPORT: usize = SOI_PROTO + 4;
    pub const INSI_FADDR4: usize = SOI_PROTO + 32 + 12;
    pub const INSI_LADDR4: usize = SOI_PROTO + 48 + 12;
    pub const SOCKINFO_IN: i32 = 1;
    pub const SOCKINFO_TCP: i32 = 2;
}

#[cfg(target_os = "macos")]
fn owner(local: SocketAddr, remote: SocketAddr) -> Option<u32> {
    use libproc::*;
    use std::ffi::c_void;
    let (SocketAddr::V4(local), SocketAddr::V4(remote)) = (local, remote) else { return None };
    let n = unsafe { proc_listallpids(std::ptr::null_mut(), 0) };
    if n <= 0 {
        return None;
    }
    let mut pids = vec![0i32; n as usize * 2];
    let got = unsafe { proc_listallpids(pids.as_mut_ptr().cast(), (pids.len() * 4) as i32) };
    if got <= 0 {
        return None;
    }
    pids.truncate(got as usize);
    let i32_at = |b: &[u8], at: usize| i32::from_ne_bytes(b[at..at + 4].try_into().unwrap());
    let ip_at = |b: &[u8], at: usize| std::net::Ipv4Addr::new(b[at], b[at + 1], b[at + 2], b[at + 3]);
    let mut info = vec![0u8; 2048];
    // a connection still in a listener's accept queue is in no process's fds yet (a client asking right after its
    // connect): then the process listening on `local` is the one
    let mut listener = None;
    for pid in pids {
        // the process's fds: proc_fdinfo { int32 proc_fd; uint32 proc_fdtype }
        let mut fds = vec![0u32; 2 * 1024];
        let bytes = unsafe { proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds.as_mut_ptr().cast::<c_void>(), (fds.len() * 4) as i32) };
        if bytes <= 0 {
            continue;
        }
        for fd in fds[..bytes as usize / 4].chunks_exact(2) {
            if fd[1] != PROX_FDTYPE_SOCKET {
                continue;
            }
            let got = unsafe { proc_pidfdinfo(pid, fd[0] as i32, PROC_PIDFDSOCKETINFO, info.as_mut_ptr().cast::<c_void>(), info.len() as i32) };
            if got <= 0 || (got as usize) < INSI_LADDR4 + 4 {
                continue;
            }
            let b = &info[..];
            let kind = i32_at(b, SOI_KIND);
            if i32_at(b, SOI_FAMILY) != 2 || (kind != SOCKINFO_IN && kind != SOCKINFO_TCP) {
                continue;
            }
            let port = |at: usize| u16::from_be(i32_at(b, at) as u16);
            if port(INSI_LPORT) == local.port() && port(INSI_FPORT) == remote.port() && ip_at(b, INSI_LADDR4) == *local.ip() && ip_at(b, INSI_FADDR4) == *remote.ip() {
                return Some(pid as u32);
            }
            if listener.is_none() && port(INSI_LPORT) == local.port() && port(INSI_FPORT) == 0 && (ip_at(b, INSI_LADDR4) == *local.ip() || ip_at(b, INSI_LADDR4).is_unspecified()) {
                listener = Some(pid as u32);
            }
        }
    }
    listener
}

#[cfg(target_os = "macos")]
fn exe(pid: u32) -> Option<PathBuf> {
    let mut buf = vec![0u8; 4096];
    let n = unsafe { libproc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
    (n > 0).then(|| {
        buf.truncate(n as usize);
        PathBuf::from(String::from_utf8_lossy(&buf).into_owned())
    })
}

// ---- elsewhere: never told ----------------------------------------------------------------------------------

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn owner(_: SocketAddr, _: SocketAddr) -> Option<u32> {
    None
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn exe(_: u32) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod linux_table_tests {
    use super::*;

    /// A connection to a listener on 127.0.0.1:45000 not accepted yet: its row has inode 0, the listener's is the one.
    #[test]
    fn a_connection_not_yet_accepted_is_the_listeners() {
        let table = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 0100007F:AFC8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0\n\
   1: 0100007F:AFC8 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000        0 0 1 0 20 4 30 10 -1\n\
   2: 0100007F:D431 0100007F:AFC8 01 00000000:00000000 00:00000000 00000000  1000        0 333 1 0 20 4 30 10 -1\n";
        let server = SocketAddr::from(([127, 0, 0, 1], 45000));
        let client = SocketAddr::from(([127, 0, 0, 1], 54321));
        // the client asking who the server is: the listener's inode
        assert_eq!(tcp_inode(table, server, client), Some(111));
        // the server asking who the client is: the client's own socket
        assert_eq!(tcp_inode(table, client, server), Some(333));
        // no such connection: none (not the listener's)
        assert_eq!(tcp_inode(table, server, SocketAddr::from(([127, 0, 0, 1], 1))), None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn me() -> String {
        std::env::current_exe().unwrap().to_string_lossy().into_owned()
    }

    /// The client's side, right after its connect and before the server's accept (the app checking its daemon):
    /// the server is the process listening there. And after the accept, too.
    #[test]
    fn the_server_of_a_connection_is_known_before_and_after_the_accept() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let c = TcpStream::connect(l.local_addr().unwrap()).unwrap();
        assert_eq!(of(&c).map(|(pid, _)| pid), Some(std::process::id()), "before the accept");
        let (_s, _) = l.accept().unwrap();
        assert_eq!(of(&c).map(|(pid, _)| pid), Some(std::process::id()), "after the accept");
    }

    #[test]
    fn a_connection_from_this_process_is_this_executable() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let _c = TcpStream::connect(l.local_addr().unwrap()).unwrap();
        let (s, _) = l.accept().unwrap();
        let (pid, exe) = of(&s).expect("the peer is found");
        assert_eq!(pid, std::process::id());
        // the same file (a path may come back in another spelling: symlinks, case)
        let canon = |p: &str| std::fs::canonicalize(p).unwrap();
        assert_eq!(canon(&exe), canon(&me()));
    }

    /// Another program connecting (curl, where there is one): its own executable, not ours.
    #[test]
    fn a_connection_from_another_program_is_that_program() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let Ok(mut child) = std::process::Command::new("curl").args(["-s", "-m", "10", &format!("http://127.0.0.1:{port}/")]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn() else {
            eprintln!("no curl here: skipped");
            return;
        };
        let (s, _) = l.accept().unwrap();
        let found = of(&s);
        drop(s);
        let _ = child.kill();
        let _ = child.wait();
        let (pid, exe) = found.expect("the peer is found");
        assert_eq!(pid, child.id());
        assert!(!same_exe(&exe, &me()));
        assert!(std::path::Path::new(&exe).file_stem().unwrap().to_string_lossy().eq_ignore_ascii_case("curl"), "{exe}");
    }

    #[test]
    fn proc_net_tcp_rows_read_the_wire_bytes_and_host_order_ports() {
        let line = "   3: 0100007F:D431 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1000        0 123456 1 0000000000000000 20 4 30 10 -1";
        let (l, r, inode) = tcp_row(line).unwrap();
        if cfg!(target_endian = "little") {
            assert_eq!(l, "127.0.0.1:54321".parse().unwrap());
            assert_eq!(r, "127.0.0.1:8080".parse().unwrap());
        }
        assert_eq!(inode, 123456);
        assert!(tcp_row("  sl  local_address rem_address").is_none());
    }

    #[test]
    fn executables_compare_as_their_os_does() {
        assert!(same_exe("/a/b", "/a/b"));
        assert!(!same_exe("/a/b", "/a/c"));
        assert_eq!(same_exe(r"C:\A\maestro.exe", r"c:\a\MAESTRO.exe"), cfg!(windows));
    }
}
