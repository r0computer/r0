# r0: site copy (for r0.computer, not applied; /var/www/r0 is not touched)

## Hero

**Private AI you can verify.**
Your browser checks the AI's sealed enclave before you type, then encrypts every message to it. We can't read your chats, and you don't have to take our word for it.

[Open the app →](https://app.r0.computer)  ·  No account. History stays on your device.

Small print under the button: _Open models only (Qwen, GLM, DeepSeek). Pay per message in USDC, with free messages daily._

## How it works

1. **Verify.** Before anything is sent, your browser fetches a fresh hardware attestation from the model's enclave (Intel TDX + NVIDIA confidential GPUs). It checks Intel's and NVIDIA's signatures, checks that the enclave is not in debug mode, replays the boot measurements, and checks that the encryption key belongs to that enclave. The badge turns to **Verified: running in a sealed enclave**. Tap it to see every check.
2. **Encrypt.** Your message is encrypted to the enclave's key in your browser. It travels through an IP-hiding relay (Oblivious HTTP), so the part of r0 that handles your request never sees your IP address.
3. **Answer.** Only the enclave can decrypt. The answer streams back encrypted, chunk by chunk, and each answer is signed by the enclave.
4. **Keep nothing.** History is encrypted on your device with your passkey or wallet. Disappearing chats delete themselves.
5. **Pay privately.** Credits are blind-signed tokens: we can check a token is valid, but not which purchase it came from.

## Who can see what

| | Your message | Your IP |
|---|---|---|
| You | ✔ | ✔ |
| r0 relay | ✘ (encrypted) | ✔ |
| r0 gateway | ✘ (encrypted) | ✘ |
| AI provider outside the enclave | ✘ (encrypted) | ✘ |
| Model inside the enclave | ✔ | ✘ |

_Today the relay and gateway are both run by r0. We plan to move the relay to an independent operator._

## FAQ

**Can r0 read my chats?**
Not in normal mode: messages are encrypted to the enclave's key before they leave your browser. In **demo mode** (shown on every screen) a simulator on our server answers, and it could read them. Don't send private things in demo mode.

**What is an enclave, and why trust it?**
A section of a server, sealed by the CPU and GPU, whose memory the server's owner can't read. The chip signs a report of exactly what software is running inside. Your browser checks that report. You are still trusting Intel, NVIDIA, and the enclave software itself to have no bugs. In 2026 a bug in enclave AI software was exploited elsewhere, so we show this limit openly.

**Do I need an account?**
No. No email, no password. Optionally protect your history with a passkey or a wallet signature.

**Where is my history?**
On your device, encrypted (and, with optional sync, as ciphertext r0 cannot read). Clearing site data or "Delete all" erases it. Back it up as a file encrypted with your passphrase to keep a copy or move it to another device.

**How much does it cost?**
A message costs 1–3 credits depending on the model (1 credit = $0.001), so roughly $0.001–$0.003. You get free credits each day. Buy more with USDC via x402. Currently on the Base Sepolia **testnet**, so no real money is involved yet.

**Can you tell what I paid for and what I asked?**
No. Credits are blind-signed (Privacy Pass): the token you spend can't be matched to the payment that bought it.

**Can I chat with documents?**
Yes. PDFs and text files (up to 1 MB) are read in your browser and sent encrypted to the enclave like any other message.

**What are answer receipts?**
Each answer can carry a receipt signed by r0 and by the enclave. It is anchored onchain in batches (only hashes, never content). Anyone can check a receipt at app.r0.computer/#/verify.

**Why only open models?**
Closed models (GPT, Claude, Gemini, Grok) don't run in enclaves you can verify. We don't offer them, so there's no "private" label we'd have to stretch.

**Is it open source?**
The app, gateway and contracts are built only on MIT/Apache/BSD components. Source publication is planned.
