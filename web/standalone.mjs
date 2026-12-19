// Inline the production bundle for a portable, offline-only walkthrough.
import { readFileSync, writeFileSync } from "node:fs";
const asset = (name) => readFileSync("dist/" + name, "utf8");
let page = asset("index.html");
const js = page.match(/<script [^>]*src="\/([^"]+)"><\/script>/);
const css = page.match(/<link rel="stylesheet" [^>]*href="\/([^"]+)">/);
if (!js || !css) throw Error("Expected a single JS and CSS bundle");
page = page
  .replace('<html lang="en">', '<html lang="en" data-simulation>')
  .replace("Relay · Job operations", "Relay · Worker recovery")
  .replace(js[0], "")
  .replace(css[0], () => "<style>" + asset(css[1]) + "</style>")
  .replace(
    "</body>",
    () =>
      '<script type="module">' +
      asset(js[1]).replaceAll("</script", "<\\/script") +
      "</script></body>",
  );
writeFileSync("dist/Relay-Simulation.html", page);
