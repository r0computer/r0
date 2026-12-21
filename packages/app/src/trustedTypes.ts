// Trusted Types: the page's CSP requires them. The only policy is this default one, and it allows nothing but
// script URLs on this origin (module chunks and workers: PDF reader, voice). Writing HTML or script text is refused,
// so no code (ours or a dependency's) can inject markup or eval strings into the page.
const tt = (globalThis as any).trustedTypes;
if (tt?.createPolicy && !tt.defaultPolicy) {
  tt.createPolicy('default', {
    createHTML: () => { throw new TypeError('r0: writing HTML is not allowed'); },
    createScript: () => { throw new TypeError('r0: script strings are not allowed'); },
    createScriptURL: (u: string) => {
      const url = new URL(u, location.href);
      if (url.origin === location.origin || url.protocol === 'blob:' && u.startsWith('blob:' + location.origin)) return u;
      throw new TypeError('r0: script URL from another origin refused');
    },
  });
}
export {};
