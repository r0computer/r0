// A small shopping cart: line totals, a percentage discount code, and shipping.

export const SHIPPING = 5;
export const FREE_SHIPPING_FROM = 100;

const CODES = { WELCOME10: 10, SPRING20: 20 };

export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function discount(amount, code) {
  const percent = CODES[code] ?? 0;
  return amount - percent;
}

export function shipping(amount) {
  return amount >= FREE_SHIPPING_FROM ? 0 : SHIPPING;
}

export function total(items, code) {
  const afterDiscount = discount(subtotal(items), code);
  return afterDiscount + shipping(afterDiscount);
}
