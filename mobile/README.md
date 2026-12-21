# r0 private chat: mobile wrapper (Capacitor 8, MIT)

The native app **bundles the web app's code** (`www/` → `android/app/src/main/assets/public`). It does not load it from the server. So the verifier and encryption code in an installed app cannot be swapped by the server; it changes only with an app update. The API is remote: `https://app.r0.computer/api` (set at build time via `VITE_R0_API`). The gateway allows CORS only from `https://localhost` / `capacitor://localhost` (the WebView origin).

Capacitor 8.7.1 rather than 9.x, because 9 needs Node ≥ 24 and this server runs Node 22 (the gateway uses it too).

## Build (Android, debug)

```bash
# once: JDK 21 (apt openjdk-21-jdk-headless) + Android cmdline tools in ~/Android/sdk
#   sdkmanager "platforms;android-36" "build-tools;36.0.0" "platform-tools"   (no account needed)
cd mobile
npm install --no-workspaces
./build-web.sh                 # vite build with VITE_R0_API=https://app.r0.computer/api → www/
npx cap sync android
cd android && echo "sdk.dir=$HOME/Android/sdk" > local.properties && ./gradlew assembleDebug
# → android/app/build/outputs/apk/debug/app-debug.apk  (debug-signed, sideload only)
```

App id: `computer.r0.chat`. minSdk 24, target/compile SDK 36.

## Known limits in the wrapper

- **Passkeys**: Android WebView support for WebAuthn and the PRF extension is limited. If "Use a passkey" fails, use a wallet signature or the device key. A native passkey plugin (Credential Manager) is a next step.
- **Wallet / x402 purchases**: there is no injected `window.ethereum` in the WebView. Buying credits needs WalletConnect or a deep link to a wallet app (next step). Free credits work.
- The PWA service worker is harmless here (assets are already local).
- Not tested on a device or emulator in this environment (no KVM or system image); only built and inspected (`unzip -l` shows the bundled assets).

## Steps a human must do to publish

### Google Play
1. Create a Google Play Console developer account ($25 one-time). Identity verification is needed, and for new personal accounts so is a closed test with 12+ testers for 14 days before production.
2. Create a release keystore and keep it offline: `keytool -genkeypair -v -keystore r0-release.jks -alias r0 -keyalg RSA -keysize 4096 -validity 10000`. Enrol in Play App Signing.
3. Add signing config (env vars, never committed), then `./gradlew bundleRelease` → `app-release.aab`.
4. Store listing: icon 512², feature graphic 1024×500, screenshots. Short and full description: use `docs/site-copy.md` and keep the honest limits.
5. **Data safety form**: "No data collected" is NOT accurate, because IP addresses are processed by the relay and the web server. Declare: no data shared; data encrypted in transit; messages are processed ephemerally and end-to-end encrypted to the enclave. Privacy policy URL: publish `docs/privacy-policy-draft.md` after legal review.
6. Content rating questionnaire (AI chat → user-generated content considerations). Target audience 16+.
7. If credit purchases ever unlock digital content inside the app, Google Play's billing policy may require Play Billing instead of USDC/x402. Get legal and policy review before enabling buying in the Android app. Free tier plus buying on the web is the safe path.

### Apple App Store
1. Apple Developer Program ($99/year), a Mac with Xcode.
2. `npm i @capacitor/ios@8 && npx cap add ios && npx cap open ios`. Set the team, bundle id `computer.r0.chat`, and signing.
3. App Privacy "nutrition label": same as Play's data safety (IP processed for delivery; no tracking).
4. Review risks: guideline 4.2 (minimum functionality for web wrappers; the bundled verifier and encryption help), guideline 3.1.1 (in-app purchase: crypto purchases of credits are likely to be rejected, so disable buying in the iOS build), and the AI chat content-moderation questions.
5. TestFlight → submit.

## Next steps

- Native passkey (Credential Manager / ASAuthorization) with the PRF extension for the vault key.
- WalletConnect for x402 on mobile (or web-only purchases).
- Publish the app bundle hash next to the web bundle hash (e.g. anchored onchain) so users can check that builds match the source.
