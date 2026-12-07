"use strict";

const fs = require("node:fs");
const { resolve } = require("node:path");
const { fileURLToPath } = require("node:url");
const { syncBuiltinESMExports } = require("node:module");
const { isMainThread } = require("node:worker_threads");

const policy = require("./policy.json");
if (policy.nodeOptions === null) {
  delete process.env.NODE_OPTIONS;
} else {
  process.env.NODE_OPTIONS = policy.nodeOptions;
}

const nativeSkill = /(?:^|\/)(?:\.cursor\/(?:skills|skills-cursor|cloud-skills|plugins)|\.claude\/(?:skills|plugins)|\.(?:agents|codex|grok)\/skills)\/(?:[^/]+\/)*SKILL\.md$/i;
const originalRealpath = fs.realpathSync.native;

function asPath(value) {
  if (value instanceof URL) return value.protocol === "file:" ? fileURLToPath(value) : null;
  if (Buffer.isBuffer(value)) return value.toString();
  return typeof value === "string" ? value : null;
}

const selected = new Set(policy.skills.map((file) => resolve(file)));

function hidden(value) {
  const file = asPath(value);
  if (file === null) return false;
  const absolute = resolve(file);
  if (!nativeSkill.test(absolute.replaceAll("\\", "/")) || selected.has(absolute)) return false;
  try {
    // Ataraxia exposes selected skills through symlinks in the isolated HOME.
    return !selected.has(originalRealpath(absolute));
  } catch {
    return true;
  }
}

// Only discovery is narrowed: a skill file that is listed nowhere is never found by the CLI, and
// the agent can still read and edit it by path like any other file of the project.
function visibleEntries(dir, entries) {
  const root = asPath(dir);
  if (root === null) return entries;
  return entries.filter((entry) => {
    const name = asPath(entry.name ?? entry);
    return name === null || !hidden(resolve(entry.parentPath ?? root, name));
  });
}

const readdir = fs.readdir;
const readdirSync = fs.readdirSync;
const readdirPromise = fs.promises.readdir;

fs.readdirSync = function (dir, ...args) {
  return visibleEntries(dir, readdirSync.call(this, dir, ...args));
};

fs.readdir = function (dir, ...args) {
  const callback = args.at(-1);
  if (typeof callback === "function") {
    args[args.length - 1] = (error, entries) => {
      if (error) callback(error);
      else callback(null, visibleEntries(dir, entries));
    };
  }
  return readdir.call(this, dir, ...args);
};

fs.promises.readdir = async function (dir, ...args) {
  return visibleEntries(dir, await readdirPromise.call(this, dir, ...args));
};

syncBuiltinESMExports();
if (isMainThread) fs.writeFileSync(resolve(__dirname, "ready"), "ready");
