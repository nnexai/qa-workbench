import "./support.ts"
import { test } from "node:test"
import { init } from "../src/local.ts"
import { names, verifyOutcomes } from "./page-api-fixture.ts"

init()
const swap = [names[1]!, names[0]!, ...names.slice(2)]

test("matching lists pass and anything unmeasured stays inconclusive", { timeout: 90000 }, (t) =>
  verifyOutcomes(t, [
    ["accepted order", { page: swap }, { order: "any" }, "pass", /Order was ignored/],
    ["page size", { page: names.slice(0, 3) }, { first: 3 }, "pass", /All 3 page entries/],
    ["slow page", { delay: 1500 }, {}, "pass", /All 4/],
    ["restyled case", { style: "strong{text-transform:uppercase}" }, { ignoreCase: true }, "pass", /All 4/],
    ["failing API", { status: 503 }, {}, "inconclusive", /HTTP 503/],
    ["partial API", { status: 206 }, {}, "inconclusive", /HTTP 206/],
    ["wrong media type", { type: "text/html" }, {}, "inconclusive", /did not return JSON/],
    ["wrong pointer", {}, { path: "/nope" }, "inconclusive", /did not contain a list/],
    ["number field", {}, { itemPath: "/stock" }, "inconclusive", /no readable text label/],
    ["empty page", { page: [] }, {}, "inconclusive", /No visible entries/],
    ["changed API", { changed: { after: 2, list: ["Later"] } }, {}, "inconclusive", /changed while the page was open/],
  ]))
