import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root, readProject } from "./project.mjs";
import { validate } from "./validate.mjs";

export function setVersion(next, base = root) {
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(next) || next.split(".").some((n) => Number(n) > 65535)) {
        throw new Error("Use three integers, for example npm run sv -- 2.0.1");
    }

    const project = readProject(base);
    const { version, manifest } = validate(project);
    if (version === next) return false;

    const numbers = next.split(".").map(Number);
    const oldText = project.files.get("manifest.json").toString("utf8");
    manifest.header.name = "§l§dLilys Tpa Warps & Homes §4v" + next;
    for (const item of [manifest.header, ...manifest.modules]) item.version = numbers;
    // Preserve existing manifest layout, including line endings and dependency versions.
    const text = oldText
        .replace("§l§dLilys Tpa Warps & Homes §4v" + version, manifest.header.name)
        .replace(/("version"\s*:\s*\[\s*)\d+(\s*,\s*)\d+(\s*,\s*)\d+(?=\s*\])/g, (_, prefix, a, b) => {
            return prefix + numbers[0] + a + numbers[1] + b + numbers[2];
        });
    if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(manifest)) throw new Error("Unexpected manifest layout. No files updated.");

    const main = project.files.get("scripts/main.js").toString("utf8");
    const marker = " v" + version + "§r> ";
    if (main.split(marker).length !== 2) throw new Error("Cannot identify the version in the welcome message. No files updated.");

    const updatedMain = main.replace(marker, " v" + next + "§r> ");
    project.files.set("scripts/main.js", Buffer.from(updatedMain));
    project.files.set("manifest.json", Buffer.from(text));
    for (const metadata of [project.pkg, project.lock, project.lock.packages[""]]) metadata.version = next;
    validate(project);
    const updates = new Map([
        ["addon/bp/manifest.json", text],
        ["addon/bp/scripts/main.js", updatedMain],
        ["package.json", JSON.stringify(project.pkg, null, 4) + "\n"],
        ["package-lock.json", JSON.stringify(project.lock, null, 4) + "\n"],
    ]);
    const originals = new Map();
    try {
        for (const [name, data] of updates) {
            const path = join(base, name);
            originals.set(path, readFileSync(path));
            writeFileSync(path, data);
        }
    } catch (error) {
        for (const [path, data] of Array.from(originals).reverse()) writeFileSync(path, data);
        throw error;
    }

    return true;
}
if (import.meta.main) {
    const next = process.argv[2];
    console.log(setVersion(next) ? "Updated version to " + next : "Already at " + next);
}
