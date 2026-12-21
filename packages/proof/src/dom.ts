type Kid = Node | string | undefined | false;
export function h(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids.filter((k): k is Node | string => k !== undefined && k !== false));
  return e;
}
export const out = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
