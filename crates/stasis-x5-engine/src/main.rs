// CLI: stasis-x5 eval <code> | snapshot <file> <code> | restore <file> <code>
//      stasis-x5 base <file> | fork <base> <diff-out> <code> | info <file>
use stasis_x5_engine::*;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let host = host_table(vec![]);
    let run = || -> Result<String, StasisSnapshotError> {
        match args.get(1).map(|s| s.as_str()) {
            Some("eval") => {
                let mut e = create_engine(host, system_clock())?;
                Ok(e.eval(&args[2])?.to_string())
            }
            Some("base") => {
                let bytes = create_base_image(host, system_clock())?;
                std::fs::write(&args[2], &bytes).unwrap();
                Ok(format!("base {} bytes", bytes.len()))
            }
            Some("snapshot") => {
                let mut e = create_engine(host, system_clock())?;
                e.eval(&args[3])?;
                let bytes = e.snapshot_full();
                std::fs::write(&args[2], &bytes).unwrap();
                Ok(format!("snapshot {} bytes", bytes.len()))
            }
            Some("restore") => {
                let bytes = std::fs::read(&args[2]).unwrap();
                let mut e = restore_engine(&[&bytes], None, host, system_clock())?;
                Ok(e.eval(&args[3])?.to_string())
            }
            Some("fork") => {
                let base = std::fs::read(&args[2]).unwrap();
                let mut e = fork_engine(&base, host, system_clock())?;
                e.eval(&args[4])?;
                let diff = e.snapshot();
                std::fs::write(&args[3], &diff).unwrap();
                Ok(format!("diff {} bytes", diff.len()))
            }
            Some("restore-diff") => {
                let base = std::fs::read(&args[2]).unwrap();
                let diff = std::fs::read(&args[3]).unwrap();
                let mut e = restore_engine(&[&diff], Some(&base), host, system_clock())?;
                Ok(e.eval(&args[4])?.to_string())
            }
            Some("info") => {
                let bytes = std::fs::read(&args[2]).unwrap();
                let h = decode_header(&bytes)?;
                Ok(serde_json::to_string_pretty(&h).unwrap())
            }
            _ => Ok("usage: stasis-x5 eval|base|snapshot|restore|fork|restore-diff|info ...".to_string()),
        }
    };
    match run() {
        Ok(out) => { println!("{out}"); ExitCode::SUCCESS }
        Err(e) => { eprintln!("error: {e}"); ExitCode::FAILURE }
    }
}
