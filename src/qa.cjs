// Synchronous browser actions for a short Node script running in the isolated workspace.
const fs = require("node:fs")
const read = Number(process.env.QA_READ)
const write = Number(process.env.QA_WRITE)
delete process.env.QA_READ
delete process.env.QA_WRITE

function action(op, args = {}) {
  const request = Buffer.from(JSON.stringify({ op, ...args }) + "\n")
  for (let offset = 0; offset < request.length;) {
    offset += fs.writeSync(write, request, offset, request.length - offset)
  }
  const chunks = []
  while (true) {
    const chunk = Buffer.alloc(16384)
    const length = fs.readSync(read, chunk)
    if (!length) throw new Error("Missing browser result.")
    chunks.push(chunk.subarray(0, length))
    if (chunk[length - 1] === 10) break
  }
  const result = JSON.parse(Buffer.concat(chunks).toString())
  if (result.error) throw new Error(result.error)
  return result.value
}
module.exports = new Proxy(
  { action },
  { get: (target, name) => (name === "action" ? action : (args) => action(name, args)) },
)
