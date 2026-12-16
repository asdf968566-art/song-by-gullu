// The customer's cart: product id → packs, kept on the phone until the order is placed.
import { useEffect, useState } from 'preact/hooks';

const KEY = 'mo-cart';
let cart = new Map<number, number>(load());
const listeners = new Set<() => void>();

function load(): [number, number][] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && x.length === 2) : [];
  } catch {
    return [];
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify([...cart.entries()]));
  } catch {
    /* full */
  }
  listeners.forEach((l) => l());
}

export function setQty(id: number, qty: number) {
  if (qty <= 0) cart.delete(id);
  else cart.set(id, qty);
  save();
}

export function addToCart(id: number, qty: number) {
  setQty(id, (cart.get(id) ?? 0) + qty);
}

export function clearCart() {
  cart = new Map();
  save();
}

export function cartItems(): [number, number][] {
  return [...cart.entries()];
}

export function useCart() {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return { cart, count: cart.size, qty: (id: number) => cart.get(id) ?? 0 };
}
