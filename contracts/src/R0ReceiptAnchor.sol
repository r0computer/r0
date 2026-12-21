// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title R0ReceiptAnchor
/// @notice Stores Merkle roots of r0 answer-receipt hashes. Leaves are keccak256(keccak256(receiptHash)); pairs are
///         hashed sorted (OpenZeppelin MerkleProof convention). No message content ever goes onchain: a receipt hash
///         commits to a *salted* hash of prompt+answer that only the user can open.
contract R0ReceiptAnchor {
    address public owner;
    mapping(address => bool) public anchorers;
    mapping(bytes32 => uint64) public anchoredAt; // root => timestamp
    uint256 public batches;

    event RootAnchored(uint256 indexed batch, bytes32 indexed root, uint32 leaves);
    error NotAnchorer();
    error AlreadyAnchored();

    constructor() { owner = msg.sender; anchorers[msg.sender] = true; }

    function setAnchorer(address a, bool allowed) external {
        if (msg.sender != owner) revert NotAnchorer();
        anchorers[a] = allowed;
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
