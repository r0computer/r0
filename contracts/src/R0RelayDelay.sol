// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// The parts of Phala's dstack app contract (DstackApp) this contract calls. DstackApp is Ownable and UUPS-upgradeable;
/// only its owner can change which code (compose hashes) and which machines may run r0's enclave relay.
interface IDstackApp {
    function owner() external view returns (address);
    function allowedComposeHashes(bytes32 composeHash) external view returns (bool);
    function addComposeHash(bytes32 composeHash) external;
    function removeComposeHash(bytes32 composeHash) external;
    function addDevice(bytes32 deviceId) external;
    function removeDevice(bytes32 deviceId) external;
    function setAllowAnyDevice(bool allowAnyDevice) external;
    function transferOwnership(address newOwner) external;
    function disableUpgrades() external;
}

/// @title R0RelayDelay: no quiet code change in r0's enclave relay (PHALA-relay2).
/// @notice This contract owns r0's dstack app contract. Every change that could let other code see requests waits
/// 48 hours in public first, so a user's device (which checks this contract before it sends anything) and anyone
/// watching Base can see it coming:
///  - New relay code: the owner announces its compose hash; anyone can allow it 48 hours later, not before.
///  - Removing code, removing a machine and turning off upgrades of the app contract work at once (they only take
///    trust away).
///  - Moving the app contract to a new owner, adding a machine and allowing any machine wait 48 hours (announce, then
///    carry out). A new owner of the app contract is a different contract, so devices stop trusting the relay the
///    moment it is moved, until its code is published and checked.
///  - Moving this contract to a new owner wallet waits 48 hours too.
/// Closed for good, by design:
///  - The delay is a constant (48 hours). A way to change it could only be used to shorten it; a longer delay is a new
///    contract, reached by the 48-hour owner move above.
///  - Upgrading the app contract: this contract has no way to call upgradeToAndCall. An upgrade first needs the
///    48-hour owner move, which devices see.
///  - Giving up ownership (renounce) and calling anything else on the app contract.
/// The app address is kept in storage, not as an immutable, so every copy of this contract has the same runtime code:
/// devices compare the code hash at the app contract's owner with the hash of this published source.
contract R0RelayDelay {
    uint256 public constant DELAY = 48 hours;

    IDstackApp public app;
    address public owner;

    /// Compose hash => when it was announced / when it was allowed (0: never or removed).
    mapping(bytes32 => uint64) public announcedAt;
    mapping(bytes32 => uint64) public allowedAt;
    /// Block of the announcement, so a device can fetch that one block's log to link the transaction.
    mapping(bytes32 => uint64) public announcedBlock;
    /// Compose hashes announced and not yet allowed or removed, in announcement order.
    bytes32[] internal waitingHashes;

    /// Other slow changes, keyed by keccak256 of the exact app call: when it can be carried out (0: none).
    mapping(bytes32 => uint64) public changeReadyAt;
    bytes[] internal waitingChanges;

    address public pendingOwner;
    uint64 public pendingOwnerReadyAt;

    event HashAnnounced(bytes32 indexed composeHash, uint64 readyAt, string source);
    event HashAllowed(bytes32 indexed composeHash);
    event HashRemoved(bytes32 indexed composeHash);
    event ChangeAnnounced(bytes32 indexed id, bytes data, uint64 readyAt);
    event ChangeDone(bytes32 indexed id, bytes data);
    event ChangeCancelled(bytes32 indexed id);
    event DeviceRemoved(bytes32 indexed deviceId);
    event UpgradesDisabled();
    event OwnerAnnounced(address indexed next, uint64 readyAt);
    event OwnerMoved(address indexed previous, address indexed next);

    error NotOwner();
    error NotAnnounced();
    error TooEarly(uint64 readyAt);
    error AlreadyWaiting();
    error NotAllowedCall();
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address app_, address owner_) {
        if (app_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        app = IDstackApp(app_);
        owner = owner_;
        emit OwnerMoved(address(0), owner_);
    }

    // ---- relay code ----

    /// Starts the 48 hours for new relay code. `source` names where the compose file and its diff are published.
    function announceHash(bytes32 composeHash, string calldata source) external onlyOwner {
        // waiting or allowed already: remove it first to announce it again
        if (announcedAt[composeHash] != 0) revert AlreadyWaiting();
        uint64 ready = uint64(block.timestamp + DELAY);
        announcedAt[composeHash] = uint64(block.timestamp);
        announcedBlock[composeHash] = uint64(block.number);
        waitingHashes.push(composeHash);
        emit HashAnnounced(composeHash, ready, source);
    }

    /// Anyone may allow an announced hash once its 48 hours are over.
    function allowHash(bytes32 composeHash) external {
        uint64 at = announcedAt[composeHash];
        if (at == 0 || allowedAt[composeHash] != 0) revert NotAnnounced();
        if (block.timestamp < uint256(at) + DELAY) revert TooEarly(uint64(uint256(at) + DELAY));
        allowedAt[composeHash] = uint64(block.timestamp);
        dropWaitingHash(composeHash);
        app.addComposeHash(composeHash);
        emit HashAllowed(composeHash);
    }

    /// Stops a hash at once: an announcement is cancelled, an allowed hash is removed from the app contract.
    function removeHash(bytes32 composeHash) external onlyOwner {
        announcedAt[composeHash] = 0;
        allowedAt[composeHash] = 0;
        announcedBlock[composeHash] = 0;
        dropWaitingHash(composeHash);
        if (app.allowedComposeHashes(composeHash)) app.removeComposeHash(composeHash);
        emit HashRemoved(composeHash);
    }

    /// Compose hashes that wait, with the time each can be allowed.
    function waiting() external view returns (bytes32[] memory hashes, uint64[] memory readyAt) {
        hashes = waitingHashes;
        readyAt = new uint64[](hashes.length);
        for (uint256 i; i < hashes.length; i++) readyAt[i] = uint64(uint256(announcedAt[hashes[i]]) + DELAY);
    }

    // ---- other slow changes to the app contract ----

    /// Only these app calls can be announced: moving the app contract to a new owner, adding a machine, allowing any
    /// machine. Everything else (upgrades above all) is closed.
    function slowCallAllowed(bytes calldata data) public pure returns (bool) {
        if (data.length < 4) return false;
        bytes4 s = bytes4(data[:4]);
        if (s == IDstackApp.transferOwnership.selector) return data.length == 36 && abi.decode(data[4:], (address)) != address(0);
        if (s == IDstackApp.addDevice.selector) return data.length == 36;
        if (s == IDstackApp.setAllowAnyDevice.selector) return data.length == 36;
        return false;
    }

    function announceChange(bytes calldata data) external onlyOwner {
        if (!slowCallAllowed(data)) revert NotAllowedCall();
        bytes32 id = keccak256(data);
        if (changeReadyAt[id] != 0) revert AlreadyWaiting();
        uint64 ready = uint64(block.timestamp + DELAY);
        changeReadyAt[id] = ready;
        waitingChanges.push(data);
        emit ChangeAnnounced(id, data, ready);
    }

    /// Anyone may carry out an announced change once its 48 hours are over.
    function carryOut(bytes calldata data) external {
        bytes32 id = keccak256(data);
        uint64 ready = changeReadyAt[id];
        if (ready == 0) revert NotAnnounced();
        if (block.timestamp < ready) revert TooEarly(ready);
        changeReadyAt[id] = 0;
        dropWaitingChange(id);
        (bool ok, bytes memory ret) = address(app).call(data);
        if (!ok) assembly { revert(add(ret, 32), mload(ret)) }
        emit ChangeDone(id, data);
    }

    function cancelChange(bytes calldata data) external onlyOwner {
        bytes32 id = keccak256(data);
        if (changeReadyAt[id] == 0) revert NotAnnounced();
        changeReadyAt[id] = 0;
        dropWaitingChange(id);
        emit ChangeCancelled(id);
    }

    function waitingChangeList() external view returns (bytes[] memory data, uint64[] memory readyAt) {
        data = waitingChanges;
        readyAt = new uint64[](data.length);
        for (uint256 i; i < data.length; i++) readyAt[i] = changeReadyAt[keccak256(data[i])];
    }

    // ---- at once: they only take trust away ----

    function removeDevice(bytes32 deviceId) external onlyOwner {
        app.removeDevice(deviceId);
        emit DeviceRemoved(deviceId);
    }

    function disableAppUpgrades() external onlyOwner {
        app.disableUpgrades();
        emit UpgradesDisabled();
    }

    // ---- this contract's owner wallet ----

    function announceOwner(address next) external onlyOwner {
        if (next == address(0)) revert ZeroAddress();
        pendingOwner = next;
        pendingOwnerReadyAt = uint64(block.timestamp + DELAY);
        emit OwnerAnnounced(next, pendingOwnerReadyAt);
    }

    function cancelOwner() external onlyOwner {
        pendingOwner = address(0);
        pendingOwnerReadyAt = 0;
    }

    /// The new owner takes over itself, 48 hours after the announcement (so a mistyped address cannot take over).
    function acceptOwner() external {
        if (msg.sender != pendingOwner || pendingOwner == address(0)) revert NotOwner();
        if (block.timestamp < pendingOwnerReadyAt) revert TooEarly(pendingOwnerReadyAt);
        emit OwnerMoved(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
        pendingOwnerReadyAt = 0;
    }

    // ---- internal ----

    function dropWaitingHash(bytes32 h) internal {
        uint256 n = waitingHashes.length;
        for (uint256 i; i < n; i++) {
            if (waitingHashes[i] == h) {
                for (uint256 j = i; j + 1 < n; j++) waitingHashes[j] = waitingHashes[j + 1];
                waitingHashes.pop();
                return;
            }
        }
    }

    function dropWaitingChange(bytes32 id) internal {
        uint256 n = waitingChanges.length;
        for (uint256 i; i < n; i++) {
            if (keccak256(waitingChanges[i]) == id) {
                for (uint256 j = i; j + 1 < n; j++) waitingChanges[j] = waitingChanges[j + 1];
                waitingChanges.pop();
                return;
            }
        }
    }
}
