"use strict";

// Only the packaged entry gets the fixture clock, credential reader and transport.
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const entry = require.resolve(require("./package.json").sandboxEntry);
const fromEntry = createRequire(entry);
const date = (day, hour, minute = 0, second = 0) => new Date(2026, 10, day, hour, minute, second);
const now = +date(27, 14, 22, 30);
const dates = [date(28, 16), date(30, 18), date(30, 18), new Date(2026, 11, 7, 12)];
const responses = {
  "/backend-api/wham/usage": {
    rate_limit: { primary_window: { used_percent: 73, limit_window_seconds: 604800, reset_at: +date(28, 17, 59) / 1000 } },
    rate_limit_reset_credits: { available_count: dates.length },
  },
  "/backend-api/wham/rate-limit-reset-credits": {
    credits: dates.map(at => ({ status: "available", expires_at: at.toISOString() })),
  },
};

function request({ path }, respond) {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.end = () => {
    if (!Object.hasOwn(responses, path)) throw new Error(`No sandbox response for ${path}`);
    const res = Readable.from([JSON.stringify(responses[path])]);
    res.statusCode = 200;
    res.headers = {};
    respond(res);
  };
  return req;
}

const fixtures = {
  fs: { readFileSync: () => '{"access_token":"fixture","accessToken":"fixture"}' },
  https: { request },
  vscode: require("vscode"),
};
const load = id => fixtures[id.replace(/^node:/, "")] ?? fromEntry(id);
const start = vm.compileFunction(fs.readFileSync(entry, "utf8"), ["require", "module", "exports", "Date", "__filename", "__dirname"], { filename: entry });
start(load, module, module.exports, class extends Date { static now() { return now; } }, entry, require("node:path").dirname(entry));
