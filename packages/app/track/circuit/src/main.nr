// r0 track proof (experimental): "I control one address in this public list".
// Private: the old wallet's public key, its signature, the Merkle path.
// Public: list root, hash of the fixed message the wallet signed for this list,
// the new wallet, and a repeat tag made from the signature.
use std::hash::keccakf1600;
use std::hash::poseidon2_permutation;

global DEPTH: u32 = 20;
global TWO64: Field = 18446744073709551616;

// Same as the 1-, 2- and 4-input Poseidon2 sponge (rate 3, iv = n * 2^64).
fn h1(a: Field) -> Field {
    poseidon2_permutation([a, 0, 0, TWO64])[0]
}
fn h2(a: Field, b: Field) -> Field {
    poseidon2_permutation([a, b, 0, 2 * TWO64])[0]
}
fn h4(a: Field, b: Field, c: Field, d: Field) -> Field {
    let mut s = poseidon2_permutation([a, b, c, 4 * TWO64]);
    s[0] += d;
    poseidon2_permutation(s)[0]
}

// keccak256 of exactly 64 bytes (an uncompressed public key without 0x04).
fn keccak64(b: [u8; 64]) -> [u8; 32] {
    let mut st: [u64; 25] = [0; 25];
    for i in 0..8 {
        let mut lane: u64 = 0;
        for j in 0..8 {
            lane += (b[i * 8 + j] as u64) << ((j as u64) * 8);
        }
        st[i] = lane;
    }
    st[8] = 1; // pad 0x01 at byte 64
    st[16] = 0x8000000000000000; // pad 0x80 at byte 135
    let out = keccakf1600(st);
    let mut h: [u8; 32] = [0; 32];
    for i in 0..4 {
        for j in 0..8 {
            h[i * 8 + j] = ((out[i] >> ((j as u64) * 8)) & 0xff) as u8;
        }
    }
    h
}

fn be_field<let N: u32>(b: [u8; N], from: u32, to: u32) -> Field {
    let mut f: Field = 0;
    for i in from..to {
        f = f * 256 + (b[i] as Field);
    }
    f
}

// s must be in the lower half of the curve order (no second form of one signature).
global HALF_N: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x5d, 0x57, 0x6e, 0x73, 0x57, 0xa4, 0x50, 0x1d, 0xdf, 0xe9, 0x2f, 0x46, 0x68, 0x1b, 0x20, 0xa0,
];
fn low_s(sig: [u8; 64]) -> bool {
    let mut decided = false;
    let mut ok = true;
    for i in 0..32 {
        let s = sig[32 + i];
        if !decided {
            if s < HALF_N[i] {
                decided = true;
            } else if s > HALF_N[i] {
                decided = true;
                ok = false;
            }
        }
    }
    ok
}

fn main(
    pub_x: [u8; 32],
    pub_y: [u8; 32],
    sig: [u8; 64],
    path: [Field; DEPTH],
    index_bits: [bool; DEPTH],
    root: pub Field,
    msg_hash: pub [u8; 32],
    new_wallet: pub Field,
) -> pub Field {
    // 1) the old wallet signed the fixed message for this list ("r0 track tag v1", list root)
    assert(std::ecdsa_secp256k1::verify_signature(pub_x, pub_y, sig, msg_hash));
    assert(low_s(sig));
    // 2) the key's address is a leaf of the list
    let mut pk: [u8; 64] = [0; 64];
    for i in 0..32 {
        pk[i] = pub_x[i];
        pk[32 + i] = pub_y[i];
    }
    let ah = keccak64(pk);
    let mut node = h1(be_field(ah, 12, 32));
    for i in 0..DEPTH {
        node = if index_bits[i] { h2(path[i], node) } else { h2(node, path[i]) };
    }
    assert(node == root);
    // 3) the new wallet is a public input: the proof cannot be moved to another wallet
    assert(new_wallet.lt(1461501637330902918203684832716283019655932542976)); // < 2^160
    // 4) repeat tag: hash of the signature (same wallet + same list -> same tag, if it signs deterministically)
    h4(be_field(sig, 0, 16), be_field(sig, 16, 32), be_field(sig, 32, 48), be_field(sig, 48, 64))
}
