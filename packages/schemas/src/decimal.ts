/** 10進数のまま計算する。0.1 + 0.2 のような2進数の誤差を、請求書の差額として示さない。 */
export interface Decimal {
  /** 小数点を除いた数字。値は digits ÷ 10のscale乗。 */
  digits: bigint
  scale: number
}

export function decimal(value: number): Decimal {
  const [mantissa = "", exponent = "0"] = String(value).split("e")
  const [whole = "", fraction = ""] = mantissa.split(".")
  const scale = fraction.length - Number(exponent)
  const digits = BigInt(whole + fraction)
  return scale < 0 ? { digits: digits * 10n ** BigInt(-scale), scale: 0 } : { digits, scale }
}

export function add(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale)
  const digits =
    a.digits * 10n ** BigInt(scale - a.scale) + b.digits * 10n ** BigInt(scale - b.scale)
  return { digits, scale }
}

export function multiply(a: Decimal, b: Decimal): Decimal {
  return { digits: a.digits * b.digits, scale: a.scale + b.scale }
}

export function toNumber({ digits, scale }: Decimal): number {
  return Number(`${digits}e-${scale}`)
}

/** 絶対値が1以上かどうか。 */
export function reachesOne({ digits, scale }: Decimal): boolean {
  return (digits < 0n ? -digits : digits) >= 10n ** BigInt(scale)
}
