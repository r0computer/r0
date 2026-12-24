import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subtotal, total } from '../src/cart.mjs';

const items = [
  { name: 'lamp', price: 120, qty: 1 },
  { name: 'bulb', price: 10, qty: 8 },
];

test('subtotal adds price times quantity', () => {
  assert.equal(subtotal(items), 200);
});

test('a 20% code takes 20% off', () => {
  assert.equal(total(items, 'SPRING20'), 160);
});

test('small orders pay shipping', () => {
  assert.equal(total([{ name: 'bulb', price: 10, qty: 2 }]), 25);
});
