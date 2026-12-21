// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title R0ReceiptAnchor
/// @notice Stores Merkle roots of r0 answer-receipt hashes. Leaves are keccak256(keccak256(receiptHash)); pairs are
///         hashed sorted (OpenZeppelin MerkleProof convention). No message content ever goes onchain: a receipt hash
///         commits to a *salted* hash of prompt+answer that only the user can open.
///         Roles (MAIN1): the owner is set in the constructor (no second transaction) and alone changes roles; an
///         anchorer can only anchor roots. The deploying key holds no role unless it is named.
contract R0ReceiptAnchor {
    address public owner;
    mapping(address => bool) public anchorers;
    mapping(bytes32 => uint64) public anchoredAt; // root => timestamp
    uint256 public batches;

    event RootAnchored(uint256 indexed batch, bytes32 indexed root, uint32 leaves);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event AnchorerSet(address indexed anchorer, bool allowed);
    error NotAnchorer();
    error NotOwner();
    error AlreadyAnchored();
    error ZeroAddress();

    /// @param owner_ changes roles; @param anchorer_ may only anchor roots.
    constructor(address owner_, address anchorer_) {
        if (owner_ == address(0) || anchorer_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
        anchorers[anchorer_] = true;
        emit AnchorerSet(anchorer_, true);
    }

    function setAnchorer(address a, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        anchorers[a] = allowed;
        emit AnchorerSet(a, allowed);
    }

    function transferOwnership(address n) external {
        if (msg.sender != owner) revert NotOwner();
        if (n == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, n);
        owner = n;
    }

    function anchor(bytes32 root, uint32 leaves) external returns (uint256 batch) {
        if (!anchorers[msg.sender]) revert NotAnchorer();
        if (anchoredAt[root] != 0) revert AlreadyAnchored();
        anchoredAt[root] = uint64(block.timestamp);
        batch = batches++;
        emit RootAnchored(batch, root, leaves);
    }

    function leafOf(bytes32 receiptHash) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encodePacked(receiptHash))));
    }

    /// @notice True if receiptHash is included under an anchored root.
    function isIncluded(bytes32 receiptHash, bytes32[] calldata proof, bytes32 root) external view returns (bool) {
        if (anchoredAt[root] == 0) return false;
        bytes32 h = leafOf(receiptHash);
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        return h == root;
    }
}
