//! Pure-Rust NIST FIPS 204 ML-DSA-65 (signing and verification).
//!
//! Used by the desktop host so the post-quantum identity seed never leaves Rust or enters
//! the webview. Interoperates byte-for-byte with `@noble/post-quantum`'s `ml_dsa65` on the phone.

use zeroize::Zeroizing;

pub const SEED_LEN: usize = 32;
pub const PK_LEN: usize = 1952;
pub const SK_LEN: usize = 4032;
pub const SIG_LEN: usize = 3309;

const Q: i32 = 8_380_417;
const D: u32 = 13;
const K: usize = 6;
const L: usize = 5;
const ETA: i32 = 4;
const TAU: usize = 49;
const BETA: i32 = (TAU as i32) * ETA; // 196
const GAMMA1: i32 = 1 << 19; // 524_288
const GAMMA2: i32 = (Q - 1) / 32; // 261_888
const OMEGA: usize = 55;
const C_TILDE_LEN: usize = 48; // lambda / 4 = 192 / 4

/// Q^{-1} mod 2^32 (for Montgomery reduction: Q * QINV ≡ 1 (mod 2^32)).
const QINV: i32 = 58_728_449;
/// 2^32 * 256^{-1} mod Q = 41_978 (so montgomery_reduce(a * F) multiplies by 256^{-1} * R^{-1}).
/// More precisely: `inv_ntt` needs multiplication by R^2 * 256^{-1} mod Q = 41_978 when input is
/// in standard domain and output should be in Montgomery domain, OR F = 41_978 converts Montgomery
/// NTT output back to standard domain! Wait: check carefully:
/// After `inv_ntt` butterfly with Montgomery zetas (zeta_k * 2^32 mod Q), each element is
/// `256 * x_i` in standard domain if we started from standard domain? Let's derive precisely:
/// - `montgomery_reduce(a)` computes `a * R^{-1} mod Q` where `R = 2^32`.
/// - `ZETAS[k]` stores `zeta^{brv(k)} * R mod Q` (centered in `(-Q/2, Q/2)`).
/// - So in `ntt`: `t = montgomery_reduce(zeta * R * a) = zeta * a mod Q` (NO extra R factor!).
/// - In `inv_ntt`: `a = montgomery_reduce(-zeta * R * diff) = -zeta * diff mod Q` (NO extra R factor!).
///   At the end of `inv_ntt`, every coefficient is `256 * x_i mod Q`.
///   To divide by 256 and ALSO multiply by R (or stay in standard domain):
///   `F_STD = 256^{-1} * R mod Q = 8_347_681 * 2^32 mod Q = 41_978`!
///   Wait: `montgomery_reduce(F_STD * (256 * x_i)) = (256^{-1} * R) * (256 * x_i) * R^{-1} = x_i mod Q`!
///   Let's verify: `256 * 8_347_681 = 2_137_006_336 = 255 * 8_380_417 + 1` -> `256^{-1} ≡ 8_347_681 (mod Q)`.
///   `R = 2^32 mod Q = 4_294_967_296 mod 8_380_417 = 4_193_792`.
///   `(8_347_681 * 4_193_792) mod 8_380_417 = 16_382`!
///   AND `R^2 mod Q = 2_365_951`, `(8_347_681 * 2_365_951) mod 8_380_417 = 41_978`!
///   So:
///   - `F_STD = 16_382`: `montgomery_reduce(F_STD * 256 * x) = x (mod Q)` (standard domain!).
///   - `F_MONT = 41_978`: `montgomery_reduce(F_MONT * 256 * x) = x * R (mod Q)` (Montgomery domain!).
///   In `pointwise_mul(a, b)`: `montgomery_reduce(a * b)` computes `a * b * R^{-1}`.
///   So if `a` and `b` are in standard domain, `pointwise_mul` gives `a * b * R^{-1}`, and then
///   `inv_ntt_tomont` multiplying by `F_MONT = 41_978` multiplies by `256^{-1} * R`, cancelling
///   `R^{-1}` and giving EXACTLY `a * b` in standard domain!!
const F_MONT: i64 = 41_978;

// -- Keccak-f[1600] & SHAKE128 / SHAKE256 ----------------------------------------------------

const KECCAK_RC: [u64; 24] = [
    0x0000_0000_0000_0001,
    0x0000_0000_0000_8082,
    0x8000_0000_0000_808a,
    0x8000_0000_8000_8000,
    0x0000_0000_0000_808b,
    0x0000_0000_8000_0001,
    0x8000_0000_8000_8081,
    0x8000_0000_0000_8009,
    0x0000_0000_0000_008a,
    0x0000_0000_0000_0088,
    0x0000_0000_8000_8009,
    0x0000_0000_8000_000a,
    0x0000_0000_8000_808b,
    0x8000_0000_0000_008b,
    0x8000_0000_0000_8089,
    0x8000_0000_0000_8003,
    0x8000_0000_0000_8002,
    0x8000_0000_0000_0080,
    0x0000_0000_0000_800a,
    0x8000_0000_8000_000a,
    0x8000_0000_8000_8081,
    0x8000_0000_0000_8080,
    0x0000_0000_8000_0001,
    0x8000_0000_8000_8008,
];

const KECCAK_RHO: [u32; 24] = [
    1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
];

const KECCAK_PI: [usize; 24] = [
    10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];

fn keccak_f1600(s: &mut [u64; 25]) {
    for &rc in &KECCAK_RC {
        let mut c = [0u64; 5];
        for x in 0..5 {
            c[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
        }
        for x in 0..5 {
            let d = c[(x + 4) % 5] ^ c[(x + 1) % 5].rotate_left(1);
            for y in (0..25).step_by(5) {
                s[x + y] ^= d;
            }
        }
        let mut t = s[1];
        for i in 0..24 {
            let j = KECCAK_PI[i];
            let tmp = s[j];
            s[j] = t.rotate_left(KECCAK_RHO[i]);
            t = tmp;
        }
        for y in (0..25).step_by(5) {
            let row = [s[y], s[y + 1], s[y + 2], s[y + 3], s[y + 4]];
            for x in 0..5 {
                s[y + x] = row[x] ^ ((!row[(x + 1) % 5]) & row[(x + 2) % 5]);
            }
        }
        s[0] ^= rc;
    }
}

struct Shake<const RATE: usize> {
    state: [u64; 25],
    pos: usize,
    squeezing: bool,
}

impl<const RATE: usize> Shake<RATE> {
    fn new() -> Self {
        Self {
            state: [0u64; 25],
            pos: 0,
            squeezing: false,
        }
    }

    fn absorb(&mut self, data: &[u8]) {
        debug_assert!(!self.squeezing);
        let mut offset = 0;
        while offset < data.len() {
            let take = (RATE - self.pos).min(data.len() - offset);
            for i in 0..take {
                let idx = self.pos + i;
                self.state[idx / 8] ^= (data[offset + i] as u64) << ((idx % 8) * 8);
            }
            self.pos += take;
            offset += take;
            if self.pos == RATE {
                keccak_f1600(&mut self.state);
                self.pos = 0;
            }
        }
    }

    fn finalize(&mut self) {
        if self.squeezing {
            return;
        }
        // SHAKE domain separation byte 0x1F + pad10*1 final bit 0x80.
        self.state[self.pos / 8] ^= 0x1fu64 << ((self.pos % 8) * 8);
        self.state[(RATE - 1) / 8] ^= 0x80u64 << (((RATE - 1) % 8) * 8);
        keccak_f1600(&mut self.state);
        self.pos = 0;
        self.squeezing = true;
    }

    fn squeeze(&mut self, out: &mut [u8]) {
        if !self.squeezing {
            self.finalize();
        }
        let mut offset = 0;
        while offset < out.len() {
            if self.pos == RATE {
                keccak_f1600(&mut self.state);
                self.pos = 0;
            }
            let take = (RATE - self.pos).min(out.len() - offset);
            for i in 0..take {
                let idx = self.pos + i;
                out[offset + i] = ((self.state[idx / 8] >> ((idx % 8) * 8)) & 0xff) as u8;
            }
            self.pos += take;
            offset += take;
        }
    }
}

type Shake128 = Shake<168>;
type Shake256 = Shake<136>;

// -- Field arithmetic & NTT ------------------------------------------------------------------

#[inline]
fn montgomery_reduce(a: i64) -> i32 {
    let t = (a as i32).wrapping_mul(QINV);
    ((a - (t as i64) * (Q as i64)) >> 32) as i32
}

#[inline]
fn reduce32(a: i32) -> i32 {
    let t = (a + (1 << 22)) >> 23;
    a - t * Q
}

#[inline]
fn caddq(a: i32) -> i32 {
    a + ((a >> 31) & Q)
}

#[inline]
fn freeze(a: i32) -> i32 {
    caddq(reduce32(a))
}

/// Precomputed `zeta^{brv(k)} * 2^32 mod Q` centered in `(-Q/2, Q/2)` for `zeta = 1753`.
const fn compute_zetas() -> [i32; 256] {
    let mut zetas = [0i32; 256];
    let q = Q as i64;
    let r = (1i64 << 32) % q;
    let mut pow = 1i64;
    let mut i = 0usize;
    while i < 256 {
        // 8-bit bit reversal of i
        let mut br = 0usize;
        let mut b = 0;
        while b < 8 {
            br = (br << 1) | ((i >> b) & 1);
            b += 1;
        }
        let mut v = (pow * r) % q;
        if v > q / 2 {
            v -= q;
        }
        zetas[br] = v as i32;
        pow = (pow * 1753) % q;
        i += 1;
    }
    zetas[0] = 0;
    zetas
}

const ZETAS: [i32; 256] = compute_zetas();

#[derive(Clone, Copy)]
struct Poly {
    c: [i32; 256],
}

impl Poly {
    const ZERO: Self = Self { c: [0; 256] };

    fn ntt(&mut self) {
        let mut k = 0usize;
        let mut len = 128usize;
        while len > 0 {
            let mut start = 0usize;
            while start < 256 {
                k += 1;
                let zeta = ZETAS[k] as i64;
                for j in start..start + len {
                    let t = montgomery_reduce(zeta * (self.c[j + len] as i64));
                    self.c[j + len] = self.c[j] - t;
                    self.c[j] = self.c[j] + t;
                }
                start += 2 * len;
            }
            len >>= 1;
        }
    }

    /// Inverse NTT scaled by `R` (so `inv_ntt_tomont(pointwise_mul(ntt(a), ntt(b))) == a * b`).
    fn inv_ntt_tomont(&mut self) {
        let mut k = 256usize;
        let mut len = 1usize;
        while len < 256 {
            let mut start = 0usize;
            while start < 256 {
                k -= 1;
                let zeta = -(ZETAS[k] as i64);
                for j in start..start + len {
                    let t = self.c[j];
                    self.c[j] = t + self.c[j + len];
                    self.c[j + len] = t - self.c[j + len];
                    self.c[j + len] = montgomery_reduce(zeta * (self.c[j + len] as i64));
                }
                start += 2 * len;
            }
            len <<= 1;
        }
        for coeff in &mut self.c {
            *coeff = montgomery_reduce(F_MONT * (*coeff as i64));
        }
    }

    fn pointwise_mul(a: &Self, b: &Self) -> Self {
        let mut out = Self::ZERO;
        for i in 0..256 {
            out.c[i] = montgomery_reduce((a.c[i] as i64) * (b.c[i] as i64));
        }
        out
    }

    fn add_assign(&mut self, other: &Self) {
        for i in 0..256 {
            self.c[i] += other.c[i];
        }
    }

    fn sub_assign(&mut self, other: &Self) {
        for i in 0..256 {
            self.c[i] -= other.c[i];
        }
    }

    fn reduce(&mut self) {
        for coeff in &mut self.c {
            *coeff = reduce32(*coeff);
        }
    }

    fn caddq(&mut self) {
        for coeff in &mut self.c {
            *coeff = caddq(*coeff);
        }
    }

    fn chknorm(&self, bound: i32) -> bool {
        if bound > (Q - 1) / 8 {
            return true;
        }
        for &coeff in &self.c {
            let t = coeff >> 31;
            let abs = coeff - (t & (2 * coeff));
            if abs >= bound {
                return true;
            }
        }
        false
    }
}

// -- Rounding & hints (FIPS 204 Algorithms 35–40) --------------------------------------------

#[inline]
fn power2round(a: i32) -> (i32, i32) {
    let a1 = (a + (1 << (D - 1)) - 1) >> D;
    let a0 = a - (a1 << D);
    (a1, a0)
}

#[inline]
fn decompose(a: i32) -> (i32, i32) {
    let a = freeze(a);
    let mut a1 = (a + 127) >> 7;
    a1 = (a1 * 1025 + (1 << 21)) >> 22;
    a1 &= 15;
    let mut a0 = a - a1 * 2 * GAMMA2;
    a0 -= (((Q - 1) / 2 - a0) >> 31) & Q;
    (a1, a0)
}

#[inline]
fn make_hint(a0: i32, a1: i32) -> u8 {
    if a0 > GAMMA2 || a0 < -GAMMA2 || (a0 == -GAMMA2 && a1 != 0) {
        1
    } else {
        0
    }
}

#[inline]
fn use_hint(a: i32, hint: u8) -> i32 {
    let (a1, a0) = decompose(a);
    if hint == 0 {
        return a1;
    }
    if a0 > 0 { (a1 + 1) & 15 } else { (a1 - 1) & 15 }
}

// -- Sampling (FIPS 204 Algorithms 30–34) ----------------------------------------------------

fn rej_ntt_poly(rho: &[u8; 32], s: u8, r: u8) -> Poly {
    let mut xof = Shake128::new();
    xof.absorb(rho);
    xof.absorb(&[s, r]);
    let mut poly = Poly::ZERO;
    let mut buf = [0u8; 168];
    let mut j = 0usize;
    while j < 256 {
        xof.squeeze(&mut buf);
        let mut pos = 0usize;
        while pos + 3 <= buf.len() && j < 256 {
            let val = (buf[pos] as i32)
                | ((buf[pos + 1] as i32) << 8)
                | (((buf[pos + 2] & 0x7f) as i32) << 16);
            pos += 3;
            if val < Q {
                poly.c[j] = val;
                j += 1;
            }
        }
    }
    poly
}

fn rej_bounded_poly(rho_prime: &[u8; 64], nonce: u16) -> Poly {
    let mut xof = Shake256::new();
    xof.absorb(rho_prime);
    xof.absorb(&nonce.to_le_bytes());
    let mut poly = Poly::ZERO;
    let mut buf = [0u8; 136];
    let mut j = 0usize;
    while j < 256 {
        xof.squeeze(&mut buf);
        for &byte in &buf {
            let t0 = (byte & 0x0f) as i32;
            let t1 = (byte >> 4) as i32;
            if t0 < 9 && j < 256 {
                poly.c[j] = ETA - t0;
                j += 1;
            }
            if t1 < 9 && j < 256 {
                poly.c[j] = ETA - t1;
                j += 1;
            }
            if j == 256 {
                break;
            }
        }
    }
    poly
}

fn expand_a(rho: &[u8; 32]) -> [[Poly; L]; K] {
    let mut mat = [[Poly::ZERO; L]; K];
    for r in 0..K {
        for s in 0..L {
            mat[r][s] = rej_ntt_poly(rho, s as u8, r as u8);
        }
    }
    mat
}

fn expand_mask_poly(rho_dp: &[u8; 64], nonce: u16) -> Poly {
    let mut xof = Shake256::new();
    xof.absorb(rho_dp);
    xof.absorb(&nonce.to_le_bytes());
    let mut buf = [0u8; 640];
    xof.squeeze(&mut buf);
    unpack_z(&buf)
}

fn sample_in_ball(c_tilde: &[u8; C_TILDE_LEN]) -> Poly {
    let mut xof = Shake256::new();
    xof.absorb(c_tilde);
    let mut buf = [0u8; 136];
    xof.squeeze(&mut buf);
    let mut signs = u64::from_le_bytes(buf[0..8].try_into().unwrap());
    let mut pos = 8usize;
    let mut c = Poly::ZERO;
    for i in (256 - TAU)..256 {
        let j = loop {
            if pos >= buf.len() {
                xof.squeeze(&mut buf);
                pos = 0;
            }
            let b = buf[pos] as usize;
            pos += 1;
            if b <= i {
                break b;
            }
        };
        c.c[i] = c.c[j];
        c.c[j] = 1 - 2 * ((signs & 1) as i32);
        signs >>= 1;
    }
    c
}

// -- Bit packing & unpacking (ML-DSA-65) -----------------------------------------------------

fn pack_t1(p: &Poly, out: &mut [u8]) {
    for i in 0..64 {
        let c0 = p.c[4 * i] as u32;
        let c1 = p.c[4 * i + 1] as u32;
        let c2 = p.c[4 * i + 2] as u32;
        let c3 = p.c[4 * i + 3] as u32;
        out[5 * i] = c0 as u8;
        out[5 * i + 1] = ((c0 >> 8) | (c1 << 2)) as u8;
        out[5 * i + 2] = ((c1 >> 6) | (c2 << 4)) as u8;
        out[5 * i + 3] = ((c2 >> 4) | (c3 << 6)) as u8;
        out[5 * i + 4] = (c3 >> 2) as u8;
    }
}

fn unpack_t1(bytes: &[u8]) -> Poly {
    let mut p = Poly::ZERO;
    for i in 0..64 {
        let b0 = bytes[5 * i] as i32;
        let b1 = bytes[5 * i + 1] as i32;
        let b2 = bytes[5 * i + 2] as i32;
        let b3 = bytes[5 * i + 3] as i32;
        let b4 = bytes[5 * i + 4] as i32;
        p.c[4 * i] = (b0 | (b1 << 8)) & 0x3ff;
        p.c[4 * i + 1] = ((b1 >> 2) | (b2 << 6)) & 0x3ff;
        p.c[4 * i + 2] = ((b2 >> 4) | (b3 << 4)) & 0x3ff;
        p.c[4 * i + 3] = ((b3 >> 6) | (b4 << 2)) & 0x3ff;
    }
    p
}

fn pack_t0(p: &Poly, out: &mut [u8]) {
    let half = 1 << (D - 1);
    for i in 0..32 {
        let mut t = [0u32; 8];
        for j in 0..8 {
            t[j] = (half - p.c[8 * i + j]) as u32;
        }
        out[13 * i] = t[0] as u8;
        out[13 * i + 1] = ((t[0] >> 8) | (t[1] << 5)) as u8;
        out[13 * i + 2] = (t[1] >> 3) as u8;
        out[13 * i + 3] = ((t[1] >> 11) | (t[2] << 2)) as u8;
        out[13 * i + 4] = ((t[2] >> 6) | (t[3] << 7)) as u8;
        out[13 * i + 5] = (t[3] >> 1) as u8;
        out[13 * i + 6] = ((t[3] >> 9) | (t[4] << 4)) as u8;
        out[13 * i + 7] = (t[4] >> 4) as u8;
        out[13 * i + 8] = ((t[4] >> 12) | (t[5] << 1)) as u8;
        out[13 * i + 9] = ((t[5] >> 7) | (t[6] << 6)) as u8;
        out[13 * i + 10] = (t[6] >> 2) as u8;
        out[13 * i + 11] = ((t[6] >> 10) | (t[7] << 3)) as u8;
        out[13 * i + 12] = (t[7] >> 5) as u8;
    }
}

fn unpack_t0(bytes: &[u8]) -> Poly {
    let half = 1 << (D - 1);
    let mut p = Poly::ZERO;
    for i in 0..32 {
        let b = &bytes[13 * i..13 * i + 13];
        let u = |k: usize| b[k] as i32;
        p.c[8 * i] = half - ((u(0) | (u(1) << 8)) & 0x1fff);
        p.c[8 * i + 1] = half - (((u(1) >> 5) | (u(2) << 3) | (u(3) << 11)) & 0x1fff);
        p.c[8 * i + 2] = half - (((u(3) >> 2) | (u(4) << 6)) & 0x1fff);
        p.c[8 * i + 3] = half - (((u(4) >> 7) | (u(5) << 1) | (u(6) << 9)) & 0x1fff);
        p.c[8 * i + 4] = half - (((u(6) >> 4) | (u(7) << 4) | (u(8) << 12)) & 0x1fff);
        p.c[8 * i + 5] = half - (((u(8) >> 1) | (u(9) << 7)) & 0x1fff);
        p.c[8 * i + 6] = half - (((u(9) >> 6) | (u(10) << 2) | (u(11) << 10)) & 0x1fff);
        p.c[8 * i + 7] = half - (((u(11) >> 3) | (u(12) << 5)) & 0x1fff);
    }
    p
}

fn pack_eta(p: &Poly, out: &mut [u8]) {
    for i in 0..128 {
        let t0 = (ETA - p.c[2 * i]) as u8;
        let t1 = (ETA - p.c[2 * i + 1]) as u8;
        out[i] = t0 | (t1 << 4);
    }
}

fn unpack_eta(bytes: &[u8]) -> Poly {
    let mut p = Poly::ZERO;
    for i in 0..128 {
        p.c[2 * i] = ETA - ((bytes[i] & 0x0f) as i32);
        p.c[2 * i + 1] = ETA - ((bytes[i] >> 4) as i32);
    }
    p
}

fn pack_z(p: &Poly, out: &mut [u8]) {
    for i in 0..64 {
        let t0 = (GAMMA1 - p.c[4 * i]) as u32;
        let t1 = (GAMMA1 - p.c[4 * i + 1]) as u32;
        let t2 = (GAMMA1 - p.c[4 * i + 2]) as u32;
        let t3 = (GAMMA1 - p.c[4 * i + 3]) as u32;
        out[10 * i] = t0 as u8;
        out[10 * i + 1] = (t0 >> 8) as u8;
        out[10 * i + 2] = ((t0 >> 16) | (t1 << 4)) as u8;
        out[10 * i + 3] = (t1 >> 4) as u8;
        out[10 * i + 4] = (t1 >> 12) as u8;
        out[10 * i + 5] = t2 as u8;
        out[10 * i + 6] = (t2 >> 8) as u8;
        out[10 * i + 7] = ((t2 >> 16) | (t3 << 4)) as u8;
        out[10 * i + 8] = (t3 >> 4) as u8;
        out[10 * i + 9] = (t3 >> 12) as u8;
    }
}

fn unpack_z(bytes: &[u8]) -> Poly {
    let mut p = Poly::ZERO;
    for i in 0..64 {
        let b = &bytes[10 * i..10 * i + 10];
        let u = |k: usize| b[k] as i32;
        p.c[4 * i] = GAMMA1 - ((u(0) | (u(1) << 8) | (u(2) << 16)) & 0xf_ffff);
        p.c[4 * i + 1] = GAMMA1 - (((u(2) >> 4) | (u(3) << 4) | (u(4) << 12)) & 0xf_ffff);
        p.c[4 * i + 2] = GAMMA1 - ((u(5) | (u(6) << 8) | (u(7) << 16)) & 0xf_ffff);
        p.c[4 * i + 3] = GAMMA1 - (((u(7) >> 4) | (u(8) << 4) | (u(9) << 12)) & 0xf_ffff);
    }
    p
}

fn pack_w1(p: &Poly, out: &mut [u8]) {
    for i in 0..128 {
        out[i] = (p.c[2 * i] as u8) | ((p.c[2 * i + 1] as u8) << 4);
    }
}

// -- Public API (FIPS 204 ML-DSA-65) ---------------------------------------------------------

/// Deterministic ML-DSA-65 key generation from a 32-byte seed `xi` (FIPS 204 Algorithm 6).
pub fn keygen_from_seed(seed: &[u8; SEED_LEN]) -> ([u8; PK_LEN], Zeroizing<[u8; SK_LEN]>) {
    let mut xof = Shake256::new();
    xof.absorb(seed);
    xof.absorb(&[K as u8, L as u8]);
    let mut expanded = Zeroizing::new([0u8; 128]);
    xof.squeeze(&mut *expanded);

    let mut rho = [0u8; 32];
    rho.copy_from_slice(&expanded[0..32]);
    let mut rho_prime = Zeroizing::new([0u8; 64]);
    rho_prime.copy_from_slice(&expanded[32..96]);
    let mut key_k = Zeroizing::new([0u8; 32]);
    key_k.copy_from_slice(&expanded[96..128]);

    let a_hat = expand_a(&rho);
    let mut s1 = [Poly::ZERO; L];
    for r in 0..L {
        s1[r] = rej_bounded_poly(&rho_prime, r as u16);
    }
    let mut s2 = [Poly::ZERO; K];
    for r in 0..K {
        s2[r] = rej_bounded_poly(&rho_prime, (L + r) as u16);
    }

    let mut s1_hat = s1;
    for p in &mut s1_hat {
        p.ntt();
    }

    let mut t1 = [Poly::ZERO; K];
    let mut t0 = [Poly::ZERO; K];
    for r in 0..K {
        let mut acc = Poly::ZERO;
        for s in 0..L {
            let prod = Poly::pointwise_mul(&a_hat[r][s], &s1_hat[s]);
            acc.add_assign(&prod);
        }
        acc.reduce();
        acc.inv_ntt_tomont();
        acc.add_assign(&s2[r]);
        acc.caddq();
        for i in 0..256 {
            let (hi, lo) = power2round(acc.c[i]);
            t1[r].c[i] = hi;
            t0[r].c[i] = lo;
        }
    }

    let mut pk = [0u8; PK_LEN];
    pk[0..32].copy_from_slice(&rho);
    for r in 0..K {
        pack_t1(&t1[r], &mut pk[32 + r * 320..32 + (r + 1) * 320]);
    }

    let mut tr = [0u8; 64];
    let mut tr_xof = Shake256::new();
    tr_xof.absorb(&pk);
    tr_xof.squeeze(&mut tr);

    let mut sk = Zeroizing::new([0u8; SK_LEN]);
    let mut at = 0usize;
    sk[at..at + 32].copy_from_slice(&rho);
    at += 32;
    sk[at..at + 32].copy_from_slice(&*key_k);
    at += 32;
    sk[at..at + 64].copy_from_slice(&tr);
    at += 64;
    for r in 0..L {
        pack_eta(&s1[r], &mut sk[at..at + 128]);
        at += 128;
    }
    for r in 0..K {
        pack_eta(&s2[r], &mut sk[at..at + 128]);
        at += 128;
    }
    for r in 0..K {
        pack_t0(&t0[r], &mut sk[at..at + 416]);
        at += 416;
    }
    debug_assert_eq!(at, SK_LEN);

    (pk, sk)
}

/// Pure ML-DSA-65 signing with explicit 32-byte randomness `rnd` (FIPS 204 Algorithm 2 & 7).
/// Pass `[0u8; 32]` for deterministic signing, or 32 fresh random bytes for hedged signing.
pub fn sign_hedged(
    sk: &[u8; SK_LEN],
    msg: &[u8],
    ctx: &[u8],
    rnd: &[u8; 32],
) -> Result<[u8; SIG_LEN], &'static str> {
    if ctx.len() > 255 {
        return Err("ML-DSA context exceeds 255 bytes");
    }

    let mut at = 0usize;
    let mut rho = [0u8; 32];
    rho.copy_from_slice(&sk[at..at + 32]);
    at += 32;
    let mut key_k = Zeroizing::new([0u8; 32]);
    key_k.copy_from_slice(&sk[at..at + 32]);
    at += 32;
    let tr = &sk[at..at + 64];
    at += 64;

    let mut s1_hat = [Poly::ZERO; L];
    for r in 0..L {
        s1_hat[r] = unpack_eta(&sk[at..at + 128]);
        s1_hat[r].ntt();
        at += 128;
    }
    let mut s2_hat = [Poly::ZERO; K];
    for r in 0..K {
        s2_hat[r] = unpack_eta(&sk[at..at + 128]);
        s2_hat[r].ntt();
        at += 128;
    }
    let mut t0_hat = [Poly::ZERO; K];
    for r in 0..K {
        t0_hat[r] = unpack_t0(&sk[at..at + 416]);
        t0_hat[r].ntt();
        at += 416;
    }
    debug_assert_eq!(at, SK_LEN);

    let a_hat = expand_a(&rho);

    // mu = SHAKE256(tr || 0x00 || len(ctx) || ctx || msg, 64)
    let mut mu = [0u8; 64];
    let mut mu_xof = Shake256::new();
    mu_xof.absorb(tr);
    mu_xof.absorb(&[0u8, ctx.len() as u8]);
    mu_xof.absorb(ctx);
    mu_xof.absorb(msg);
    mu_xof.squeeze(&mut mu);

    // rho'' = SHAKE256(K || rnd || mu, 64)
    let mut rho_dp = Zeroizing::new([0u8; 64]);
    let mut rdp_xof = Shake256::new();
    rdp_xof.absorb(&*key_k);
    rdp_xof.absorb(rnd);
    rdp_xof.absorb(&mu);
    rdp_xof.squeeze(&mut *rho_dp);

    let mut kappa: u16 = 0;
    loop {
        let mut y = [Poly::ZERO; L];
        for r in 0..L {
            y[r] = expand_mask_poly(&rho_dp, kappa.wrapping_add(r as u16));
        }
        kappa = kappa.wrapping_add(L as u16);

        let mut y_hat = y;
        for p in &mut y_hat {
            p.ntt();
        }

        let mut w1 = [Poly::ZERO; K];
        let mut w0 = [Poly::ZERO; K];
        for r in 0..K {
            let mut acc = Poly::ZERO;
            for s in 0..L {
                let prod = Poly::pointwise_mul(&a_hat[r][s], &y_hat[s]);
                acc.add_assign(&prod);
            }
            acc.reduce();
            acc.inv_ntt_tomont();
            acc.caddq();
            for i in 0..256 {
                let (hi, lo) = decompose(acc.c[i]);
                w1[r].c[i] = hi;
                w0[r].c[i] = lo;
            }
        }

        let mut c_tilde = [0u8; C_TILDE_LEN];
        let mut c_xof = Shake256::new();
        c_xof.absorb(&mu);
        let mut w1_buf = [0u8; 128];
        for r in 0..K {
            pack_w1(&w1[r], &mut w1_buf);
            c_xof.absorb(&w1_buf);
        }
        c_xof.squeeze(&mut c_tilde);

        let mut c_hat = sample_in_ball(&c_tilde);
        c_hat.ntt();

        // z = y + c * s1
        let mut z = y;
        let mut z_bad = false;
        for r in 0..L {
            let mut cs1 = Poly::pointwise_mul(&c_hat, &s1_hat[r]);
            cs1.inv_ntt_tomont();
            z[r].add_assign(&cs1);
            z[r].reduce();
            if z[r].chknorm(GAMMA1 - BETA) {
                z_bad = true;
                break;
            }
        }
        if z_bad {
            continue;
        }

        // w0 - c * s2
        let mut r0 = w0;
        let mut r0_bad = false;
        for r in 0..K {
            let mut cs2 = Poly::pointwise_mul(&c_hat, &s2_hat[r]);
            cs2.inv_ntt_tomont();
            r0[r].sub_assign(&cs2);
            r0[r].reduce();
            if r0[r].chknorm(GAMMA2 - BETA) {
                r0_bad = true;
                break;
            }
        }
        if r0_bad {
            continue;
        }

        // c * t0 & hints
        let mut hints = [[0u8; 256]; K];
        let mut hint_count = 0usize;
        let mut ct0_bad = false;
        for r in 0..K {
            let mut ct0 = Poly::pointwise_mul(&c_hat, &t0_hat[r]);
            ct0.inv_ntt_tomont();
            ct0.reduce();
            if ct0.chknorm(GAMMA2) {
                ct0_bad = true;
                break;
            }
            r0[r].add_assign(&ct0);
            for i in 0..256 {
                let h = make_hint(r0[r].c[i], w1[r].c[i]);
                hints[r][i] = h;
                hint_count += h as usize;
            }
        }
        if ct0_bad || hint_count > OMEGA {
            continue;
        }

        let mut sig = [0u8; SIG_LEN];
        sig[0..C_TILDE_LEN].copy_from_slice(&c_tilde);
        let mut pos = C_TILDE_LEN;
        for r in 0..L {
            pack_z(&z[r], &mut sig[pos..pos + 640]);
            pos += 640;
        }
        let mut idx = 0usize;
        for r in 0..K {
            for i in 0..256 {
                if hints[r][i] != 0 {
                    sig[pos + idx] = i as u8;
                    idx += 1;
                }
            }
            sig[pos + OMEGA + r] = idx as u8;
        }
        debug_assert_eq!(pos + OMEGA + K, SIG_LEN);
        return Ok(sig);
    }
}

/// Deterministic ML-DSA-65 signing (`rnd = [0; 32]`).
pub fn sign_deterministic(
    sk: &[u8; SK_LEN],
    msg: &[u8],
    ctx: &[u8],
) -> Result<[u8; SIG_LEN], &'static str> {
    sign_hedged(sk, msg, ctx, &[0u8; 32])
}

/// Pure ML-DSA-65 verification (FIPS 204 Algorithm 3 & 8).
pub fn verify(pk: &[u8; PK_LEN], msg: &[u8], sig: &[u8; SIG_LEN], ctx: &[u8]) -> bool {
    if ctx.len() > 255 {
        return false;
    }

    let mut rho = [0u8; 32];
    rho.copy_from_slice(&pk[0..32]);
    let mut t1 = [Poly::ZERO; K];
    for r in 0..K {
        t1[r] = unpack_t1(&pk[32 + r * 320..32 + (r + 1) * 320]);
    }

    let mut c_tilde = [0u8; C_TILDE_LEN];
    c_tilde.copy_from_slice(&sig[0..C_TILDE_LEN]);
    let mut pos = C_TILDE_LEN;
    let mut z = [Poly::ZERO; L];
    for r in 0..L {
        z[r] = unpack_z(&sig[pos..pos + 640]);
        if z[r].chknorm(GAMMA1 - BETA) {
            return false;
        }
        pos += 640;
    }

    // Decode hints (FIPS 204 Algorithm 21 HintBitUnpack)
    let hint_bytes = &sig[pos..pos + OMEGA + K];
    let mut hints = [[0u8; 256]; K];
    let mut k_idx = 0usize;
    for r in 0..K {
        let limit = hint_bytes[OMEGA + r] as usize;
        if limit < k_idx || limit > OMEGA {
            return false;
        }
        let first = k_idx;
        while k_idx < limit {
            if k_idx > first && hint_bytes[k_idx] <= hint_bytes[k_idx - 1] {
                return false;
            }
            hints[r][hint_bytes[k_idx] as usize] = 1;
            k_idx += 1;
        }
    }
    for &trailing in &hint_bytes[k_idx..OMEGA] {
        if trailing != 0 {
            return false;
        }
    }

    let mut tr = [0u8; 64];
    let mut tr_xof = Shake256::new();
    tr_xof.absorb(pk);
    tr_xof.squeeze(&mut tr);

    let mut mu = [0u8; 64];
    let mut mu_xof = Shake256::new();
    mu_xof.absorb(&tr);
    mu_xof.absorb(&[0u8, ctx.len() as u8]);
    mu_xof.absorb(ctx);
    mu_xof.absorb(msg);
    mu_xof.squeeze(&mut mu);

    let a_hat = expand_a(&rho);
    let mut z_hat = z;
    for p in &mut z_hat {
        p.ntt();
    }
    let mut c_hat = sample_in_ball(&c_tilde);
    c_hat.ntt();

    let mut c_tilde_check = [0u8; C_TILDE_LEN];
    let mut c_xof = Shake256::new();
    c_xof.absorb(&mu);
    let mut w1_buf = [0u8; 128];

    for r in 0..K {
        let mut acc = Poly::ZERO;
        for s in 0..L {
            let prod = Poly::pointwise_mul(&a_hat[r][s], &z_hat[s]);
            acc.add_assign(&prod);
        }
        let mut t1_shifted = Poly::ZERO;
        for i in 0..256 {
            t1_shifted.c[i] = t1[r].c[i] << D;
        }
        t1_shifted.ntt();
        let ct1 = Poly::pointwise_mul(&c_hat, &t1_shifted);
        acc.sub_assign(&ct1);
        acc.reduce();
        acc.inv_ntt_tomont();
        acc.caddq();

        let mut w1_prime = Poly::ZERO;
        for i in 0..256 {
            w1_prime.c[i] = use_hint(acc.c[i], hints[r][i]);
        }
        pack_w1(&w1_prime, &mut w1_buf);
        c_xof.absorb(&w1_buf);
    }
    c_xof.squeeze(&mut c_tilde_check);

    // Constant-time comparison
    let mut diff = 0u8;
    for i in 0..C_TILDE_LEN {
        diff |= c_tilde[i] ^ c_tilde_check[i];
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_deterministic_and_hedged() {
        let seed = [0x42u8; SEED_LEN];
        let (pk, sk) = keygen_from_seed(&seed);
        let msg = b"ataraxia/remote/host/test-message";
        let ctx = b"ataraxia/remote/host/v1";

        let sig_det = sign_deterministic(&sk, msg, ctx).expect("sign det");
        assert!(verify(&pk, msg, &sig_det, ctx));
        assert!(!verify(&pk, msg, &sig_det, b"wrong-ctx"));
        assert!(!verify(&pk, b"tampered", &sig_det, ctx));

        let mut bad = sig_det;
        bad[100] ^= 1;
        assert!(!verify(&pk, msg, &bad, ctx));

        let rnd = [0x11u8; 32];
        let sig_hedged = sign_hedged(&sk, msg, ctx, &rnd).expect("sign hedged");
        assert_ne!(sig_det, sig_hedged);
        assert!(verify(&pk, msg, &sig_hedged, ctx));
    }

    #[test]
    fn print_interop_vector() {
        let mut seed = [0u8; 32];
        for (i, b) in seed.iter_mut().enumerate() {
            *b = i as u8;
        }
        let (pk, sk) = keygen_from_seed(&seed);
        let msg = b"hello from rust fips204";
        let ctx = b"ataraxia/remote/host/v1";
        let sig = sign_deterministic(&sk, msg, ctx).expect("sign");
        assert!(verify(&pk, msg, &sig, ctx));
    }
}
