// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {R0AttestationRegistry, IAutomataDcapAttestation} from "../src/R0AttestationRegistry.sol";
import {R0ReceiptAnchor} from "../src/R0ReceiptAnchor.sol";

contract FakeDcap is IAutomataDcapAttestation {
    bool public result = true;
    function set(bool r) external { result = r; }
    function verifyAndAttestOnChain(bytes calldata) external payable returns (bool, bytes memory) { return (result, ""); }
}

contract R0Test is Test {
    R0AttestationRegistry reg;
    R0ReceiptAnchor anc;
    FakeDcap dcap;

    function setUp() public {
        dcap = new FakeDcap();
        reg = new R0AttestationRegistry(address(this), address(this), address(dcap));
        anc = new R0ReceiptAnchor(address(this), address(this));
    }

    address constant OWNER = address(0x638F);
    address constant HOT = address(0x2AED);

    /// MAIN1 roles: owner set in the constructor, the operator may only record/anchor, the deployer holds nothing.
    function testRolesFromConstructor() public {
        R0AttestationRegistry r = new R0AttestationRegistry(OWNER, HOT, address(0));
        R0ReceiptAnchor a = new R0ReceiptAnchor(OWNER, HOT);
        assertEq(r.owner(), OWNER);
        assertEq(a.owner(), OWNER);
        assertTrue(r.attesters(HOT));
        assertTrue(a.anchorers(HOT));
        assertFalse(r.attesters(address(this)));
        assertFalse(a.anchorers(address(this)));

        vm.startPrank(HOT);
        r.recordOffchain(bytes32(uint256(1)), bytes32(0), bytes32(0), new bytes(48), "p", "m", 1);
        a.anchor(bytes32(uint256(9)), 1);
        vm.expectRevert(R0AttestationRegistry.NotOwner.selector);
        r.setAttester(HOT, false);
        vm.expectRevert(R0AttestationRegistry.NotOwner.selector);
        r.setAttester(address(0xBAD), true);
        vm.expectRevert(R0AttestationRegistry.NotOwner.selector);
        r.setDcapVerifier(address(0xBAD));
        vm.expectRevert(R0AttestationRegistry.NotOwner.selector);
        r.transferOwnership(HOT);
        vm.expectRevert(R0ReceiptAnchor.NotOwner.selector);
        a.setAnchorer(address(0xBAD), true);
        vm.expectRevert(R0ReceiptAnchor.NotOwner.selector);
        a.transferOwnership(HOT);
        // No onchain quote check until the owner names a verifier.
        vm.expectRevert(R0AttestationRegistry.NoVerifier.selector);
        r.recordWithOnchainDcap(new bytes(700), bytes32(0), bytes32(0), "p", "m");
        vm.stopPrank();

        // The deployer (any other key) can do nothing.
        vm.expectRevert(R0AttestationRegistry.NotAttester.selector);
        r.recordOffchain(bytes32(0), bytes32(0), bytes32(0), new bytes(48), "p", "m", 1);
        vm.expectRevert(R0ReceiptAnchor.NotAnchorer.selector);
        a.anchor(bytes32(uint256(10)), 1);
        vm.expectRevert(R0ReceiptAnchor.NotOwner.selector);
        a.setAnchorer(address(this), true);

        // The owner can remove the operator and hand ownership on.
        vm.startPrank(OWNER);
        a.setAnchorer(HOT, false);
        r.setAttester(HOT, false);
        a.transferOwnership(address(0xCAFE));
        vm.expectRevert(R0ReceiptAnchor.ZeroAddress.selector);
        r.transferOwnership(address(0));
        vm.stopPrank();
        assertEq(a.owner(), address(0xCAFE));
        vm.prank(HOT);
        vm.expectRevert(R0ReceiptAnchor.NotAnchorer.selector);
        a.anchor(bytes32(uint256(11)), 1);
        vm.prank(HOT);
        vm.expectRevert(R0AttestationRegistry.NotAttester.selector);
        r.recordOffchain(bytes32(0), bytes32(0), bytes32(0), new bytes(48), "p", "m", 1);
    }

    function testZeroAddressRefused() public {
        vm.expectRevert(R0ReceiptAnchor.ZeroAddress.selector);
        new R0ReceiptAnchor(address(0), HOT);
        vm.expectRevert(R0AttestationRegistry.ZeroAddress.selector);
        new R0AttestationRegistry(OWNER, address(0), address(0));
    }

    function testOffchainRecord() public {
        bytes memory mrtd = new bytes(48);
        mrtd[0] = 0x20;
        uint256 id = reg.recordOffchain(bytes32(uint256(1)), bytes32(uint256(2)), bytes32(uint256(3)), mrtd, "near-ai", "Qwen/Qwen3.8-27B", 123);
        (R0AttestationRegistry.Record memory r,, bool found) = reg.latest(bytes32(uint256(1)));
        assertTrue(found);
        assertEq(id, 0);
        assertEq(r.model, "Qwen/Qwen3.8-27B");
        assertEq(uint8(r.method), uint8(R0AttestationRegistry.Method.OffchainVerified));
    }

    function testOnlyAttester() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(R0AttestationRegistry.NotAttester.selector);
        reg.recordOffchain(bytes32(0), bytes32(0), bytes32(0), new bytes(48), "p", "m", 1);
    }

    function testOnchainDcapPathExtractsMrtd() public {
        bytes memory q = new bytes(48 + 584 + 10);
        for (uint256 i = 0; i < 48; i++) q[48 + 136 + i] = bytes1(uint8(i + 1));
        reg.recordWithOnchainDcap(q, bytes32(uint256(7)), bytes32(0), "near-ai", "m");
        (R0AttestationRegistry.Record memory r,,) = reg.latest(bytes32(uint256(7)));
        assertEq(uint8(r.mrtd[0]), 1);
        assertEq(uint8(r.mrtd[47]), 48);
        assertEq(r.quoteHash, sha256(q));
        dcap.set(false);
        vm.expectRevert(R0AttestationRegistry.DcapFailed.selector);
        reg.recordWithOnchainDcap(q, bytes32(uint256(8)), bytes32(0), "near-ai", "m");
    }

    function testMerkleInclusion() public {
        bytes32 a = keccak256("receipt-a");
        bytes32 b = keccak256("receipt-b");
        bytes32 c = keccak256("receipt-c");
        bytes32 la = anc.leafOf(a);
        bytes32 lb = anc.leafOf(b);
        bytes32 lc = anc.leafOf(c);
        bytes32 ab = la < lb ? keccak256(abi.encodePacked(la, lb)) : keccak256(abi.encodePacked(lb, la));
        bytes32 root = ab < lc ? keccak256(abi.encodePacked(ab, lc)) : keccak256(abi.encodePacked(lc, ab));
        bytes32[] memory proof = new bytes32[](2);
        proof[0] = lb;
        proof[1] = lc;
        assertFalse(anc.isIncluded(a, proof, root)); // not anchored yet
        anc.anchor(root, 3);
        assertTrue(anc.isIncluded(a, proof, root));
        assertFalse(anc.isIncluded(keccak256("other"), proof, root));
        vm.expectRevert(R0ReceiptAnchor.AlreadyAnchored.selector);
        anc.anchor(root, 3);
    }
}
