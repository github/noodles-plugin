#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const manifestPaths = [
    "plugin.json",
    ".claude-plugin/plugin.json",
    ".github/plugin/marketplace.json",
    ".claude-plugin/marketplace.json",
    "com.github.copilot/extensions/noodle-doc/manifest.json",
];

async function readJSON(root, path) {
    return JSON.parse(await readFile(resolve(root, path), "utf8"));
}

function manifestVersion(path, manifest) {
    if (path.endsWith("marketplace.json")) {
        if (!Array.isArray(manifest.plugins) || manifest.plugins.length !== 1) {
            throw new Error(`${path} must contain exactly one plugin`);
        }
        return manifest.plugins[0].version;
    }
    return manifest.version;
}

function setManifestVersion(path, manifest, version) {
    if (path.endsWith("marketplace.json")) {
        manifest.plugins[0].version = version;
    } else {
        manifest.version = version;
    }
}

function validateVersion(version) {
    if (!versionPattern.test(version)) {
        throw new Error(`version ${JSON.stringify(version)} must be MAJOR.MINOR.PATCH`);
    }
}

export async function currentPluginVersion(root = ".") {
    const manifest = await readJSON(root, "plugin.json");
    validateVersion(manifest.version);
    return manifest.version;
}

export async function checkPluginVersions(root = ".") {
    const expected = await currentPluginVersion(root);
    for (const path of manifestPaths) {
        const manifest = await readJSON(root, path);
        const actual = manifestVersion(path, manifest);
        validateVersion(actual);
        if (actual !== expected) {
            throw new Error(`${path} version ${JSON.stringify(actual)} does not match ${JSON.stringify(expected)}`);
        }
    }
    return expected;
}

export async function setPluginVersion(version, root = ".") {
    validateVersion(version);
    const manifests = await Promise.all(manifestPaths.map(async (path) => [path, await readJSON(root, path)]));
    for (const [path, manifest] of manifests) {
        manifestVersion(path, manifest);
        setManifestVersion(path, manifest, version);
    }
    await Promise.all(manifests.map(([path, manifest]) =>
        writeFile(resolve(root, path), `${JSON.stringify(manifest, null, 2)}\n`)));
    await checkPluginVersions(root);
}

async function main(args) {
    if (args.length === 1 && args[0] === "--check") {
        await checkPluginVersions();
        return;
    }
    if (args.length === 1 && args[0] === "--print") {
        process.stdout.write(`${await checkPluginVersions()}\n`);
        return;
    }
    if (args.length === 2 && args[0] === "--set-version") {
        await setPluginVersion(args[1]);
        return;
    }
    throw new Error("use --check, --print, or --set-version MAJOR.MINOR.PATCH");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main(process.argv.slice(2)).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
