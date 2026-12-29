// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {R0RelayDelay, IDstackApp} from "../src/R0RelayDelay.sol";

/// Stand-in for Phala's DstackApp: Ownable, onlyOwner on every change, an upgrade entry point (UUPS) the delay
/// contract must never be able to reach.
contract FakeDstackApp is IDstackApp {
    address public owner;
    mapping(bytes32 => bool) public allowedComposeHashes;
    mapping(bytes32 => bool) public allowedDeviceIds;
    bool public allowAnyDevice;
    bool public upgradesDisabled;
    address public implementation;

    constructor(address o) { owner = o; }
    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    function addComposeHash(bytes32 h) external onlyOwner { allowedComposeHashes[h] = true; }
    function removeComposeHash(bytes32 h) external onlyOwner { allowedComposeHashes[h] = false; }
    function addDevice(bytes32 d) external onlyOwner { allowedDeviceIds[d] = true; }
    function removeDevice(bytes32 d) external onlyOwner { allowedDeviceIds[d] = false; }
    function setAllowAnyDevice(bool a) external onlyOwner { allowAnyDevice = a; }
    function transferOwnership(address n) external onlyOwner { owner = n; }
    function renounceOwnership() external onlyOwner { owner = address(0); }
    function disableUpgrades() external onlyOwner { upgradesDisabled = true; }
    function upgradeToAndCall(address impl, bytes calldata) external payable onlyOwner { require(!upgradesDisabled, "off"); implementation = impl; }
}

contract R0RelayDelayTest is Test {
    FakeDstackApp app;
    R0RelayDelay d;
    address constant OWNER = 0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7;
    address constant ANYONE = address(0xBEEF);
    bytes32 constant H1 = keccak256("compose-1");
    bytes32 constant H2 = keccak256("compose-2");

    function setUp() public {
        vm.warp(1_800_000_000);
        app = new FakeDstackApp(OWNER);
        d = new R0RelayDelay(address(app), OWNER);
        vm.prank(OWNER);
        app.transferOwnership(address(d));
    }

    function announce(bytes32 h) internal { vm.prank(OWNER); d.announceHash(h, "https://github.com/r0computer/r0/blob/main/infra/phala-relay/app-compose.json"); }

    function testDelayIsConstant48Hours() public view {
        assertEq(d.DELAY(), 48 hours);
        assertEq(address(d.app()), address(app));
        assertEq(d.owner(), OWNER);
        assertEq(app.owner(), address(d));
    }

    function testNewCodeWaits48Hours() public {
        announce(H1);
        assertEq(d.announcedAt(H1), block.timestamp);
        assertEq(d.announcedBlock(H1), block.number);
        (bytes32[] memory hs, uint64[] memory ready) = d.waiting();
        assertEq(hs.length, 1);
        assertEq(hs[0], H1);
        assertEq(ready[0], block.timestamp + 48 hours);

        vm.warp(block.timestamp + 48 hours - 1);
        vm.expectRevert(abi.encodeWithSelector(R0RelayDelay.TooEarly.selector, uint64(1_800_000_000 + 48 hours)));
        d.allowHash(H1);
        assertFalse(app.allowedComposeHashes(H1));

        vm.warp(block.timestamp + 1);
        vm.prank(ANYONE); // anyone may finish it, the owner cannot speed it up
        d.allowHash(H1);
        assertTrue(app.allowedComposeHashes(H1));
        assertEq(d.allowedAt(H1), block.timestamp);
        (hs,) = d.waiting();
        assertEq(hs.length, 0);
        vm.expectRevert(R0RelayDelay.NotAnnounced.selector);
        d.allowHash(H1);
    }

    function testOnlyOwnerAnnounces() public {
        vm.prank(ANYONE);
        vm.expectRevert(R0RelayDelay.NotOwner.selector);
        d.announceHash(H1, "");
    }

    function testUnannouncedHashCannotBeAllowed() public {
        vm.expectRevert(R0RelayDelay.NotAnnounced.selector);
        d.allowHash(H2);
    }

    function testAnnounceTwiceRefused() public {
        announce(H1);
        vm.prank(OWNER);
        vm.expectRevert(R0RelayDelay.AlreadyWaiting.selector);
        d.announceHash(H1, "");
    }

    function testRemoveWorksAtOnce() public {
        announce(H1);
        vm.warp(block.timestamp + 48 hours);
        d.allowHash(H1);
        vm.prank(OWNER);
        d.removeHash(H1);
        assertFalse(app.allowedComposeHashes(H1));
        assertEq(d.allowedAt(H1), 0);
        assertEq(d.announcedAt(H1), 0);
        // and a waiting one is cancelled at once
        announce(H2);
        vm.prank(OWNER);
        d.removeHash(H2);
        (bytes32[] memory hs,) = d.waiting();
        assertEq(hs.length, 0);
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(R0RelayDelay.NotAnnounced.selector);
        d.allowHash(H2);
        // a removed hash can come back only through a fresh 48 hours
        announce(H1);
        vm.expectRevert();
        d.allowHash(H1);
    }

    function testOnlyOwnerRemoves() public {
        vm.prank(ANYONE);
        vm.expectRevert(R0RelayDelay.NotOwner.selector);
        d.removeHash(H1);
    }

    function testAppOwnerMoveWaits48Hours() public {
        bytes memory call = abi.encodeCall(IDstackApp.transferOwnership, (ANYONE));
        vm.prank(OWNER);
        d.announceChange(call);
        (bytes[] memory w, uint64[] memory ready) = d.waitingChangeList();
        assertEq(w.length, 1);
        assertEq(ready[0], block.timestamp + 48 hours);
        vm.warp(block.timestamp + 48 hours - 1);
        vm.expectRevert();
        d.carryOut(call);
        assertEq(app.owner(), address(d));
        vm.warp(block.timestamp + 1);
        d.carryOut(call);
        assertEq(app.owner(), ANYONE);
        (w,) = d.waitingChangeList();
        assertEq(w.length, 0);
    }

    function testDeviceChangesWaitRemovalDoesNot() public {
        bytes32 dev = keccak256("machine");
        bytes memory add = abi.encodeCall(IDstackApp.addDevice, (dev));
        bytes memory any = abi.encodeCall(IDstackApp.setAllowAnyDevice, (true));
        vm.startPrank(OWNER);
        d.announceChange(add);
        d.announceChange(any);
        vm.stopPrank();
        vm.expectRevert();
        d.carryOut(add);
        vm.warp(block.timestamp + 48 hours);
        d.carryOut(add);
        d.carryOut(any);
        assertTrue(app.allowedDeviceIds(dev));
        assertTrue(app.allowAnyDevice());
        vm.prank(OWNER);
        d.removeDevice(dev);
        assertFalse(app.allowedDeviceIds(dev));
    }

    function testCancelChange() public {
        bytes memory call = abi.encodeCall(IDstackApp.transferOwnership, (ANYONE));
        vm.startPrank(OWNER);
        d.announceChange(call);
        d.cancelChange(call);
        vm.stopPrank();
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(R0RelayDelay.NotAnnounced.selector);
        d.carryOut(call);
    }

    /// Closed for good: upgrades, renounce, removing code through the slow path, anything not on the list.
    function testUpgradesAndOtherCallsAreClosed() public {
        bytes[] memory closed = new bytes[](6);
        closed[0] = abi.encodeWithSignature("upgradeToAndCall(address,bytes)", ANYONE, "");
        closed[1] = abi.encodeWithSignature("renounceOwnership()");
        closed[2] = abi.encodeCall(IDstackApp.addComposeHash, (H1)); // only through announceHash
        closed[3] = abi.encodeCall(IDstackApp.transferOwnership, (address(0)));
        closed[4] = hex"00";
        closed[5] = abi.encodePacked(IDstackApp.addDevice.selector, H1, uint8(1)); // extra bytes
        for (uint256 i; i < closed.length; i++) {
            assertFalse(d.slowCallAllowed(closed[i]));
            vm.prank(OWNER);
            vm.expectRevert(R0RelayDelay.NotAllowedCall.selector);
            d.announceChange(closed[i]);
        }
        vm.prank(OWNER);
        d.disableAppUpgrades();
        assertTrue(app.upgradesDisabled());
    }

    function testOnlyOwnerAnnouncesChanges() public {
        vm.prank(ANYONE);
        vm.expectRevert(R0RelayDelay.NotOwner.selector);
        d.announceChange(abi.encodeCall(IDstackApp.addDevice, (H1)));
    }

    function testOwnerWalletMoveWaits48Hours() public {
        vm.prank(OWNER);
        d.announceOwner(ANYONE);
        vm.prank(ANYONE);
        vm.expectRevert();
        d.acceptOwner();
        vm.warp(block.timestamp + 48 hours);
        vm.prank(address(0xCAFE));
        vm.expectRevert(R0RelayDelay.NotOwner.selector);
        d.acceptOwner();
        vm.prank(ANYONE);
        d.acceptOwner();
        assertEq(d.owner(), ANYONE);
        assertEq(d.pendingOwner(), address(0));
        // the old wallet holds nothing now
        vm.prank(OWNER);
        vm.expectRevert(R0RelayDelay.NotOwner.selector);
        d.announceHash(H1, "");
    }

    function testCancelOwnerMove() public {
        vm.startPrank(OWNER);
        d.announceOwner(ANYONE);
        d.cancelOwner();
        vm.stopPrank();
        vm.warp(block.timestamp + 48 hours);
        vm.prank(ANYONE);
        vm.expectRevert(R0RelayDelay.NotOwner.selector);
        d.acceptOwner();
    }

    function testZeroAddressesRefused() public {
        vm.expectRevert(R0RelayDelay.ZeroAddress.selector);
        new R0RelayDelay(address(0), OWNER);
        vm.expectRevert(R0RelayDelay.ZeroAddress.selector);
        new R0RelayDelay(address(app), address(0));
        vm.prank(OWNER);
        vm.expectRevert(R0RelayDelay.ZeroAddress.selector);
        d.announceOwner(address(0));
    }

    /// Every copy has the same runtime code (no immutables), so devices can compare one published code hash.
    function testSameRuntimeCodeForEveryCopy() public {
        R0RelayDelay other = new R0RelayDelay(address(0x1234), address(0x5678));
        assertEq(address(other).codehash, address(d).codehash);
    }

    /// The code hash devices compare (packages/attest/src/relayEnclave.ts RELAY_DELAY_CODEHASH). If this fails, the
    /// source changed: update the constant there, the runtime fixture in packages/attest/test/fixtures, and the docs.
    function testPublishedCodeHash() public view {
        assertEq(address(d).codehash, 0xdc175771bbedf00e6a90ba3dc5febb9dfc180b52d68ee4bf8275cd58ec148766);
        assertEq(keccak256(type(R0RelayDelay).runtimeCode), 0xdc175771bbedf00e6a90ba3dc5febb9dfc180b52d68ee4bf8275cd58ec148766);
    }

    function testFuzzNeverEarly(uint32 wait) public {
        announce(H1);
        vm.warp(block.timestamp + wait);
        if (wait < 48 hours) {
            vm.expectRevert();
            d.allowHash(H1);
            assertFalse(app.allowedComposeHashes(H1));
        } else {
            d.allowHash(H1);
            assertTrue(app.allowedComposeHashes(H1));
        }
    }
}
