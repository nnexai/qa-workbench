// Preloaded in the backend child only. The planner hardcodes 0.0.0.0 and
// treats PORT=0 as the default port. Keep every HTTP listener on loopback.
import { Server } from "node:http"

const listen = Server.prototype.listen
Server.prototype.listen = function (options, ...args) {
  this.once("listening", () => process.send(this.address()))
  return listen.call(this, { ...options, host: "127.0.0.1", port: 0 }, ...args)
}
process.once("disconnect", () => process.exit())
