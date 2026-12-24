/**
 * A uniform random number in [0, 1) from the platform's cryptographic generator: a drop-in for
 * Math.random wherever players must not be able to work out hidden cards from the ones they see.
 */
export function secureRandom(): number {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return ((high >>> 5) * 0x4000000 + (low >>> 6)) / 0x20000000000000; // 53 random bits
}
