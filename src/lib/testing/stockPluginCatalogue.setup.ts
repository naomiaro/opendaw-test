// Vitest setup: installs the stock plugins' catalogue, as SdkAssets.install() does in a page (PluginPackages.serve
// reads the served catalogue.json). Every stock device is a plugin whose box is a schema box; without the
// catalogue its factory fails with "no schema for '<Name>DeviceBox'". Read from the installed package, so the tests
// run on the same schemas the pages serve.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PluginCatalogue } from "@opendaw/studio-adapters";

if (!PluginCatalogue.isInstalled()) {
  const path = resolve(__dirname, "../../../node_modules/@opendaw/stock-plugins/dist/plugins/catalogue.json");
  PluginCatalogue.install(JSON.parse(readFileSync(path, "utf-8")));
}
