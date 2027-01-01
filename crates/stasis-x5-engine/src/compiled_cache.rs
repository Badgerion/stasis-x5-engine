//! Private Unix cache for trusted Wasmtime executable modules. No guest or
//! tenant-supplied path is accepted. The same effective Unix user (including
//! trusted host code) can still alter files: this is not an authentication
//! mechanism. Unsupported/insecure paths fall back to in-memory compilation.
use std::{ffi::{CStr,CString,OsStr},fs::File,io::{self,Read,Write},os::{fd::{AsRawFd,FromRawFd},unix::{ffi::OsStrExt,fs::MetadataExt}},path::{Component,Path,PathBuf},sync::atomic::{AtomicU64,Ordering}};
use sha2::{Digest,Sha256};
const MAX_CACHE_BYTES:usize=128*1024*1024;
const CACHE_MAGIC:&[u8;8]=b"STX5CW01";
const ENVELOPE_HEADER:usize=8+8+32+32;
/// Cache identity binds the exact guest image and Wasmtime's documented
/// compilation compatibility key (engine configuration, compiler target,
/// flags and version). Separate epoch and ordinary stores are explicit.
pub(super) fn envelope_key(guest:&[u8],engine:&wasmtime::Engine,epoch:bool)->[u8;32]{
    use std::hash::{Hash,Hasher};
    let mut compatibility=std::collections::hash_map::DefaultHasher::new();
    engine.precompile_compatibility_hash().hash(&mut compatibility);
    let mut hash=Sha256::new();hash.update(b"stasis-compiled-cache-v1\0");
    hash.update(Sha256::digest(guest));hash.update(compatibility.finish().to_le_bytes());hash.update([u8::from(epoch)]);
    hash.finalize().into()
}
pub(super) fn encode_envelope(key:&[u8;32],payload:&[u8])->io::Result<Vec<u8>>{
    if payload.is_empty()||payload.len()>MAX_CACHE_BYTES-ENVELOPE_HEADER{return Err(denied())}
    let mut out=Vec::with_capacity(ENVELOPE_HEADER+payload.len());
    out.extend_from_slice(CACHE_MAGIC);out.extend_from_slice(&(payload.len() as u64).to_le_bytes());
    out.extend_from_slice(key);out.extend_from_slice(&Sha256::digest(payload));out.extend_from_slice(payload);Ok(out)
}
pub(super) fn decode_envelope<'a>(key:&[u8;32],bytes:&'a[u8])->Option<&'a[u8]>{
    if bytes.len()<=ENVELOPE_HEADER||bytes.len()>MAX_CACHE_BYTES||&bytes[..8]!=CACHE_MAGIC{return None}
    let len=u64::from_le_bytes(bytes[8..16].try_into().ok()?);
    let payload=&bytes[ENVELOPE_HEADER..];
    if len!=payload.len() as u64||bytes[16..48]!=key[..]||bytes[48..80]!=Sha256::digest(payload)[..]{return None}
    Some(payload)
}
const DIRECTORY_FLAGS:i32=libc::O_RDONLY|libc::O_DIRECTORY|libc::O_NOFOLLOW|libc::O_CLOEXEC;
fn denied()->io::Error{io::Error::new(io::ErrorKind::PermissionDenied,"compiled cache path is not private and trusted")}
fn c_string(s:&OsStr)->io::Result<CString>{CString::new(s.as_bytes()).map_err(|_|denied())}
fn opened(fd:i32)->io::Result<File>{if fd<0{Err(io::Error::last_os_error())}else{Ok(unsafe{File::from_raw_fd(fd)})}}
fn open_directory_at(parent:&File,name:&CStr)->io::Result<File>{
    match opened(unsafe{libc::openat(parent.as_raw_fd(),name.as_ptr(),DIRECTORY_FLAGS)}){
        Err(e) if e.kind()==io::ErrorKind::NotFound=>{
            if unsafe{libc::mkdirat(parent.as_raw_fd(),name.as_ptr(),0o700)}<0 {
                let err=io::Error::last_os_error();if err.kind()!=io::ErrorKind::AlreadyExists{return Err(err)}
            }
            // Another process could have created it first. Never trust the
            // path operation: validate the directory actually opened below.
            opened(unsafe{libc::openat(parent.as_raw_fd(),name.as_ptr(),DIRECTORY_FLAGS)})
        }
        value=>value,
    }
}
fn directory_allowed(file:&File,euid:u32,leaf:bool)->io::Result<()> {
    let m=file.metadata()?;let mode=m.mode();
    if !m.is_dir(){return Err(denied())}
    // All path ancestors must be owned by root or our effective user and
    // not writable by other users. Trusted sticky directories (e.g. /tmp)
    // also protect descendant entries owned by root/us from replacement.
    if (m.uid()!=0&&m.uid()!=euid)||(mode&0o022!=0&&mode&0o1000==0){return Err(denied())}
    if leaf&&(m.uid()!=euid||mode&0o077!=0){return Err(denied())}
    Ok(())
}
fn single_name(name:&str)->io::Result<CString>{
    if name.is_empty()||name=="."||name==".."||name.contains('/') {return Err(denied())}
    c_string(OsStr::new(name))
}
fn file_allowed(file:&File,euid:u32)->io::Result<u64>{
    let m=file.metadata()?;
    if !m.is_file()||m.uid()!=euid||m.mode()&0o077!=0||m.nlink()!=1||m.len()==0||m.len()>MAX_CACHE_BYTES as u64{return Err(denied())}
    Ok(m.len())
}

pub(super) struct CacheDirectory{dir:File,euid:u32}
impl CacheDirectory{
    pub(super) fn from_environment()->Option<Self>{
        if std::env::var_os("STASIS_X5_DISABLE_CACHE").as_deref()==Some(OsStr::new("1")){return None}
        let path=std::env::var_os("STASIS_X5_CACHE_DIR").map(PathBuf::from)
            .or_else(||std::env::var_os("HOME").map(|home|PathBuf::from(home).join(".cache/stasis-x5")))?;
        Self::open(&path).ok()
    }
    fn open(path:&Path)->io::Result<Self>{
        let mut components=path.components();
        if components.next()!=Some(Component::RootDir){return Err(denied())}
        let euid=unsafe{libc::geteuid()};
        let root=CString::new("/").unwrap();
        let mut dir=opened(unsafe{libc::open(root.as_ptr(),DIRECTORY_FLAGS)})?;
        directory_allowed(&dir,euid,false)?;
        let mut any=false;
        for part in components{
            let Component::Normal(name)=part else{return Err(denied())};
            any=true;dir=open_directory_at(&dir,&c_string(name)?)?;
            directory_allowed(&dir,euid,false)?;
        }
        if !any{return Err(denied())}
        directory_allowed(&dir,euid,true)?;
        Ok(Self{dir,euid})
    }
    pub(super) fn read(&self,name:&str)->io::Result<Option<Vec<u8>>>{
        let name=single_name(name)?;
        let file=match opened(unsafe{libc::openat(self.dir.as_raw_fd(),name.as_ptr(),libc::O_RDONLY|libc::O_NOFOLLOW|libc::O_NONBLOCK|libc::O_CLOEXEC)}){
            Ok(file)=>file,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(None),Err(e)=>return Err(e),
        };
        let size=file_allowed(&file,self.euid)?;
        let mut bytes=Vec::with_capacity(size as usize);
        file.take(MAX_CACHE_BYTES as u64+1).read_to_end(&mut bytes)?;
        if bytes.len() as u64!=size{return Err(denied())}
        // Deserialization uses these already-read bytes, not a reopened path
        // or an executable mmap of a file another process might replace.
        Ok(Some(bytes))
    }
    pub(super) fn publish(&self,name:&str,bytes:&[u8])->io::Result<()> {
        if bytes.is_empty()||bytes.len()>MAX_CACHE_BYTES{return Err(denied())}
        let name=single_name(name)?;static NEXT:AtomicU64=AtomicU64::new(0);
        let temp=CString::new(format!(".stasis-{}-{}.tmp",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed))).unwrap();
        let fd=self.dir.as_raw_fd();
        let mut file=opened(unsafe{libc::openat(fd,temp.as_ptr(),libc::O_WRONLY|libc::O_CREAT|libc::O_EXCL|libc::O_NOFOLLOW|libc::O_CLOEXEC,0o600)})?;
        let result=file.write_all(bytes).and_then(|_|file_allowed(&file,self.euid).map(|_|()));drop(file);
        let result=result.and_then(|_|if unsafe{libc::renameat(fd,temp.as_ptr(),fd,name.as_ptr())}<0{Err(io::Error::last_os_error())}else{Ok(())});
        if result.is_err(){unsafe{libc::unlinkat(fd,temp.as_ptr(),0)};}
        result
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    use std::{fs,os::unix::fs::{symlink,PermissionsExt},time::{SystemTime,UNIX_EPOCH}};
    struct Fixture(PathBuf);
    impl Fixture{
        fn new()->Self{
            // Test on a real private directory, under the current user's
            // directory or a trusted sticky Unix temporary directory.
            let parent=fs::canonicalize(std::env::temp_dir()).unwrap();
            let path=parent.join(format!(".stasis-cache-test-{}-{}",std::process::id(),SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
            fs::create_dir(&path).unwrap();fs::set_permissions(&path,fs::Permissions::from_mode(0o700)).unwrap();Self(path)
        }
        fn child(&self,name:&str)->PathBuf{self.0.join(name)}
    }
    impl Drop for Fixture{fn drop(&mut self){let _=fs::remove_dir_all(&self.0);}}
    #[test]
    fn cache_path_admission_checks_ancestors_leaf_and_symlinks(){
        let f=Fixture::new();let private=f.child("cache");
        let d=CacheDirectory::open(&private).unwrap();assert_eq!(fs::metadata(&private).unwrap().mode()&0o077,0);
        d.publish("module",b"ok").unwrap();assert_eq!(d.read("module").unwrap().unwrap(),b"ok");
        fs::set_permissions(&private,fs::Permissions::from_mode(0o755)).unwrap();assert!(CacheDirectory::open(&private).is_err());
        fs::set_permissions(&private,fs::Permissions::from_mode(0o700)).unwrap();
        let link=f.child("link");symlink(&private,&link).unwrap();assert!(CacheDirectory::open(&link).is_err());assert!(CacheDirectory::open(&link.join("nested")).is_err());
        fs::set_permissions(&f.0,fs::Permissions::from_mode(0o777)).unwrap();assert!(CacheDirectory::open(&private).is_err());
        fs::set_permissions(&f.0,fs::Permissions::from_mode(0o700)).unwrap();
        assert!(CacheDirectory::open(Path::new("relative-cache")).is_err());
        assert!(CacheDirectory::open(&private.join("../cache")).is_err());
    }
    #[test]
    fn cache_opened_file_admission_rejects_links_permissions_and_special_files(){
        let f=Fixture::new();let d=CacheDirectory::open(&f.0).unwrap();
        assert!(d.read("missing").unwrap().is_none());d.publish("valid",b"trusted").unwrap();
        let file=f.child("valid");assert_eq!(fs::metadata(&file).unwrap().mode()&0o077,0);
        assert!(file_allowed(&File::open(&file).unwrap(),d.euid.wrapping_add(1)).is_err());
        fs::set_permissions(&file,fs::Permissions::from_mode(0o644)).unwrap();assert!(d.read("valid").is_err());
        fs::set_permissions(&file,fs::Permissions::from_mode(0o600)).unwrap();
        let symlink_path=f.child("sym");symlink(&file,symlink_path).unwrap();assert!(d.read("sym").is_err());
        fs::hard_link(&file,f.child("hard")).unwrap();assert!(d.read("hard").is_err());assert!(d.read("valid").is_err());fs::remove_file(f.child("hard")).unwrap();
        let fifo=c_string(f.child("fifo").as_os_str()).unwrap();assert_eq!(unsafe{libc::mkfifo(fifo.as_ptr(),0o600)},0);assert!(d.read("fifo").is_err());
        // Replacing an artifact with a symbolic link after opening its
        // cache directory is still rejected by descriptor-relative open.
        let holder=f.child("holder");fs::rename(&file,&holder).unwrap();symlink(&holder,&file).unwrap();assert!(d.read("valid").is_err());
        assert!(d.read("../holder").is_err());assert!(d.publish("../escape",b"bad").is_err());
    }
    #[test]
    fn cache_envelope_rejects_raw_truncated_wrong_identity_and_corrupt_bytes(){
        let key=[0x37;32];let payload=b"a validated module";let encoded=encode_envelope(&key,payload).unwrap();
        assert_eq!(decode_envelope(&key,&encoded),Some(payload.as_slice()));
        for index in [0,8,16,48,ENVELOPE_HEADER]{let mut bad=encoded.clone();bad[index]^=1;assert!(decode_envelope(&key,&bad).is_none());}
        assert!(decode_envelope(&[0x38;32],&encoded).is_none());
        assert!(decode_envelope(&key,payload).is_none());assert!(decode_envelope(&key,&encoded[..encoded.len()-1]).is_none());
        let mut trailing=encoded.clone();trailing.push(0);assert!(decode_envelope(&key,&trailing).is_none());
        let engine=wasmtime::Engine::default();assert_ne!(envelope_key(b"A",&engine,false),envelope_key(b"B",&engine,false));
        assert_ne!(envelope_key(b"A",&engine,false),envelope_key(b"A",&engine,true));
        let mut config=wasmtime::Config::new();config.epoch_interruption(true);
        let altered=wasmtime::Engine::new(&config).unwrap();assert_ne!(envelope_key(b"A",&engine,false),envelope_key(b"A",&altered,false));
    }
    #[test]
    fn atomic_cache_publication_exposes_only_complete_images(){
        let f=Fixture::new();let dir=CacheDirectory::open(&f.0).unwrap();
        let old=vec![0x11;1024*1024];let new=vec![0x77;1024*1024];dir.publish("module",&old).unwrap();
        let writer_dir=CacheDirectory::open(&f.0).unwrap();let (old2,new2)=(old.clone(),new.clone());
        let writer=std::thread::spawn(move||{for _ in 0..20{writer_dir.publish("module",&new2).unwrap();writer_dir.publish("module",&old2).unwrap();}});
        let mut successful=0;
        for _ in 0..100{match dir.read("module"){
            Ok(Some(bytes))=>{assert!(bytes==old||bytes==new);successful+=1;},
            // A replaced, already-open old file can have nlink=0 when
            // admission inspects it; fail closed and recompile if that
            // narrow race occurs, never deserialize uncertain bytes.
            Err(e) if e.kind()==io::ErrorKind::PermissionDenied=>{},
            other=>panic!("unexpected cache read result: {other:?}"),
        }}
        assert!(successful>0);
        writer.join().unwrap();assert_eq!(fs::read_dir(&f.0).unwrap().count(),1);
    }
}
