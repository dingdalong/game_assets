import { describe, expect, it } from 'vitest'
import { formatUsd } from '../format'

describe('src/lib/format — formatUsd edge cases', () => {
  it('formats zero, sub-cent, standard, invalid, and fixed-precision amounts cleanly', () => {
    expect(formatUsd(0)).toBe('$0.00')
    expect(formatUsd(null)).toBe('$0.00')
    expect(formatUsd(undefined)).toBe('$0.00')
    expect(formatUsd(Number.NaN)).toBe('$0.00')

    expect(formatUsd(0.0001)).toBe('$0.0001')
    expect(formatUsd(0.0024)).toBe('$0.0024')
    expect(formatUsd(0.01)).toBe('$0.01')
    expect(formatUsd(12.345)).toBe('$12.35')

    // Fixed 4-decimal formatting used in BillingDialog itemized tables
    expect(
      formatUsd(0.0336, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
    ).toBe('$0.0336')
    expect(
      formatUsd(0.05, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
    ).toBe('$0.0500')
    expect(
      formatUsd(0.000044, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
    ).toBe('$0.0000')
  })
})
