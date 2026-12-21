// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Automata DCAP attestation entry point (MIT, automata-network/automata-dcap-attestation).
interface IAutomataDcapAttestation {
    function verifyAndAttestOnChain(bytes calldata rawQuote) external payable returns (bool success, bytes memory output);
}

/// @title R0AttestationRegistry
/// @notice Public record of TEE enclaves that r0 routes chats to: enclave measurement, model identity, provider and
///         when it was verified. Two trust levels, stored per record and shown in the app:
///         - OffchainVerified: r0 verified the Intel TDX quote (+ NVIDIA GPU evidence) offchain and anchors the quote
///           hash here. Trust note: you trust r0's verifier for this record (your browser re-verifies live anyway).
///         - OnchainDcap: the raw TDX quote was verified by the Automata DCAP verifier contract in this transaction.
///           MRTD and report data are then taken from the verified quote bytes.
///         Roles (MAIN1): the owner is set in the constructor (no second transaction) and alone changes settings and
///         roles; an attester can only add records. The deploying key holds no role unless it is named.
contract R0AttestationRegistry {
    enum Method { None, OffchainVerified, OnchainDcap }

    struct Record {
        bytes32 measurement;   // r0 identity measurement: sha256("mrtd:rtmr0:rtmr1:rtmr2:composeHash")
        bytes32 quoteHash;     // sha256(raw TDX quote)
        bytes32 composeHash;   // dstack app compose hash
        bytes mrtd;            // 48 bytes
        string provider;       // e.g. "near-ai"
        string model;          // e.g. "Qwen/Qwen3.8-27B"
        uint64 verifiedAt;     // unix seconds of verification
        Method method;
        address submitter;
    }

    address public owner;
    mapping(address => bool) public attesters;
    IAutomataDcapAttestation public dcap;

    Record[] internal _records;
    mapping(bytes32 => uint256[]) internal _byMeasurement; // measurement => record indexes (+1)

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event AttesterSet(address indexed attester, bool allowed);
    event DcapVerifierSet(address verifier);
    event AttestationRecorded(uint256 indexed id, bytes32 indexed measurement, bytes32 quoteHash, string provider, string model, Method method);

    error NotOwner();
    error NotAttester();
    error DcapFailed();
    error BadQuote();
    error NoVerifier();
    error ZeroAddress();

    /// @param owner_ changes settings and roles; @param attester_ may only add records; @param dcapVerifier may be 0.
    constructor(address owner_, address attester_, address dcapVerifier) {
        if (owner_ == address(0) || attester_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
        attesters[attester_] = true;
        emit AttesterSet(attester_, true);
        dcap = IAutomataDcapAttestation(dcapVerifier);
        emit DcapVerifierSet(dcapVerifier);
    }

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }
    modifier onlyAttester() { if (!attesters[msg.sender]) revert NotAttester(); _; }

    function setAttester(address a, bool allowed) external onlyOwner { attesters[a] = allowed; emit AttesterSet(a, allowed); }
    function setDcapVerifier(address v) external onlyOwner { dcap = IAutomataDcapAttestation(v); emit DcapVerifierSet(v); }
    function transferOwnership(address n) external onlyOwner {
        if (n == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    /// @notice Anchor an attestation verified offchain (labelled as such).
    function recordOffchain(
        bytes32 measurement, bytes32 quoteHash, bytes32 composeHash, bytes calldata mrtd,
        string calldata provider, string calldata model, uint64 verifiedAt
    ) external onlyAttester returns (uint256 id) {
        if (mrtd.length != 48) revert BadQuote();
        id = _push(Record(measurement, quoteHash, composeHash, mrtd, provider, model, verifiedAt, Method.OffchainVerified, msg.sender));
    }

    /// @notice Verify a raw TDX quote onchain via Automata DCAP and record it.
    function recordWithOnchainDcap(
        bytes calldata quote, bytes32 measurement, bytes32 composeHash, string calldata provider, string calldata model
    ) external payable onlyAttester returns (uint256 id) {
        if (address(dcap) == address(0)) revert NoVerifier();
        if (quote.length < 48 + 584) revert BadQuote();
        (bool ok,) = dcap.verifyAndAttestOnChain{value: msg.value}(quote);
        if (!ok) revert DcapFailed();
        bytes memory mrtd = quote[48 + 136:48 + 184];
        id = _push(Record(measurement, sha256(quote), composeHash, mrtd, provider, model, uint64(block.timestamp), Method.OnchainDcap, msg.sender));
    }

    function _push(Record memory r) internal returns (uint256 id) {
        _records.push(r);
        id = _records.length - 1;
        _byMeasurement[r.measurement].push(id + 1);
        emit AttestationRecorded(id, r.measurement, r.quoteHash, r.provider, r.model, r.method);
    }

    function count() external view returns (uint256) { return _records.length; }
    function get(uint256 id) external view returns (Record memory) { return _records[id]; }

    /// @notice Latest record for a measurement (method None if unknown).
    function latest(bytes32 measurement) external view returns (Record memory r, uint256 id, bool found) {
        uint256[] storage ids = _byMeasurement[measurement];
        if (ids.length == 0) return (r, 0, false);
        id = ids[ids.length - 1] - 1;
        return (_records[id], id, true);
    }
}
