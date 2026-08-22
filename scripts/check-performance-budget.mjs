/* global console, process */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const budget = JSON.parse(readFileSync("performance-budget.json", "utf8")).budgets;
const sizeKb = (path) => statSync(path).size / 1024;
const assetsDir = "dist/assets";

const checks = [];
if (existsSync(assetsDir)) {
  const files = readdirSync(assetsDir).map((file) => join(assetsDir, file));
  const jsKb = files.filter((file) => file.endsWith(".js")).reduce((sum, file) => sum + sizeKb(file), 0);
  const cssKb = files
    .filter((file) => file.endsWith(".css"))
    .reduce((sum, file) => sum + sizeKb(file), 0);
  const totalKb = files.reduce((sum, file) => sum + sizeKb(file), 0);
  checks.push(
    ["initial JS", jsKb, budget.maxInitialJsKb],
    ["CSS", cssKb, budget.maxCssKb],
    ["total assets", totalKb, budget.maxTotalAssetKb]
  );
} else {
  checks.push(["single-file HTML", sizeKb("dist/index.html"), budget.maxSingleFileHtmlKb]);
}

const failures = checks.filter(([, actual, max]) => actual > max);
checks.forEach(([label, actual, max]) =>
  console.log(`${label}: ${actual.toFixed(1)} KiB / ${max} KiB`)
);

if (failures.length) {
  console.error(
    `Performance budget exceeded: ${failures
      .map(([label, actual, max]) => `${label} ${actual.toFixed(1)} KiB > ${max} KiB`)
      .join(", ")}`
  );
  process.exit(1);
}
