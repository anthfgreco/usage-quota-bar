#!/usr/bin/env bash
# Package without installing npm dependencies. Requires Node, bash and zip.
set -euo pipefail
cd "$(dirname "$0")"
stage=$(mktemp -d ./.vsix-build.XXXXXX)
trap 'rm -r -- "$stage"' EXIT

out=$(node - "$stage" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const pkg = require("./package.json");
const stage = process.argv[2];
const target = path.join(stage, "extension");
fs.mkdirSync(target);
const names = { "README.md": "readme.md", LICENSE: "LICENSE.txt" };
for (const file of ["package.json", ...pkg.files]) {
  fs.cpSync(file, path.join(target, names[file] || file), { recursive: true });
}

function xml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

fs.writeFileSync(path.join(stage, "extension.vsixmanifest"), `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}"/>
    <DisplayName>${xml(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description)}</Description>
    <Tags>${xml(pkg.keywords.join(","))}</Tags>
    <Categories>${xml(pkg.categories.join(","))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${xml(pkg.extensionKind.join(","))}"/>
    </Properties>
    <License>extension/LICENSE.txt</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/readme.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
  </Assets>
</PackageManifest>`);
console.log(`${pkg.name}-${pkg.version}.vsix`);
NODE
)

cat > "$stage/[Content_Types].xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".txt" ContentType="text/plain"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
XML

( cd "$stage" && zip -qrX release.zip "[Content_Types].xml" extension.vsixmanifest extension )
mv -f -- "$stage/release.zip" "$out"
echo "Built $out"
