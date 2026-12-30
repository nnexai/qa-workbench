/** The app accepts less than the command line, because it answers other requests meanwhile. */
export const webLimits = { mebibytes: 2, endpoints: 40 }
export const tooLarge = (site: string) =>
  "This file is larger than " + webLimits.mebibytes + " MiB. For up to 8 MiB, run qa openapi " + site +
  " --file API.json in a terminal."
