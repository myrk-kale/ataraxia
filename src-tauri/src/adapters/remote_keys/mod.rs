//! Rust-owned key management and device registry for Remote mode.
//!
//! All long-term host secrets live exclusively in Rust and never cross into the webview:
//! - ECDSA P-256 private key (`ring`, PKCS#8)
//! - ML-DSA-65 32-byte seed (pure-Rust FIPS 204 in [`ml_dsa65`])
//! - 32-byte signaling room HMAC secret (`ring::hmac`)
//!
//! At rest they are kept in the OS credential store (macOS Keychain via `security-framework`,
//! Windows DPAPI via `CryptProtectData`, or a `0600` file in the app data directory on Linux /
//! headless fallback). The webview only receives public keys, domain-separated handshake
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

#[cfg(target_os = "macos")]
mod store_impl {
    use super::*;

    const SERVICE: &str = "app.ataraxia.desktop.remote";
    const ACCOUNT: &str = "host-keys-v1";

    pub fn load(data_dir: &Path) -> Result<Option<(Zeroizing<Vec<u8>>, KeyStorageKind)>> {
        if !cfg!(test) {
            match security_framework::passwords::get_generic_password(SERVICE, ACCOUNT) {
                Ok(bytes) => return Ok(Some((Zeroizing::new(bytes), KeyStorageKind::Keychain))),
                Err(err) => {
                    // errSecItemNotFound (-25300) is expected on first run; anything else falls through.
                    if err.code() != -25300 {
                        eprintln!(
                            "ataraxia: could not read remote keys from macOS Keychain: {err}"
                        );
                    }
                }
            }
        }
        let fallback = data_dir.join("remote-host-keys.bin");
        if fallback.exists() {
            let bytes = std::fs::read(&fallback).map_err(io_err)?;
            return Ok(Some((Zeroizing::new(bytes), KeyStorageKind::File)));
        }
        Ok(None)
    }

    pub fn save(data_dir: &Path, bundle: &[u8]) -> Result<KeyStorageKind> {
        if !cfg!(test) {
            match security_framework::passwords::set_generic_password(SERVICE, ACCOUNT, bundle) {
                Ok(()) => {
                    let fallback = data_dir.join("remote-host-keys.bin");
                    let _ = std::fs::remove_file(fallback);
                    return Ok(KeyStorageKind::Keychain);
                }
                Err(err) => {
                    eprintln!(
                        "ataraxia: could not save remote keys to macOS Keychain ({err}); falling back to 0600 file"
                    );
                }
            }
        }
        let fallback = data_dir.join("remote-host-keys.bin");
        write_secret_file(&fallback, bundle)?;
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
        let path = data_dir.join("remote-host-keys.bin");
        if !path.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(&path).map_err(io_err)?;
        Ok(Some((Zeroizing::new(bytes), KeyStorageKind::File)))
    }

    pub fn save(data_dir: &Path, bundle: &[u8]) -> Result<KeyStorageKind> {
        let path = data_dir.join("remote-host-keys.bin");
        write_secret_file(&path, bundle)?;
        Ok(KeyStorageKind::File)
    }
}

// -- RemoteKeyVault implementation -----------------------------------------------------------

impl RemoteKeyVault {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            keys: Mutex::new(None),
            registry_lock: Mutex::new(()),
        }
    }

    fn ensure_loaded<'a>(&self, guard: &'a mut Option<LoadedKeys>) -> Result<&'a LoadedKeys> {
        if guard.is_none() {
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
            *guard = Some(loaded);
        }
        Ok(guard.as_ref().expect("keys loaded"))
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
        write_secret_file(&self.registry_path(), &json)
    }
}
