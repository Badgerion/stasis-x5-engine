// Snapshot format v2, byte-compatible container with the JavaScript host
// (decodes v1 and v2). Layout: magic "STASIS01", uint32LE header length,
// UTF-8 JSON header, brotli payload. Kinds: full, base, pagediff,
// incremental (v1 legacy).
//
// The container is shared; the memory image inside is not. A snapshot is a
// raw linear-memory image of one specific guest binary, so the Rust host
// stamps engineAbi in the header and refuses images from another ABI with
// a named error instead of reviving garbage. JavaScript-host snapshots
// carry no engineAbi and are refused by restore, but still decode and
// materialize here for inspection and migration tooling.
//
// Integrity is sha256 checksums: corruption detection, not authentication
// or encryption. Restore is code execution; the production envelope must be
// authenticated encryption wrapping this format. Not faked here.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use std::io::Read;

pub const MAGIC: &[u8; 8] = b"STASIS01";
pub const FORMAT_VERSION: u32 = 2;
pub const MAX_CHAIN_DEPTH: u32 = 16;
pub const PAGE_SIZE: usize = 4096;
pub const MAX_SNAPSHOT_MEMORY_BYTES: usize = 1usize << 31;
pub const MAX_SNAPSHOT_HEADER_BYTES: usize = 64 * 1024;
pub const MAX_CHAIN_ARTIFACTS: usize = MAX_CHAIN_DEPTH as usize + 2;
pub const REBASE_DIRTY_FRACTION: f64 = 0.25;
pub const REBASE_PAYLOAD_FRACTION: f64 = 0.6;
pub const ENGINE_ABI: &str = "guest-wasm-quickjs-2";

#[derive(Debug, Clone)]
pub struct StasisSnapshotError {
    pub code: &'static str,
    pub message: String,
}
impl StasisSnapshotError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}
impl fmt::Display for StasisSnapshotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for StasisSnapshotError {}
pub type Result<T> = std::result::Result<T, StasisSnapshotError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub format_version: u32,
    pub kind: String,
    pub host_table_version: u32,
    pub host_table_hash: String,
    pub memory_size: usize,
    #[serde(default)]
    pub base_id: Option<String>,
    #[serde(default)]
    pub base_version: Option<u32>,
    #[serde(default)]
    pub page_size: Option<usize>,
    #[serde(default)]
    pub dirty_page_count: Option<usize>,
    #[serde(default)]
    pub chain_depth: u32,
    #[serde(default)]
    pub rebased_from: Option<String>,
    pub payload_sha256: String,
    #[serde(default)]
    pub memory_sha256: Option<String>,
    #[serde(default)]
    pub image_page_hash: Option<String>,
    #[serde(default)]
    pub engine_abi: Option<String>,
    /// Hash of the exact guest WASM plus the effective bootstrap, not merely the ABI name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guest_image_sha256: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}
pub fn snapshot_id(bytes: &[u8]) -> String {
    sha256_hex(bytes)
}

fn compress(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let params = brotli::enc::BrotliEncoderParams { quality: 5, ..Default::default() };
    brotli::BrotliCompress(&mut &bytes[..], &mut out, &params).expect("brotli compress");
    out
}
fn expected_payload_size(header: &Header) -> Result<usize> {
    if header.format_version != 1 && header.format_version != FORMAT_VERSION {
        return Err(StasisSnapshotError::new("unsupported-version", "unsupported snapshot format version"));
    }
    if header.memory_size > MAX_SNAPSHOT_MEMORY_BYTES {
        return Err(StasisSnapshotError::new("snapshot-memory-limit", "snapshot memory size exceeds container limits"));
    }
    if header.chain_depth > MAX_CHAIN_DEPTH {
        return Err(StasisSnapshotError::new("chain-too-deep", "snapshot chain depth exceeds limit"));
    }
    match header.kind.as_str() {
        "full" | "base" | "incremental" => Ok(header.memory_size),
        "pagediff" => {
            let count = header.dirty_page_count.filter(|n| *n <= header.memory_size.div_ceil(PAGE_SIZE))
                .ok_or_else(|| StasisSnapshotError::new("bad-page", "invalid dirty page count"))?;
            if header.page_size != Some(PAGE_SIZE) {
                return Err(StasisSnapshotError::new("bad-page", "invalid pagediff page size"));
            }
            if !header.image_page_hash.as_ref().is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
                return Err(StasisSnapshotError::new("bad-header", "pagediff requires a resulting image checksum"));
            }
            count.checked_mul(4 + PAGE_SIZE).ok_or_else(|| StasisSnapshotError::new("size-mismatch", "pagediff size overflow"))
        }
        _ => Err(StasisSnapshotError::new("bad-kind", "unknown snapshot kind")),
    }
}
fn decompress(bytes: &[u8], expected: usize) -> Result<Vec<u8>> {
    // Read no more than the declared size + one sentinel byte. Never
    // inflate an attacker-controlled compressed payload without a bound.
    let mut out = Vec::new();
    brotli::Decompressor::new(bytes, 8192).take(expected as u64 + 1).read_to_end(&mut out)
        .map_err(|_| StasisSnapshotError::new("decompress-failed", "snapshot payload failed bounded brotli decompression"))?;
    if out.len() > expected {
        return Err(StasisSnapshotError::new("decompress-failed", "snapshot payload exceeds declared size"));
    }
    if out.len() != expected {
        return Err(StasisSnapshotError::new("size-mismatch", "snapshot payload size does not match header"));
    }
    Ok(out)
}

/// 64-bit page hash index, identical algorithm to the JavaScript host:
/// two FNV variants over 32-bit little-endian words.
pub fn page_hash_index(memory: &[u8], page_size: usize) -> Vec<u64> {
    let page_count = memory.len().div_ceil(page_size);
    let mut out = vec![0u64; page_count];
    let words_per_page = page_size / 4;
    for p in 0..page_count {
        let mut h1: u32 = 0x811c9dc5;
        let mut h2: u32 = 0x01000193;
        let start = p * words_per_page;
        let end = ((p + 1) * words_per_page).min(memory.len() / 4);
        for i in start..end {
            let w = u32::from_le_bytes(memory[i * 4..i * 4 + 4].try_into().unwrap());
            h1 = (h1 ^ w).wrapping_mul(0x01000193);
            h2 = (h2 ^ w.rotate_left(16)).wrapping_mul(0x85ebca6b);
        }
        out[p] = ((h1 as u64) << 32) | h2 as u64;
    }
    out
}
pub fn page_index_hash(index: &[u64]) -> String {
    let mut bytes = Vec::with_capacity(index.len() * 8);
    for v in index {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    sha256_hex(&bytes)
}

/// Memcmp scan against a retained base image. No write barrier exists in
/// WASM linear memory; the scan reads full memory and hashes only dirty
/// pages. Returns dirty indices plus the resulting page-hash index.
pub fn scan_dirty_pages(memory: &[u8], base: &[u8], base_index: &[u64]) -> (Vec<u32>, Vec<u64>) {
    let mut index = base_index.to_vec();
    let mut dirty = Vec::new();
    let page_count = memory.len().div_ceil(PAGE_SIZE);
    for p in 0..page_count {
        let start = p * PAGE_SIZE;
        let end = (start + PAGE_SIZE).min(memory.len());
        if memory[start..end] != base[start..end] {
            dirty.push(p as u32);
            index[p] = page_hash_index(&memory[start..end], PAGE_SIZE)[0];
        }
    }
    (dirty, index)
}

pub fn encode_page_diff(memory: &[u8], base: &[u8], dirty: &[u32]) -> Vec<u8> {
    let mut out = vec![0u8; dirty.len() * (4 + PAGE_SIZE)];
    for (i, page) in dirty.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&page.to_le_bytes());
        let start = *page as usize * PAGE_SIZE;
        let dest = dirty.len() * 4 + i * PAGE_SIZE;
        for w in 0..PAGE_SIZE {
            let a = memory.get(start + w).copied().unwrap_or(0);
            let b = base.get(start + w).copied().unwrap_or(0);
            out[dest + w] = a ^ b;
        }
    }
    out
}

pub fn apply_page_diff(memory: &mut [u8], payload: &[u8], header: &Header, base_index: Option<&[u64]>) -> Result<Vec<u64>> {
    let page_size = PAGE_SIZE;
    let expected = expected_payload_size(header)?;
    if header.kind != "pagediff" || header.memory_size != memory.len() || payload.len() != expected {
        return Err(StasisSnapshotError::new("size-mismatch", "pagediff shape does not match target memory"));
    }
    let count = header.dirty_page_count.unwrap();
    let mut previous = None;
    for i in 0..count {
        let page = u32::from_le_bytes(payload[i*4..i*4+4].try_into().unwrap()) as usize;
        if previous.is_some_and(|p| page <= p) || page >= memory.len().div_ceil(PAGE_SIZE) {
            return Err(StasisSnapshotError::new("bad-page", "invalid or duplicate pagediff page"));
        }
        previous = Some(page);
    }
    for i in 0..count {
        let page = u32::from_le_bytes(payload[i * 4..i * 4 + 4].try_into().unwrap()) as usize;
        if page * page_size >= memory.len() {
            return Err(StasisSnapshotError::new("bad-page", format!("pagediff page index {page} out of range")));
        }
        let src = count * 4 + i * page_size;
        for w in 0..page_size {
            if page * page_size + w < memory.len() {
                memory[page * page_size + w] ^= payload[src + w];
            }
        }
    }
    let mut index = match base_index {
        Some(bi) if bi.len() == memory.len().div_ceil(page_size) => {
            let mut idx = bi.to_vec();
            for i in 0..count {
                let page = u32::from_le_bytes(payload[i * 4..i * 4 + 4].try_into().unwrap()) as usize;
                let start = page * page_size;
                let end = (start + page_size).min(memory.len());
                idx[page] = page_hash_index(&memory[start..end], page_size)[0];
            }
            idx
        }
        _ => page_hash_index(memory, page_size),
    };
    if let Some(expected) = &header.image_page_hash {
        if page_index_hash(&index) != *expected {
            return Err(StasisSnapshotError::new("checksum-mismatch", "pagediff result page-hash mismatch: diff does not reconstruct the frozen image, refused"));
        }
    }
    index.shrink_to_fit();
    Ok(index)
}

pub struct EncodeOptions<'a> {
    pub kind: &'a str,
    pub memory: &'a [u8],
    pub host_table_version: u32,
    pub host_table_hash: String,
    pub base_id: Option<String>,
    pub base_version: Option<u32>,
    pub chain_depth: u32,
    pub diff_image: Option<Vec<u8>>,
    pub page_size: Option<usize>,
    pub dirty_page_count: Option<usize>,
    pub image_page_hash: Option<String>,
    pub rebased_from: Option<String>,
}

pub fn encode_snapshot(opts: EncodeOptions) -> Vec<u8> {
    let image: &[u8] = match &opts.diff_image {
        Some(d) => d,
        None => opts.memory,
    };
    let payload = compress(image);
    let header = Header {
        format_version: FORMAT_VERSION,
        kind: opts.kind.to_string(),
        host_table_version: opts.host_table_version,
        host_table_hash: opts.host_table_hash,
        memory_size: opts.memory.len(),
        base_id: opts.base_id,
        base_version: opts.base_version,
        page_size: opts.page_size,
        dirty_page_count: opts.dirty_page_count,
        chain_depth: opts.chain_depth,
        rebased_from: opts.rebased_from,
        payload_sha256: sha256_hex(&payload),
        memory_sha256: if opts.kind == "pagediff" { None } else { Some(sha256_hex(image)) },
        image_page_hash: opts.image_page_hash,
        engine_abi: Some(ENGINE_ABI.to_string()),
        guest_image_sha256: Some(crate::engine::guest_image_fingerprint().to_string()),
        created_at: None,
    };
    let header_bytes = serde_json::to_vec(&header).expect("header json");
    let mut out = Vec::with_capacity(12 + header_bytes.len() + payload.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(header_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&header_bytes);
    out.extend_from_slice(&payload);
    out
}

pub fn decode_header(bytes: &[u8]) -> Result<Header> {
    if bytes.len() < 12 || &bytes[..8] != MAGIC {
        return Err(StasisSnapshotError::new("bad-magic", "not a Stasis snapshot: magic mismatch"));
    }
    let header_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if header_len > MAX_SNAPSHOT_HEADER_BYTES {
        return Err(StasisSnapshotError::new("bad-header", "snapshot header exceeds size limit"));
    }
    if 12 + header_len > bytes.len() {
        return Err(StasisSnapshotError::new("truncated", "snapshot header extends past end of input"));
    }
    serde_json::from_slice(&bytes[12..12 + header_len])
        .map_err(|_| StasisSnapshotError::new("bad-header", "snapshot header is not valid JSON"))
}

pub fn decode_snapshot(bytes: &[u8]) -> Result<(Header, Vec<u8>)> {
    let header = decode_header(bytes)?;
    let expected = expected_payload_size(&header)?;
    let header_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let payload = &bytes[12 + header_len..];
    if sha256_hex(payload) != header.payload_sha256 {
        return Err(StasisSnapshotError::new("checksum-mismatch", "snapshot payload checksum mismatch: corrupted or tampered snapshot refused"));
    }
    let image = decompress(payload, expected)?;
    if header.kind != "pagediff" {
        if image.len() != header.memory_size {
            return Err(StasisSnapshotError::new("size-mismatch", format!("snapshot image size {} does not match header memorySize {}", image.len(), header.memory_size)));
        }
        if header.memory_sha256.as_deref() != Some(sha256_hex(&image).as_str()) {
            return Err(StasisSnapshotError::new("checksum-mismatch", "snapshot image checksum mismatch: corrupted snapshot refused"));
        }
    }
    Ok((header, image))
}

/// Materialize a full/base snapshot or chain [base, pagediff, ...] into a
/// memory image plus final header. Verifies base linkage and chain depth.
pub fn materialize_snapshot(chain: &[&[u8]]) -> Result<(Header, Vec<u8>)> {
    if chain.is_empty() {
        return Err(StasisSnapshotError::new("empty-chain", "snapshot chain is empty"));
    }
    if chain.len() > MAX_CHAIN_ARTIFACTS {
        return Err(StasisSnapshotError::new("chain-too-deep", "snapshot chain contains too many artifacts"));
    }
    let mut memory: Option<Vec<u8>> = None;
    let mut last_header: Option<Header> = None;
    let mut last_id: Option<String> = None;
    for bytes in chain {
        let (header, image) = decode_snapshot(bytes)?;
        if header.chain_depth > MAX_CHAIN_DEPTH {
            return Err(StasisSnapshotError::new("chain-too-deep", format!("snapshot chain depth {} exceeds limit {MAX_CHAIN_DEPTH}: take a fresh full snapshot", header.chain_depth)));
        }
        match header.kind.as_str() {
            "full" | "base" => {
                if memory.is_some() {
                    return Err(StasisSnapshotError::new("bad-chain", "full snapshot inside a chain after the base"));
                }
                memory = Some(image);
            }
            "pagediff" => {
                let mem = memory.as_mut().ok_or_else(|| StasisSnapshotError::new("missing-base", "pagediff snapshot without its shared base image"))?;
                if header.base_id != last_id {
                    return Err(StasisSnapshotError::new("base-mismatch", "pagediff baseId does not match the supplied base artifact"));
                }
                if header.memory_size != mem.len() {
                    return Err(StasisSnapshotError::new("size-mismatch", "pagediff memory size does not match base memory size"));
                }
                apply_page_diff(mem, &image, &header, None)?;
            }
            "incremental" => {
                let mem = memory.as_mut().ok_or_else(|| StasisSnapshotError::new("missing-base", "incremental snapshot without its base full snapshot"))?;
                if image.len() != mem.len() {
                    return Err(StasisSnapshotError::new("size-mismatch", "incremental diff size does not match base memory size"));
                }
                if Some(sha256_hex(mem)) != header.base_id {
                    return Err(StasisSnapshotError::new("base-mismatch", "incremental snapshot baseId does not match the supplied base image"));
                }
                for i in 0..mem.len() {
                    mem[i] ^= image[i];
                }
            }
            other => return Err(StasisSnapshotError::new("bad-kind", format!("unknown snapshot kind {other}"))),
        }
        last_header = Some(header);
        last_id = Some(snapshot_id(bytes));
    }
    Ok((last_header.unwrap(), memory.unwrap()))
}
