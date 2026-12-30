import "./support.ts"
import { test } from "node:test"
import { init } from "../src/local.ts"
import { names, verifyOutcomes } from "./page-api-fixture.ts"

init()
const swap = [names[1]!, names[0]!, ...names.slice(2)]

test("a stable difference between the page and its API fails", { timeout: 90000 }, (t) =>
  verifyOutcomes(t, [
    ["changed order", { page: swap }, {}, "fail", /different order. Page entry 1/],
    ["missing entry", { page: names.slice(0, 3) }, {}, "fail", /API entry 4 is missing/],
    ["repeated entry", { page: [...names, names[0]!] }, {}, "fail", /appeared twice on the page and once/],
    ["short page", { page: names.slice(0, 2) }, { first: 3 }, "fail", /API entry 3 is missing/],
    ["emptied API", { api: { items: [] } }, {}, "fail", /The API listed 0/],
    ["case difference", { style: "strong{text-transform:uppercase}" }, {}, "fail", /AMBER LAMP/],
  ]))
