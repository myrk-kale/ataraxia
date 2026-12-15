//! Rust-owned key management and device registry for Remote mode.
//!
//! All long-term host secrets live exclusively in Rust and never cross into the webview:
//! - ECDSA P-256 private key (`ring`, PKCS#8)
//! - ML-DSA-65 32-byte seed (pure-Rust FIPS 204 in [`ml_dsa65`])
//! - 32-byte signaling room HMAC secret (`ring::hmac`)
//!
//! At rest they are kept in a `0600` file in a private (`0700`) folder of the app data directory,
//! out of Time Machine, on macOS and Linux, and under Windows DPAPI (`CryptProtectData`) on Windows.
//! macOS used the Keychain until the item turned out to name each build of the app (it is not
//! signed with a Developer ID), which asked for the login password after every update; keys found
//! there are moved to the file once. The webview only receives public keys, domain-separated handshake
//! signatures over a 32-byte transcript hash, and per-room HMAC tokens.

pub mod ml_dsa65;

use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use parking_lot::Mutex;
use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::domain::{Error, ErrorCode, Result};

const MAGIC: &[u8; 5] = b"ATRK\x01";
const HOST_SIG_TAG: &[u8] = b"ataraxia/host-sig/v3";
const HOST_PQ_CONTEXT: &[u8] = b"ataraxia/remote/host/v1";
const MAX_DEVICES: usize = 32;
const MAX_REVOKED: usize = 8;
/// After keys fail to load, the next try waits this long.
const LOAD_RETRY_AFTER: std::time::Duration = std::time::Duration::from_secs(120);
const REVOKED_KEEP_MS: u64 = 30 * 24 * 3600 * 1000;

/// DER SubjectPublicKeyInfo prefix for an uncompressed NIST P-256 public key (65 bytes).
const P256_SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyStorageKind {
    Keychain,
    Dpapi,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPublicKeys {
    /// ECDSA P-256 SPKI (91 bytes), base64url.
    pub ec: String,
    /// ML-DSA-65 public key (1952 bytes), base64url.
    pub pq: String,
    /// Where the host's private keys are stored at rest.
    pub storage: KeyStorageKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandshakeSignatures {
    /// ECDSA P-256 SHA-256 raw `r || s` (64 bytes), base64url.
    pub se: String,
    /// ML-DSA-65 signature (3309 bytes), base64url.
    pub sp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDevice {
    pub id: String,
    pub name: String,
    /// WebAuthn credential SPKI public key (ES256), base64url.
    pub es: String,
    /// WebAuthn credential id, base64url.
    pub cid: String,
    /// Phone's ML-DSA-65 public key (1952 bytes), base64url.
    pub pq: String,
    pub hardware_vault: bool,
    pub synced_passkey: bool,
    pub room: String,
    pub paired_at: u64,
    pub last_seen_at: Option<u64>,
    pub max_level: u8,
    #[serde(default)]
    pub desktop: bool,
    /// Last seen WebAuthn authenticator signCount (for clone/rollback detection).
    #[serde(default)]
    pub sign_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevokedEntry {
    pub room: String,
    pub device_id: String,
    pub at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRegistry {
    #[serde(default)]
    pub devices: Vec<StoredDevice>,
    #[serde(default)]
    pub revoked: Vec<RevokedEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPushSubscription {
    pub device_id: String,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PushStore {
    #[serde(default)]
    subscriptions: Vec<StoredPushSubscription>,
}

struct LoadedVapid {
    key: EcdsaKeyPair,
    public_b64u: String,
}

struct LoadedKeys {
    ec: EcdsaKeyPair,
    ec_spki: [u8; 91],
    pq_pk: [u8; ml_dsa65::PK_LEN],
    pq_sk: Zeroizing<[u8; ml_dsa65::SK_LEN]>,
    room_secret: Zeroizing<[u8; 32]>,
    storage: KeyStorageKind,
}

/// Manages the desktop's remote-mode identity keys and paired-device registry.
pub struct RemoteKeyVault {
    data_dir: PathBuf,
    keys: Mutex<Option<LoadedKeys>>,
    /// When the keys last failed to load, and why: a refused keychain prompt is not raised again
    /// at once by every call that needs the keys.
    load_failure: Mutex<Option<(std::time::Instant, Error)>>,
    vapid: Mutex<Option<LoadedVapid>>,
    registry_lock: Mutex<()>,
}

fn io_err(msg: impl ToString) -> Error {
    Error::new(ErrorCode::Io, msg.to_string())
}

fn invalid(msg: impl ToString) -> Error {
    Error::new(ErrorCode::Invalid, msg.to_string())
}

fn encode_bundle(
    ec_pkcs8: &[u8],
    pq_seed: &[u8; 32],
    room_secret: &[u8; 32],
) -> Result<Zeroizing<Vec<u8>>> {
    let len: u16 = ec_pkcs8
        .len()
        .try_into()
        .map_err(|_| io_err("ECDSA key encoding too large"))?;
    let mut out = Zeroizing::new(Vec::with_capacity(MAGIC.len() + 2 + ec_pkcs8.len() + 64));
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(ec_pkcs8);
    out.extend_from_slice(pq_seed);
    out.extend_from_slice(room_secret);
    Ok(out)
}

fn decode_bundle(
    blob: &[u8],
) -> Result<(Zeroizing<Vec<u8>>, Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>)> {
    if blob.len() < MAGIC.len() + 2 + 64 || &blob[..MAGIC.len()] != MAGIC {
        return Err(invalid("remote host key bundle is malformed"));
    }
    let pkcs8_len = u16::from_be_bytes([blob[MAGIC.len()], blob[MAGIC.len() + 1]]) as usize;
    let expected = MAGIC.len() + 2 + pkcs8_len + 64;
    if blob.len() != expected || pkcs8_len < 32 {
        return Err(invalid("remote host key bundle has an unexpected length"));
    }
    let start = MAGIC.len() + 2;
    let ec_pkcs8 = Zeroizing::new(blob[start..start + pkcs8_len].to_vec());
    let mut pq_seed = Zeroizing::new([0u8; 32]);
    pq_seed.copy_from_slice(&blob[start + pkcs8_len..start + pkcs8_len + 32]);
    let mut room_secret = Zeroizing::new([0u8; 32]);
    room_secret.copy_from_slice(&blob[start + pkcs8_len + 32..]);
    Ok((ec_pkcs8, pq_seed, room_secret))
}

fn build_loaded_keys(
    ec_pkcs8: &[u8],
    pq_seed: &[u8; 32],
    room_secret: Zeroizing<[u8; 32]>,
    storage: KeyStorageKind,
) -> Result<LoadedKeys> {
    let rng = SystemRandom::new();
    let ec = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, ec_pkcs8, &rng)
        .map_err(|_| invalid("stored ECDSA host key could not be loaded"))?;
    let pub_bytes = ec.public_key().as_ref();
    if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
        return Err(invalid("unexpected ECDSA P-256 public key format"));
    }
    let mut ec_spki = [0u8; 91];
    ec_spki[..26].copy_from_slice(&P256_SPKI_PREFIX);
    ec_spki[26..].copy_from_slice(pub_bytes);

    let (pq_pk, pq_sk) = ml_dsa65::keygen_from_seed(pq_seed);
    Ok(LoadedKeys {
        ec,
        ec_spki,
        pq_pk,
        pq_sk,
        room_secret,
        storage,
    })
}

/// Length-prefixed framing identical to `packages/remote-core/src/bytes.ts:frame()`.
fn frame_fields(fields: &[&[u8]]) -> Vec<u8> {
    let total: usize = fields.iter().map(|f| 4 + f.len()).sum();
    let mut out = Vec::with_capacity(total);
    for field in fields {
        out.extend_from_slice(&(field.len() as u32).to_be_bytes());
        out.extend_from_slice(field);
    }
    out
}

fn valid_room_name(room: &str) -> bool {
    let Some(rest) = room.strip_prefix("d-") else {
        return false;
    };
    (8..=64).contains(&rest.len())
        && rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

// -- Platform secret storage -----------------------------------------------------------------

fn write_secret_file(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(io_err)?;
    }
    let tmp = path.with_extension("tmp");
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(io_err)?;
        file.write_all(bytes).map_err(io_err)?;
        file.sync_all().map_err(io_err)?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&tmp, bytes).map_err(io_err)?;
    }
    std::fs::rename(&tmp, path).map_err(io_err)?;
    Ok(())
}

/// Name of the file that holds the host keys where the OS has no credential store for them.
#[cfg(unix)]
const KEY_FILE: &str = "remote-host-keys.bin";

/// Makes `dir` readable by this user alone (the keys' folder is created or tightened).
#[cfg(unix)]
fn private_dir(dir: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(dir).map_err(io_err)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(io_err)
}

/// Reads a secret file, or `None` when it is not there. It must be a regular file (never a link
/// that sends the read somewhere else), and one that others can read is closed to them first.
#[cfg(unix)]
fn read_secret_file(path: &Path) -> Result<Option<Zeroizing<Vec<u8>>>> {
    use std::os::unix::fs::PermissionsExt;
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(io_err(err)),
    };
    if !meta.file_type().is_file() {
        return Err(invalid(
            "Remote's key file is not a regular file; remove it and pair again",
        ));
    }
    if meta.permissions().mode() & 0o077 != 0 {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(io_err)?;
        eprintln!("ataraxia: closed Remote's key file to other users (it was readable by them)");
    }
    Ok(Some(Zeroizing::new(std::fs::read(path).map_err(io_err)?)))
}

/// Keeps a file out of Time Machine, so a secret is not copied to a backup disk. Best effort.
fn exclude_from_backup(path: &Path) {
    #[cfg(target_os = "macos")]
    if !cfg!(test) {
        let _ = std::process::Command::new("/usr/bin/tmutil")
            .arg("addexclusion")
            .arg(path)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = path;
}

/// Writes the host keys where only this user can read them: a private folder, a `0600` file made
/// whole and renamed into place, and out of the backups.
#[cfg(unix)]
fn write_key_file(data_dir: &Path, bundle: &[u8]) -> Result<()> {
    private_dir(data_dir)?;
    let path = data_dir.join(KEY_FILE);
    write_secret_file(&path, bundle)?;
    exclude_from_backup(&path);
    Ok(())
}

#[cfg(target_os = "macos")]
mod store_impl {
    use super::*;

    /// Where the keys were kept until the Keychain item turned out to name each build of the app:
    /// Ataraxia has no Developer ID, so every update asked for the login password again.
    const SERVICE: &str = "app.ataraxia.desktop.remote";
    const ACCOUNT: &str = "host-keys-v1";
    /// errSecItemNotFound.
    const NOT_FOUND: i32 = -25300;

    pub fn load(data_dir: &Path) -> Result<Option<(Zeroizing<Vec<u8>>, KeyStorageKind)>> {
        if let Some(bytes) = read_secret_file(&data_dir.join(KEY_FILE))? {
            return Ok(Some((bytes, KeyStorageKind::File)));
        }
        if cfg!(test) {
            return Ok(None);
        }
        // Keys from an earlier version are in the Keychain: read them once (the last prompt there
        // will be), keep them in the file and let the Keychain copy go.
        match security_framework::passwords::get_generic_password(SERVICE, ACCOUNT) {
            Ok(bytes) => {
                let bytes = Zeroizing::new(bytes);
                match write_key_file(data_dir, &bytes) {
                    Ok(()) => {
                        let _ = security_framework::passwords::delete_generic_password(
                            SERVICE, ACCOUNT,
                        );
                        Ok(Some((bytes, KeyStorageKind::File)))
                    }
                    Err(err) => {
                        // The keys are in hand but not safe in a file: use them, and try again at
                        // the next start (the Keychain copy is still there).
                        eprintln!("ataraxia: could not move Remote's keys to a file: {err}");
                        Ok(Some((bytes, KeyStorageKind::Keychain)))
                    }
                }
            }
            Err(err) if err.code() == NOT_FOUND => Ok(None),
            // Denied, cancelled or locked. Carrying on would end in brand-new keys, which silently
            // unpairs every phone.
            Err(err) => Err(io_err(format!(
                "could not read Remote's keys from the macOS Keychain ({err}); \
                 allow Ataraxia to use them and try again"
            ))),
        }
    }

    pub fn save(data_dir: &Path, bundle: &[u8]) -> Result<KeyStorageKind> {
        write_key_file(data_dir, bundle)?;
        Ok(KeyStorageKind::File)
    }
}

#[cfg(windows)]
mod store_impl {
    use super::*;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };

    fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: plain
                .len()
                .try_into()
                .map_err(|_| io_err("blob too large"))?,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pbData.is_null() {
            return Err(io_err("CryptProtectData failed"));
        }
        let result =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
        unsafe { LocalFree(output.pbData as *mut core::ffi::c_void) };
        Ok(result)
    }

    fn dpapi_unprotect(protected: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: protected
                .len()
                .try_into()
                .map_err(|_| io_err("blob too large"))?,
            pbData: protected.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pbData.is_null() {
            return Err(io_err("CryptUnprotectData failed"));
        }
        let slice =
            unsafe { std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize) };
        let plain = Zeroizing::new(slice.to_vec());
        slice.fill(0);
        unsafe { LocalFree(output.pbData as *mut core::ffi::c_void) };
        Ok(plain)
    }

    pub fn load(data_dir: &Path) -> Result<Option<(Zeroizing<Vec<u8>>, KeyStorageKind)>> {
        let path = data_dir.join("remote-host-keys.dpapi");
        if !path.exists() {
            return Ok(None);
        }
        let protected = std::fs::read(&path).map_err(io_err)?;
        let plain = dpapi_unprotect(&protected)?;
        Ok(Some((plain, KeyStorageKind::Dpapi)))
    }

    pub fn save(data_dir: &Path, bundle: &[u8]) -> Result<KeyStorageKind> {
        let protected = dpapi_protect(bundle)?;
        let path = data_dir.join("remote-host-keys.dpapi");
        write_secret_file(&path, &protected)?;
        Ok(KeyStorageKind::Dpapi)
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod store_impl {
    use super::*;

    pub fn load(data_dir: &Path) -> Result<Option<(Zeroizing<Vec<u8>>, KeyStorageKind)>> {
        Ok(read_secret_file(&data_dir.join(KEY_FILE))?.map(|bytes| (bytes, KeyStorageKind::File)))
    }

    pub fn save(data_dir: &Path, bundle: &[u8]) -> Result<KeyStorageKind> {
        write_key_file(data_dir, bundle)?;
        Ok(KeyStorageKind::File)
    }
}

// -- RemoteKeyVault implementation -----------------------------------------------------------

impl RemoteKeyVault {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            keys: Mutex::new(None),
            load_failure: Mutex::new(None),
            vapid: Mutex::new(None),
            registry_lock: Mutex::new(()),
        }
    }

    fn ensure_loaded<'a>(&self, guard: &'a mut Option<LoadedKeys>) -> Result<&'a LoadedKeys> {
        if guard.is_none() {
            if let Some((at, err)) = &*self.load_failure.lock()
                && at.elapsed() < LOAD_RETRY_AFTER
            {
                return Err(err.clone());
            }
            let loaded = self.load_or_create().inspect_err(|err| {
                *self.load_failure.lock() = Some((std::time::Instant::now(), err.clone()));
            })?;
            *guard = Some(loaded);
        }
        Ok(guard.as_ref().expect("keys loaded"))
    }

    fn load_or_create(&self) -> Result<LoadedKeys> {
        {
            let loaded = match store_impl::load(&self.data_dir)? {
                Some((blob, storage)) => {
                    let (ec_pkcs8, pq_seed, room_secret) = decode_bundle(&blob)?;
                    build_loaded_keys(&ec_pkcs8, &pq_seed, room_secret, storage)?
                }
                None => {
                    let rng = SystemRandom::new();
                    let pkcs8 =
                        EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
                            .map_err(|_| io_err("could not generate ECDSA P-256 host key"))?;
                    let mut pq_seed = Zeroizing::new([0u8; 32]);
                    rng.fill(&mut *pq_seed)
                        .map_err(|_| io_err("could not generate ML-DSA-65 seed"))?;
                    let mut room_secret = Zeroizing::new([0u8; 32]);
                    rng.fill(&mut *room_secret)
                        .map_err(|_| io_err("could not generate signaling room secret"))?;
                    let bundle = encode_bundle(pkcs8.as_ref(), &pq_seed, &room_secret)?;
                    let storage = store_impl::save(&self.data_dir, &bundle)?;
                    build_loaded_keys(pkcs8.as_ref(), &pq_seed, room_secret, storage)?
                }
            };
            Ok(loaded)
        }
    }

    /// Returns the computer's public keys and where the private keys live.
    pub fn public_keys(&self) -> Result<HostPublicKeys> {
        let mut guard = self.keys.lock();
        let keys = self.ensure_loaded(&mut guard)?;
        Ok(HostPublicKeys {
            ec: URL_SAFE_NO_PAD.encode(keys.ec_spki),
            pq: URL_SAFE_NO_PAD.encode(keys.pq_pk),
            storage: keys.storage,
        })
    }

    /// Signs a session handshake transcript hash `t1` (must be exactly 32 bytes) with both
    /// ECDSA P-256 and ML-DSA-65. Enforces the `ataraxia/host-sig/v3` framing inside Rust.
    pub fn sign_handshake(&self, transcript_hash_b64: &str) -> Result<HandshakeSignatures> {
        let t1 = URL_SAFE_NO_PAD
            .decode(transcript_hash_b64)
            .map_err(|_| invalid("transcript hash is not valid base64url"))?;
        if t1.len() != 32 {
            return Err(invalid("transcript hash must be 32 bytes"));
        }
        let message = frame_fields(&[HOST_SIG_TAG, &t1]);

        let mut guard = self.keys.lock();
        let keys = self.ensure_loaded(&mut guard)?;
        let rng = SystemRandom::new();

        let ec_sig = keys
            .ec
            .sign(&rng, &message)
            .map_err(|_| io_err("ECDSA host signing failed"))?;

        let mut rnd = Zeroizing::new([0u8; 32]);
        rng.fill(&mut *rnd)
            .map_err(|_| io_err("randomness for ML-DSA signing failed"))?;
        let pq_sig =
            ml_dsa65::sign_hedged(&keys.pq_sk, &message, HOST_PQ_CONTEXT, &rnd).map_err(io_err)?;

        Ok(HandshakeSignatures {
            se: URL_SAFE_NO_PAD.encode(ec_sig.as_ref()),
            sp: URL_SAFE_NO_PAD.encode(pq_sig),
        })
    }

    /// Derives the host's signaling ownership token for a paired device room (`d-...`).
    pub fn room_token(&self, room: &str) -> Result<String> {
        if !valid_room_name(room) {
            return Err(invalid("invalid device room name"));
        }
        let mut guard = self.keys.lock();
        let keys = self.ensure_loaded(&mut guard)?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, &*keys.room_secret);
        let input = format!("ataraxia/remote/room/{room}");
        let tag = hmac::sign(&key, input.as_bytes());
        Ok(URL_SAFE_NO_PAD.encode(tag.as_ref()))
    }

    fn registry_path(&self) -> PathBuf {
        self.data_dir.join("remote-devices.json")
    }

    pub fn load_registry(&self) -> Result<DeviceRegistry> {
        let _lock = self.registry_lock.lock();
        let path = self.registry_path();
        if !path.exists() {
            return Ok(DeviceRegistry::default());
        }
        let raw = std::fs::read_to_string(&path).map_err(io_err)?;
        let mut reg: DeviceRegistry = serde_json::from_str(&raw).map_err(invalid)?;
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        reg.revoked
            .retain(|entry| now_ms.saturating_sub(entry.at) < REVOKED_KEEP_MS);
        reg.devices.truncate(MAX_DEVICES);
        if reg.revoked.len() > MAX_REVOKED {
            let start = reg.revoked.len() - MAX_REVOKED;
            reg.revoked = reg.revoked.split_off(start);
        }
        Ok(reg)
    }

    pub fn save_registry(&self, mut registry: DeviceRegistry) -> Result<()> {
        let _lock = self.registry_lock.lock();
        if registry.devices.len() > MAX_DEVICES {
            return Err(invalid("too many paired devices"));
        }
        for device in &mut registry.devices {
            if !valid_room_name(&device.room) {
                return Err(invalid("device room name is not valid"));
            }
            if device.max_level > 2 {
                return Err(invalid("device permission level is not valid"));
            }
            if device.id.is_empty() || device.id.len() > 64 {
                return Err(invalid("device id is not valid"));
            }
            device.name = device.name.trim().chars().take(64).collect();
            if device.name.is_empty() {
                device.name = "Phone".to_string();
            }
        }
        if registry.revoked.len() > MAX_REVOKED {
            let start = registry.revoked.len() - MAX_REVOKED;
            registry.revoked = registry.revoked.split_off(start);
        }
        let json = serde_json::to_vec_pretty(&registry).map_err(io_err)?;
        write_secret_file(&self.registry_path(), &json)?;
        let active: std::collections::HashSet<&str> =
            registry.devices.iter().map(|d| d.id.as_str()).collect();
        let _ = self.prune_pushes_locked(&active);
        Ok(())
    }

    fn vapid_path(&self) -> PathBuf {
        self.data_dir.join("remote-vapid.pkcs8")
    }

    fn push_path(&self) -> PathBuf {
        self.data_dir.join("remote-push.json")
    }

    fn ensure_vapid<'a>(&self, guard: &'a mut Option<LoadedVapid>) -> Result<&'a LoadedVapid> {
        if guard.is_none() {
            let rng = SystemRandom::new();
            let path = self.vapid_path();
            let pkcs8 = if path.exists() {
                Zeroizing::new(std::fs::read(&path).map_err(io_err)?)
            } else {
                let generated =
                    EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
                        .map_err(|_| io_err("could not generate VAPID key"))?;
                write_secret_file(&path, generated.as_ref())?;
                exclude_from_backup(&path);
                Zeroizing::new(generated.as_ref().to_vec())
            };
            let key = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &pkcs8, &rng)
                .map_err(|_| invalid("stored VAPID key could not be loaded"))?;
            let pub_bytes = key.public_key().as_ref();
            if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
                return Err(invalid("unexpected VAPID P-256 public key format"));
            }
            *guard = Some(LoadedVapid {
                public_b64u: URL_SAFE_NO_PAD.encode(pub_bytes),
                key,
            });
        }
        Ok(guard.as_ref().expect("vapid loaded"))
    }

    /// Returns this host's VAPID P-256 uncompressed public key (base64url) for `PushManager.subscribe`.
    pub fn vapid_public_key(&self) -> Result<String> {
        let mut guard = self.vapid.lock();
        Ok(self.ensure_vapid(&mut guard)?.public_b64u.clone())
    }

    /// Builds an RFC 8292 `Authorization: vapid t=..., k=...` header for `audience` (endpoint origin).
    pub fn vapid_authorization(&self, audience: &str) -> Result<String> {
        let mut guard = self.vapid.lock();
        let vapid = self.ensure_vapid(&mut guard)?;
        let header = URL_SAFE_NO_PAD.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let exp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
            .saturating_add(12 * 3600);
        let payload_json = serde_json::json!({
            "aud": audience,
            "exp": exp,
            "sub": "https://remote.useataraxia.com",
        })
        .to_string();
        let payload = URL_SAFE_NO_PAD.encode(payload_json.as_bytes());
        let signing_input = format!("{header}.{payload}");
        let rng = SystemRandom::new();
        let sig = vapid
            .key
            .sign(&rng, signing_input.as_bytes())
            .map_err(|_| io_err("VAPID signing failed"))?;
        let sig_b64 = URL_SAFE_NO_PAD.encode(sig.as_ref());
        Ok(format!(
            "vapid t={signing_input}.{sig_b64}, k={}",
            vapid.public_b64u
        ))
    }

    fn load_push_store_locked(&self) -> Result<PushStore> {
        let path = self.push_path();
        if !path.exists() {
            return Ok(PushStore::default());
        }
        let raw = std::fs::read_to_string(&path).map_err(io_err)?;
        serde_json::from_str(&raw).map_err(invalid)
    }

    fn save_push_store_locked(&self, store: &PushStore) -> Result<()> {
        let json = serde_json::to_vec_pretty(store).map_err(io_err)?;
        write_secret_file(&self.push_path(), &json)
    }

    fn prune_pushes_locked(&self, active_ids: &std::collections::HashSet<&str>) -> Result<()> {
        let mut store = self.load_push_store_locked()?;
        let before = store.subscriptions.len();
        store
            .subscriptions
            .retain(|entry| active_ids.contains(entry.device_id.as_str()));
        if store.subscriptions.len() != before {
            self.save_push_store_locked(&store)?;
        }
        Ok(())
    }

    pub fn save_push(
        &self,
        device_id: &str,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
    ) -> Result<()> {
        if device_id.is_empty() || device_id.len() > 64 {
            return Err(invalid("device id is not valid"));
        }
        validate_push_endpoint(endpoint)?;
        let pub_bytes = URL_SAFE_NO_PAD
            .decode(p256dh)
            .map_err(|_| invalid("push p256dh key is not valid base64url"))?;
        if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
            return Err(invalid(
                "push p256dh key must be a 65-byte uncompressed P-256 point",
            ));
        }
        let auth_bytes = URL_SAFE_NO_PAD
            .decode(auth)
            .map_err(|_| invalid("push auth secret is not valid base64url"))?;
        if auth_bytes.len() != 16 {
            return Err(invalid("push auth secret must be 16 bytes"));
        }
        let _lock = self.registry_lock.lock();
        let mut store = self.load_push_store_locked()?;
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        store
            .subscriptions
            .retain(|entry| entry.device_id != device_id);
        store.subscriptions.push(StoredPushSubscription {
            device_id: device_id.to_string(),
            endpoint: endpoint.to_string(),
            p256dh: p256dh.to_string(),
            auth: auth.to_string(),
            updated_at: now_ms,
        });
        if store.subscriptions.len() > MAX_DEVICES {
            let start = store.subscriptions.len() - MAX_DEVICES;
            store.subscriptions = store.subscriptions.split_off(start);
        }
        self.save_push_store_locked(&store)
    }

    pub fn remove_push(&self, device_id: &str) -> Result<()> {
        let _lock = self.registry_lock.lock();
        let mut store = self.load_push_store_locked()?;
        let before = store.subscriptions.len();
        store
            .subscriptions
            .retain(|entry| entry.device_id != device_id);
        if store.subscriptions.len() != before {
            self.save_push_store_locked(&store)?;
        }
        Ok(())
    }

    pub fn has_push(&self, device_id: &str) -> Result<bool> {
        let _lock = self.registry_lock.lock();
        let store = self.load_push_store_locked()?;
        Ok(store
            .subscriptions
            .iter()
            .any(|entry| entry.device_id == device_id))
    }

    pub fn list_pushes(&self) -> Result<Vec<StoredPushSubscription>> {
        let _lock = self.registry_lock.lock();
        Ok(self.load_push_store_locked()?.subscriptions)
    }
}

/// Validates a Web Push endpoint URL (`https://`, public host, no loopback/private IPs) and
/// returns its origin (`https://host[:port]`) for the VAPID `aud` claim.
pub fn validate_push_endpoint(raw: &str) -> Result<String> {
    if raw.len() > 2048 {
        return Err(invalid("push endpoint is too long"));
    }
    let url = url::Url::parse(raw).map_err(|_| invalid("push endpoint is not a valid URL"))?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("push endpoint must be a plain https URL"));
    }
    let host = url
        .host()
        .ok_or_else(|| invalid("push endpoint is missing a host"))?;
    match host {
        url::Host::Domain(domain) => {
            let lower = domain.to_ascii_lowercase();
            if lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local") {
                return Err(invalid("push endpoint cannot target a local address"));
            }
        }
        url::Host::Ipv4(ip) => {
            if ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified() {
                return Err(invalid("push endpoint cannot target a private IP"));
            }
        }
        url::Host::Ipv6(ip) => {
            if ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
            {
                return Err(invalid("push endpoint cannot target a private IP"));
            }
        }
    }
    Ok(url.origin().ascii_serialization())
}

#[cfg(test)]
mod push_tests {
    use super::*;

    #[test]
    fn vapid_key_persists_and_signs_es256_jwt() {
        let dir = tempfile::tempdir().unwrap();
        let vault = RemoteKeyVault::new(dir.path().to_path_buf());
        let pub1 = vault.vapid_public_key().unwrap();
        assert_eq!(URL_SAFE_NO_PAD.decode(&pub1).unwrap().len(), 65);
        let auth = vault
            .vapid_authorization("https://fcm.googleapis.com")
            .unwrap();
        assert!(auth.starts_with("vapid t="));
        assert!(auth.ends_with(&format!(", k={pub1}")));
        let token = auth
            .strip_prefix("vapid t=")
            .unwrap()
            .split(", k=")
            .next()
            .unwrap();
        assert_eq!(token.split('.').count(), 3);

        // Reloading from disk keeps the exact same VAPID public key.
        let vault2 = RemoteKeyVault::new(dir.path().to_path_buf());
        assert_eq!(vault2.vapid_public_key().unwrap(), pub1);
    }

    #[test]
    fn push_endpoint_validation_blocks_ssrf() {
        assert_eq!(
            validate_push_endpoint("https://fcm.googleapis.com/fcm/send/abc").unwrap(),
            "https://fcm.googleapis.com"
        );
        assert!(validate_push_endpoint("http://fcm.googleapis.com/fcm/send/abc").is_err());
        assert!(validate_push_endpoint("https://localhost/push").is_err());
        assert!(validate_push_endpoint("https://127.0.0.1/push").is_err());
        assert!(validate_push_endpoint("https://192.168.1.5/push").is_err());
        assert!(validate_push_endpoint("https://169.254.169.254/latest/meta-data").is_err());
    }

    #[test]
    fn push_subscriptions_save_remove_and_prune() {
        let dir = tempfile::tempdir().unwrap();
        let vault = RemoteKeyVault::new(dir.path().to_path_buf());
        let mut p256dh = [0u8; 65];
        p256dh[0] = 0x04;
        let p256dh_b64 = URL_SAFE_NO_PAD.encode(p256dh);
        let auth_b64 = URL_SAFE_NO_PAD.encode([7u8; 16]);

        vault
            .save_push(
                "dev-1",
                "https://fcm.googleapis.com/fcm/send/xyz",
                &p256dh_b64,
                &auth_b64,
            )
            .unwrap();
        assert!(vault.has_push("dev-1").unwrap());
        assert_eq!(vault.list_pushes().unwrap().len(), 1);

        // Saving an empty device registry prunes subscriptions for revoked devices.
        vault.save_registry(DeviceRegistry::default()).unwrap();
        assert!(!vault.has_push("dev-1").unwrap());
    }
}

#[cfg(test)]
mod load_failure_tests {
    use super::*;

    #[test]
    fn keys_that_fail_to_load_are_not_replaced_or_retried_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("remote-host-keys.bin");
        std::fs::write(&file, b"not a key bundle").unwrap();
        let vault = RemoteKeyVault::new(dir.path().to_path_buf());
        let first = vault.public_keys().unwrap_err();

        // Even with the file gone (which would make new keys), the failure stands for a while.
        std::fs::remove_file(&file).unwrap();
        let second = vault.public_keys().unwrap_err();
        assert_eq!(first, second);
        assert!(!file.exists(), "no new keys were made over the failure");
    }
}

#[cfg(all(test, unix))]
mod key_file_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn the_keys_are_kept_in_a_private_file_and_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let vault = RemoteKeyVault::new(data.clone());
        let keys = vault.public_keys().unwrap();
        assert_eq!(keys.storage, KeyStorageKind::File);
        assert_eq!(mode(&data), 0o700, "the folder is closed to other users");
        assert_eq!(mode(&data.join(KEY_FILE)), 0o600);

        let again = RemoteKeyVault::new(data).public_keys().unwrap();
        assert_eq!((keys.ec, keys.pq), (again.ec, again.pq));
    }

    #[test]
    fn a_key_file_others_can_read_is_closed_to_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(KEY_FILE);
        std::fs::write(&path, b"secret").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();

        let read = read_secret_file(&path).unwrap().unwrap();
        assert_eq!(&read[..], b"secret");
        assert_eq!(mode(&path), 0o600);
        assert!(
            read_secret_file(&dir.path().join("missing"))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn a_key_file_that_is_a_link_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("elsewhere");
        std::fs::write(&target, b"not the keys").unwrap();
        let link = dir.path().join(KEY_FILE);
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(read_secret_file(&link).is_err());
    }
}
