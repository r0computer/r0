// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {R0AttestationRegistry} from "../src/R0AttestationRegistry.sol";
import {R0ReceiptAnchor} from "../src/R0ReceiptAnchor.sol";

/// Deploys the registry (wired to Automata DCAP v1.1 on Base Sepolia) and the receipt anchor.
contract Deploy is Script {
    address constant AUTOMATA_DCAP_BASE_SEPOLIA = 0xaDdeC7e85c2182202b66E331f2a4A0bBB2cEEa1F;

    function run() external {
        require(block.chainid == 84532, "Base Sepolia (84532) only");
        vm.startBroadcast();
        R0AttestationRegistry reg = new R0AttestationRegistry(AUTOMATA_DCAP_BASE_SEPOLIA);
        R0ReceiptAnchor anc = new R0ReceiptAnchor();
        vm.stopBroadcast();
        console.log("registry", address(reg));
        console.log("anchor", address(anc));
    }
}
