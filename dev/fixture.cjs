"use strict";

// Only the packaged entry gets the fixture clock, credential reader and transport.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");

const entry = require.resolve(require("./package.json").sandboxEntry);
const fromEntry = createRequire(entry);

const nov = (day, hour, minute = 0, second = 0) => new Date(2026, 10, day, hour, minute, second);
const now = nov(27, 14, 22, 30).getTime();
const creditExpiries = [nov(28, 16), nov(30, 18), nov(30, 18), new Date(2026, 11, 7, 12)];

const responses = {
  "/backend-api/wham/usage": {
    rate_limit: {
      primary_window: {
        used_percent: 73,
        limit_window_seconds: 604800,
        reset_at: nov(28, 17, 59).getTime() / 1000,
      },
    },
    rate_limit_reset_credits: { available_count: creditExpiries.length },
  },
  "/backend-api/wham/rate-limit-reset-credits": {
    credits: creditExpiries.map((at) => ({ status: "available", expires_at: at.toISOString() })),
  },
};

const antigravityUsage = {
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.66,
              reset_time: nov(30, 18, 0).toISOString(),
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.84,
              reset_time: nov(27, 17, 15).toISOString(),
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
            },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
};

function request({ path: pathname }, respond) {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.end = () => {
    if (!Object.hasOwn(responses, pathname)) throw new Error(`No sandbox response for ${pathname}`);
    const res = Readable.from([JSON.stringify(responses[pathname])]);
    res.statusCode = 200;
    res.headers = {};
    respond(res);
  };
  return req;
}

function execFile(program, args, optionsOrCb, maybeCb) {
  const cb = typeof optionsOrCb === "function" ? optionsOrCb : maybeCb;
  if (args?.[0] === "usage" && args?.[1] === "--json") {
    return cb(null, JSON.stringify(antigravityUsage), "");
  }
  cb(new Error(`No sandbox execFile fixture for ${program}`));
}

class FixtureDate extends Date {
  constructor(...args) {
    super(...(args.length === 0 ? [now] : args));
  }

  static now() {
    return now;
  }
}

const fixtures = {
  child_process: { execFile },
  fs: { readFileSync: () => '{"access_token":"fixture"}' },
  https: { request },
  vscode: require("vscode"),
};

const load = (id) => fixtures[id.replace(/^node:/, "")] ?? fromEntry(id);
// Execute the real packaged extension entry inside a sandbox with our fixture globals and forward its exports.
const start = vm.compileFunction(
  fs.readFileSync(entry, "utf8"),
  ["require", "module", "exports", "Date", "__filename", "__dirname"],
  { filename: entry },
);
start(load, module, module.exports, FixtureDate, entry, path.dirname(entry));
