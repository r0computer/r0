// NIGHT-1al: r0 inside a social or chat app's own browser is named, with the way out; normal browsers, an installed r0
// and wallet browsers are left alone.
import { describe, expect, it } from 'vitest';
import { inAppBrowser } from '../src/lib/inAppBrowser.ts';
import { chromeIntent, inAppText } from '../src/lib/inAppText.ts';
import { homeTipFor } from '../src/lib/keepStorage.ts';

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const AND = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.53 Mobile Safari/537.36';
const UA = {
  safari: `${IOS} Version/17.5 Mobile/15E148 Safari/604.1`,
  criOS: `${IOS} CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1`,
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  desktop: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  igIos: `${IOS} Mobile/15E148 Instagram 334.0.4.32.98 (iPhone15,2; iOS 17_5; en_US; en; scale=3.00; 1179x2556; 613404237)`,
  igAndroid: `${AND} Instagram 331.0.0.37.90 Android (34/14; 420dpi; 1080x2400; Google; Pixel 8; shiba; shiba; en_US; 601420827)`,
  fbIos: `${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.108;FBBV/620010373;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]`,
  fbAndroid: `${AND} [FB_IAB/FB4A;FBAV/470.0.0.43.108;]`,
  messenger: `${IOS} Mobile/15E148 [FBAN/MessengerForiOS;FBAV/460.0.0.44.109;FBBV/1]`,
  tiktok: `${IOS} Mobile/15E148 musical_ly_34.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US`,
  linkedin: `${IOS} Mobile/15E148 [LinkedInApp]/9.29.2`,
  wechat: `${IOS} Mobile/15E148 MicroMessenger/8.0.49(0x18003129) NetType/WIFI Language/en`,
  iosWebView: `${IOS} Mobile/15E148`,
  androidWebView: AND,
  metamask: `${AND} MetaMaskMobile`,
};

describe('inAppBrowser', () => {
  it('names the app', () => {
    expect(inAppBrowser(UA.igIos, false)).toEqual({ app: 'Instagram', android: false });
    expect(inAppBrowser(UA.igAndroid, false)).toEqual({ app: 'Instagram', android: true });
    expect(inAppBrowser(UA.fbIos, false)?.app).toBe('Facebook');
    expect(inAppBrowser(UA.fbAndroid, false)?.app).toBe('Facebook');
    expect(inAppBrowser(UA.messenger, false)?.app).toBe('Messenger');
    expect(inAppBrowser(UA.tiktok, false)?.app).toBe('TikTok');
    expect(inAppBrowser(UA.linkedin, false)?.app).toBe('LinkedIn');
    expect(inAppBrowser(UA.wechat, false)?.app).toBe('WeChat');
    expect(inAppBrowser(`${IOS} Mobile/15E148 Twitter for iPhone/10.80`, false)?.app).toBe('X');
  });
  it('an unnamed app view is still caught', () => {
    expect(inAppBrowser(UA.iosWebView, false)).toEqual({ app: 'this app', android: false });
    expect(inAppBrowser(UA.androidWebView, false)).toEqual({ app: 'this app', android: true });
  });
  it('leaves real browsers, desktop, an installed r0 and wallet browsers alone', () => {
    for (const ua of [UA.safari, UA.criOS, UA.chromeAndroid, UA.desktop]) expect(inAppBrowser(ua, false)).toBeUndefined();
    expect(inAppBrowser(UA.iosWebView, true)).toBeUndefined(); // Home Screen r0 has no "Safari/" either
    expect(inAppBrowser(UA.metamask, false)).toBeUndefined();
    expect(inAppBrowser(UA.androidWebView, false, true)).toBeUndefined(); // a wallet handed the page its provider
  });
  it('says what is at risk and the way out, per platform', () => {
    const ios = inAppText({ app: 'Instagram', android: false });
    expect(ios).toMatch(/inside Instagram's own browser/);
    expect(ios).toMatch(/chats and credits/);
    expect(ios).toMatch(/open r0 in Safari/);
    expect(inAppText({ app: 'this app', android: true })).toMatch(/inside an app's own browser.*open r0 in Chrome/);
  });
  it('Chrome intent keeps the address and falls back to it', () => {
    const i = chromeIntent('https://app.r0.computer/')!;
    expect(i.startsWith('intent://app.r0.computer/#Intent;scheme=https;package=com.android.chrome;')).toBe(true);
    expect(i).toContain(`S.browser_fallback_url=${encodeURIComponent('https://app.r0.computer/')};end`);
    expect(chromeIntent('http://127.0.0.1:14173/')).toMatch(/^intent:\/\/127\.0\.0\.1:14173\/#Intent;scheme=http;/);
    expect(chromeIntent('javascript:alert(1)')).toBeUndefined();
    expect(chromeIntent('not a url')).toBeUndefined();
  });
  it('the Home Screen tip and the in-app note never both apply in Instagram on an iPhone', () => {
    // homeTipFor alone would say iPhone (it cannot tell an app's view from Safari); App.tsx drops it when inAppBrowser hits.
    expect(inAppBrowser(UA.igIos, false)).toBeDefined();
    expect(homeTipFor(UA.safari, false, 5)).toBe('iPhone');
  });
});
