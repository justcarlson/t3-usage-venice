import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer, Schema } from "effect";
import { CliOutput, Command } from "effect/cli";
import { TestConsole } from "effect/testing";

import {
  defineContract,
  implement,
  toCommand,
  toFlagName,
} from "../src/index.js";

class Refused extends Schema.TaggedError<
  Refused,
  { readonly brand: unique symbol }
>()("Refused", {
  reason: Schema.String,
}) {}

const flagsContract = defineContract("flags", {
  description: "Echo camelCase fields",
  failure: Schema.Never,
  input: Schema.Struct({
    dbFile: Schema.optionalKey(Schema.String),
    dryRun: Schema.Boolean,
    homeDir: Schema.String,
    lockToken: Schema.String,
    noCommit: Schema.Boolean,
    stateFile: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    dbFile: Schema.optionalKey(Schema.String),
    dryRun: Schema.Boolean,
    homeDir: Schema.String,
    lockToken: Schema.String,
    noCommit: Schema.Boolean,
    stateFile: Schema.optionalKey(Schema.String),
  }),
});

const flags = implement(flagsContract, (input) => Effect.succeed(input));

const failingContract = defineContract("failing", {
  description: "Always refuses",
  failure: Refused,
  input: Schema.Struct({}),
  output: Schema.String,
});

const failing = implement(failingContract, () =>
  Effect.fail(new Refused({ reason: "nope" }))
);

const reservedJsonContract = defineContract("reservedJson", {
  description: "Declares a json field",
  failure: Schema.Never,
  input: Schema.Struct({ json: Schema.String }),
  output: Schema.String,
});

const reservedJson = implement(reservedJsonContract, ({ json }) =>
  Effect.succeed(json)
);

const TestLayer = Layer.mergeAll(
  TestConsole.layer,
  CliOutput.layer(CliOutput.defaultFormatter({ colors: false }))
).pipe(Layer.provideMerge(NodeServices.layer));

const run = <const Name extends string, Input, E, R, ContextInput>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
  args: readonly string[]
) => Command.runWith(command, { version: "0.0.0" })(args);

const lastLine = TestConsole.logLines.pipe(
  Effect.map((lines) => String(lines.at(-1)))
);

describe("toFlagName", () => {
  it("converts camelCase fields to kebab-case flags", () => {
    assert.strictEqual(toFlagName("lockToken"), "lock-token");
    assert.strictEqual(toFlagName("dryRun"), "dry-run");
    assert.strictEqual(toFlagName("homeDir"), "home-dir");
    assert.strictEqual(toFlagName("stateFile"), "state-file");
    assert.strictEqual(toFlagName("dbFile"), "db-file");
    assert.strictEqual(toFlagName("noCommit"), "no-commit");
    assert.strictEqual(toFlagName("since"), "since");
  });
});

describe("toCommand", () => {
  it.layer(TestLayer)("kebab-case flags", (test) => {
    test.effect("parses every camelCase field from its kebab-case flag", () =>
      Effect.gen(function* parsesKebab() {
        yield* run(toCommand(flags), [
          "--lock-token",
          "abc",
          "--dry-run",
          "--home-dir",
          "/h",
          "--state-file",
          "/s",
          "--db-file",
          "/d",
          "--no-commit",
        ]);

        assert.deepStrictEqual(JSON.parse(yield* lastLine), {
          dbFile: "/d",
          dryRun: true,
          homeDir: "/h",
          lockToken: "abc",
          noCommit: true,
          stateFile: "/s",
        });
      })
    );

    test.effect("rejects the old camelCase flag spelling", () =>
      Effect.gen(function* rejectsCamel() {
        const exit = yield* Effect.exit(
          run(toCommand(flags), ["--lockToken", "abc", "--home-dir", "/h"])
        );

        assert.isTrue(Exit.isFailure(exit));
      })
    );
  });

  it.layer(TestLayer)("--json on every command", (test) => {
    test.effect("registers --json without a render callback", () =>
      Effect.gen(function* registersJson() {
        yield* run(toCommand(flags), [
          "--home-dir",
          "/h",
          "--lock-token",
          "t",
          "--json",
        ]);

        assert.strictEqual(JSON.parse(yield* lastLine).homeDir, "/h");
      })
    );

    test.effect("prints a schemaVersion 1 failure envelope with --json", () =>
      Effect.gen(function* printsFailure() {
        const exit = yield* Effect.exit(run(toCommand(failing), ["--json"]));

        assert.isTrue(Exit.isFailure(exit));
        assert.deepStrictEqual(JSON.parse(yield* lastLine), {
          error: { _tag: "Refused", reason: "nope" },
          ok: false,
          schemaVersion: 1,
        });
      })
    );

    test.effect("keeps failure text out of stdout without --json", () =>
      Effect.gen(function* quietFailure() {
        const before = (yield* TestConsole.logLines).length;
        const exit = yield* Effect.exit(run(toCommand(failing), []));

        assert.isTrue(Exit.isFailure(exit));
        assert.strictEqual((yield* TestConsole.logLines).length, before);
      })
    );
  });

  it.layer(TestLayer)("subcommand mounting", (test) => {
    test.effect("runs a generated command mounted under a parent", () =>
      Effect.gen(function* mounts() {
        const ledger = Command.make("ledger").pipe(
          Command.withSubcommands([
            toCommand(flags, { name: "list" }),
            toCommand(failing, { name: "resolve" }),
          ])
        );
        const root = Command.make("t3-usage-venice").pipe(
          Command.withSubcommands([ledger])
        );

        yield* run(root, [
          "ledger",
          "list",
          "--home-dir",
          "/h",
          "--lock-token",
          "t",
        ]);

        assert.strictEqual(JSON.parse(yield* lastLine).lockToken, "t");
      })
    );
  });

  it("refuses an input field named json, which collides with --json", () => {
    assert.throws(() => {
      const command = toCommand(reservedJson);
      assert.isUndefined(command);
    }, /reserved/);
  });
});
