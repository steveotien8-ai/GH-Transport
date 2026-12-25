export function invoiceAmounts(agreedPence, subtotalPence) {
  if (!Number.isSafeInteger(agreedPence) || !Number.isSafeInteger(subtotalPence) ||
      agreedPence < 0 || subtotalPence < agreedPence) {
    throw new RangeError('Invoice amounts are invalid.')
  }
  const vatPence = Math.floor((subtotalPence * 20 + 50) / 100)
  const totalPence = subtotalPence + vatPence
  if (totalPence > 2147483647) throw new RangeError('Invoice total exceeds the supported limit.')
  return {
    transportPence: agreedPence,
    finderFeePence: subtotalPence - agreedPence,
    subtotalPence,
    vatPence,
    totalPence,
  }
}
