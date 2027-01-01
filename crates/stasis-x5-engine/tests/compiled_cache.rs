#![cfg(unix)]
use sha2::{Digest,Sha256};
use std::{fs,path::{Path,PathBuf},os::unix::fs::{PermissionsExt,symlink},process::Command,time::{SystemTime,UNIX_EPOCH}};
struct Fixture(PathBuf);
impl Fixture{
    fn new()->Self{
        let path=fs::canonicalize(std::env::temp_dir()).unwrap().join(format!("stasis-cache-cli-{}-{}",std::process::id(),SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&path).unwrap();fs::set_permissions(&path,fs::Permissions::from_mode(0o700)).unwrap();Self(path)
    }
}
impl Drop for Fixture{fn drop(&mut self){let _=fs::remove_dir_all(&self.0);}}
fn cli(home:&Path,custom:Option<&Path>,disabled:bool){
    let mut cmd=Command::new(env!("CARGO_BIN_EXE_stasis-x5"));cmd.env("HOME",home).env_remove("STASIS_X5_CACHE_DIR").env_remove("STASIS_X5_DISABLE_CACHE");
    if let Some(path)=custom{cmd.env("STASIS_X5_CACHE_DIR",path);}
    if disabled{cmd.env("STASIS_X5_DISABLE_CACHE","1");}
    let output=cmd.args(["eval","40+2"]).output().unwrap();
    assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));assert_eq!(String::from_utf8_lossy(&output.stdout).trim(),"42");
}
fn checked_bytes(path:&Path)->Vec<u8>{
    let bytes=fs::read(path).unwrap();assert_eq!(&bytes[..8],b"STX5CW01");
    assert_eq!(u64::from_le_bytes(bytes[8..16].try_into().unwrap()) as usize,bytes.len()-80);
    assert_eq!(&bytes[48..80],&Sha256::digest(&bytes[80..])[..]);bytes
}
#[test]
fn default_home_private_cache_rebuilds_corrupt_header_and_payload_in_fresh_processes(){
    let home=Fixture::new();cli(&home.0,None,false);
    let dir=home.0.join(".cache/stasis-x5");assert_eq!(fs::metadata(&dir).unwrap().permissions().mode()&0o777,0o700);
    let path=fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    assert_eq!(fs::metadata(&path).unwrap().permissions().mode()&0o777,0o600);
    let mut corrupt=checked_bytes(&path);let original_key=corrupt[16..48].to_vec();
    corrupt[80]^=1;fs::write(&path,&corrupt).unwrap();cli(&home.0,None,false);
    let mut corrupt=checked_bytes(&path);assert_eq!(&corrupt[16..48],original_key.as_slice());
    corrupt[0]^=1;fs::write(&path,&corrupt).unwrap();cli(&home.0,None,false);
    let repaired=checked_bytes(&path);assert_eq!(&repaired[16..48],original_key.as_slice());
    // Old raw native bytes are deliberately refused under the new policy.
    fs::write(&path,&repaired[80..]).unwrap();cli(&home.0,None,false);checked_bytes(&path);
}
#[test]
fn custom_insecure_symlink_and_disabled_caches_compile_without_touching_files(){
    let home=Fixture::new();let public=home.0.join("public");fs::create_dir(&public).unwrap();fs::set_permissions(&public,fs::Permissions::from_mode(0o755)).unwrap();
    let marker=public.join("sentinel");fs::write(&marker,b"unchanged").unwrap();cli(&home.0,Some(&public),false);
    assert_eq!(fs::read_dir(&public).unwrap().count(),1);assert_eq!(fs::read(&marker).unwrap(),b"unchanged");
    let link=home.0.join("link");symlink(&public,&link).unwrap();cli(&home.0,Some(&link),false);assert_eq!(fs::read_dir(&public).unwrap().count(),1);
    let disabled=home.0.join("disabled");cli(&home.0,Some(&disabled),true);assert!(!disabled.exists());
}
