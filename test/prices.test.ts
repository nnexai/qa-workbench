import { test } from "node:test"
import assert from "node:assert/strict"
import { Prices, readPrice, sumPrices } from "../src/prices.ts"

test("adding visible prices uses exact decimal arithmetic and refuses unmeasurable lines", () => {
  assert.equal(sumPrices(["0.30 EUR", "€0.10", "€0.20"]).status, "pass")
  assert.equal(sumPrices(["$82.00", "$40", "$41.99"]).status, "fail")
  assert.equal(sumPrices(["€15,120.30", "€15.000,25", "€120.05"]).sumProof.sum, "15120.30")
  assert.equal(sumPrices(["£5.10", "£5.10"]).status, "pass")
  assert.throws(() => sumPrices(["$5", "USD 5.00"]), /currencies/)
  for (const values of [["$4"], ["$4", "4"], ["$4", "from $4"], ["$4", "$4", "free"], Array(102).fill("$1")])
    assert.throws(() => sumPrices(values), /line/)
})

test("prices use exact decimal comparisons and require one unambiguous amount", () => {
  for (const text of ["EUR 1,200.40", "1.200,40 €", "1\u202f200,4 EUR", "€1’200.40", "€1200.40"])
    assert.equal(readPrice(text)?.value, 120040n, text)
  assert.equal(readPrice("£0")?.value, 0n)
  assert.equal(readPrice("0,01 €")?.value, 1n)
  assert.equal(readPrice("USD 99999999999999999.91")?.value, 9999999999999999991n)
  for (const text of [
    "",
    "12",
    "From €3",
    "€5 €6",
    "€5–6",
    "€2 + tax",
    "€-3",
    "12,34,567.99 EUR",
    "€2,300",
    "€1.200.99",
    "$3.004",
    "REF 48",
    "USD 1 2.50",
    "€1.250,200",
  ]) {
    assert.equal(readPrice(text), undefined, text)
  }
})

test("a named reference compares both amount and currency without including the reference value", () => {
  const prices = new Prices()
  const field = "published"
  const read = (display: string, value: string) =>
    prices.check({ id: "amount", state: "price" }, display, { field, value })
  const same = read("1.234,56 €", "EUR 1,234.56")
  assert(same.ok)
  assert.deepEqual(same.priceProof?.reference, { field, relation: "equal" })
  const other = read("1.234,56 €", "EUR 1,244.50")
  assert.equal(other.ok, false)
  assert.equal(other.priceProof?.reference?.relation, "lower")
  assert(!JSON.stringify(other).includes("244"))
  assert.equal(read("€2.40", "$2.40").priceProof?.reference?.relation, "different-currency")
  assert.throws(() => read("€2.40", "no amount"), /reference field/)
})

test("cross-checkpoint amounts are scoped to one browser and never compared across currencies", () => {
  const prices = new Prices()
  const sale = { id: "sale", state: "lower-price", against: "regular" } as const
  assert.throws(() => prices.check(sale, "€4"), /earlier price/)
  assert.throws(
    () => prices.check({ id: "regular", state: "price", against: "regular" }, "€4"),
    /price alone/,
  )
  assert.throws(() => prices.check({ id: "regular", state: "price", currency: "ABC" }, "€4"), /currency/)
  assert.throws(() => prices.check({ id: "regular", state: "price" }, "€4 €5"), /one visible price/)
  assert.equal(prices.check({ id: "both", state: "price", strictTarget: true }, "€4 €5").ok, false)
  assert.equal(prices.check({ id: "regular", state: "price", currency: "EUR" }, "6.10 €").ok, true)
  assert.equal(prices.check(sale, "EUR 6.09").ok, true)
  assert.equal(prices.check({ ...sale, id: "not-lower" }, "€6.10").ok, false)
  assert.equal(prices.check({ ...sale, id: "higher", state: "higher-price" }, "6,11 €").ok, true)
  const restored = { id: "back", state: "same-price", against: "regular" } as const
  assert.equal(prices.check(restored, "€6,1").ok, true)
  assert.equal(prices.check({ ...restored, id: "changed" }, "€6,09").ok, false)
  const other = prices.check({ ...sale, id: "other" }, "5.00 USD")
  assert.equal(other.ok, false)
  assert.equal(other.detail, "The currency changed from 6.10 € to 5.00 USD.")
  assert.deepEqual(other.priceProof, {
    currency: "USD",
    amount: "5.00",
    comparison: { against: "regular", currency: "EUR", amount: "6.10", relation: "different-currency" },
  })
  assert.equal(prices.check({ id: "wrong", state: "price", currency: "USD" }, "€8").ok, false)
  assert.equal(prices.check({ id: "symbol", state: "price", currency: "USD" }, "$8").ok, false)
  assert.throws(() => new Prices().check(sale, "€5"), /earlier price/)
})
