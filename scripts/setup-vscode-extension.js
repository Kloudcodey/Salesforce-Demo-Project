"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const EXTENSION_DIR = path.resolve(__dirname, "vscode-cicd-watch");
const PKG = JSON.parse(
  fs.readFileSync(path.join(EXTENSION_DIR, "package.json"), "utf8")
);
const EXTENSION_ID = `${PKG.publisher}.${PKG.name}`;
const EXTENSION_VERSION = PKG.version;

/**
 * Compute standard IEEE 802.3 CRC32 for ZIP entries (no external deps).
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build an uncompressed (STORE) ZIP buffer from { name, data } entries.
 * @param {Array<{ name: string, data: Buffer }>} entries
 * @returns {Buffer}
 */
function createZipBuffer(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const dataBuf = entry.data;
    const sum = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(0, 8); // STORE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(sum, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralChunks.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

function buildVsixBuffer() {
  const contentTypes = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
`;

  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${PKG.name}" Version="${EXTENSION_VERSION}" Publisher="${PKG.publisher}" />
    <DisplayName>${PKG.displayName}</DisplayName>
    <Description xml:space="preserve">${PKG.description}</Description>
    <Categories>${(PKG.categories || ["Other"]).join(",")}</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" Version="1.80.0" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
`;

  return createZipBuffer([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes, "utf8") },
    { name: "extension.vsixmanifest", data: Buffer.from(manifest, "utf8") },
    {
      name: "extension/package.json",
      data: fs.readFileSync(path.join(EXTENSION_DIR, "package.json"))
    },
    {
      name: "extension/extension.js",
      data: fs.readFileSync(path.join(EXTENSION_DIR, "extension.js"))
    }
  ]);
}

/**
 * Find VS Code CLI (`code`) if installed.
 * @returns {string | null}
 */
function findCodeCli() {
  const probeCmd = process.platform === "win32" ? "where.exe" : "which";
  const probe = spawnSync(probeCmd, ["code"], {
    encoding: "utf8",
    windowsHide: true
  });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0].trim();
  }

  const candidates =
    process.platform === "win32"
      ? [
          path.join(
            process.env.LOCALAPPDATA || "",
            "Programs",
            "Microsoft VS Code",
            "bin",
            "code.cmd"
          ),
          path.join(
            process.env.ProgramFiles || "C:\\Program Files",
            "Microsoft VS Code",
            "bin",
            "code.cmd"
          )
        ]
      : [
          "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
          "/usr/local/bin/code",
          "/usr/bin/code"
        ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runCode(codeExe, args) {
  if (process.platform === "win32") {
    const quoteArg = (a) => (/\s/.test(a) ? `"${a}"` : a);
    const cmdLine = [quoteArg(codeExe), ...args.map(quoteArg)].join(" ");
    const comspec = process.env.ComSpec || "cmd.exe";
    return spawnSync(comspec, ["/d", "/s", "/c", `"${cmdLine}"`], {
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: true
    });
  }
  return spawnSync(codeExe, args, {
    encoding: "utf8"
  });
}

function main() {
  if (process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true") {
    return;
  }

  const force = process.argv.includes("--force");
  const codeExe = findCodeCli();
  if (!codeExe) {
    return;
  }

  if (!force) {
    const listRes = runCode(codeExe, ["--list-extensions", "--show-versions"]);
    if (
      listRes.status === 0 &&
      listRes.stdout
        .split(/\r?\n/)
        .some(
          (line) =>
            line.trim().toLowerCase() ===
            `${EXTENSION_ID}@${EXTENSION_VERSION}`.toLowerCase()
        )
    ) {
      return;
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "demoproject-vsix-"));
  const vsixPath = path.join(tmpDir, `${PKG.name}-${EXTENSION_VERSION}.vsix`);

  try {
    fs.writeFileSync(vsixPath, buildVsixBuffer());
    const installRes = runCode(codeExe, [
      "--install-extension",
      vsixPath,
      "--force"
    ]);
    if (installRes.status === 0) {
      console.log(
        `VS Code: Installed ${EXTENSION_ID}@${EXTENSION_VERSION} (reload VS Code once if it was already open).`
      );
    } else {
      console.warn(
        `Warning: Could not install ${EXTENSION_ID} VS Code extension.`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
