const { readFileSync } = require("node:fs");
const { parse } = require("yaml");
const brand = require("./config/brand.json");
const config = parse(readFileSync(require.resolve("./electron-builder.yml"), "utf8"));
const productName = brand.displayName.trim() || brand.name;
const artifactName = (brand.desktop.installerName || brand.name) + "-${version}-${arch}.${ext}";

module.exports = {
  ...config,
  appId: brand.desktop.appId,
  productName,
  copyright: brand.copyright,
  extraMetadata: { productName, description: brand.description, ...(brand.company && { author: brand.company }) },
  win: { ...config.win, executableName: brand.desktop.executableName || brand.name, artifactName },
  dmg: { ...config.dmg, artifactName },
};
