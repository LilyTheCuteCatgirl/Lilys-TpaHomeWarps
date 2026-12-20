import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, before, test } from "node:test";

// Load the actual pack in an isolated Node test process with in-memory Bedrock APIs.
const commands = new Map();
const properties = new Map();
const events = {};
const pending = [];
const teleports = [];
const players = [];
const signal = (key) => ({ subscribe: (handler) => (events[key] = handler) });
const system = { beforeEvents: { startup: signal("startup") }, run: (fn) => pending.push(fn) };
const world = {
    afterEvents: { playerSpawn: signal("spawn"), itemUse: signal("item") },
    getPlayers: () => players,
    getDynamicProperty: (key) => properties.get(key),
    setDynamicProperty: (key, value) => properties.set(key, value),
};

class Player {
    constructor(name, id) {
        this.name = name;
        this.id = name.toLowerCase();
        this.scoreboardIdentity = { id };
        this.location = { x: id, y: 70, z: 0 };
        this.dimension = { id: "minecraft:overworld" };
        this.messages = [];
    }
    sendMessage(message) {
        this.messages.push(message);
    }
    teleport(location, options) {
        teleports.push({ id: this.id, location, options });
    }
}
const alice = new Player("Alice", 41);
const bob = new Player("Bob", 42);
const carol = new Player("Carol", 43);
let hooks;

before(async () => {
    globalThis.tpaFixture = { system, world, Player };
    hooks = registerHooks({
        resolve(id, context, next) {
            if (id === "@minecraft/server") {
                const code = [
                    "export const { system, world, Player } = globalThis.tpaFixture",
                    "export const CommandPermissionLevel = { Any: 0, GameDirectors: 1 }",
                    "export const CustomCommandParamType = { String: 1, PlayerSelector: 2 }",
                    "export const CustomCommandStatus = { Success: 0, Failure: 1 }",
                ].join(";");

                return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(code) };
            }
            if (id === "@minecraft/server-ui") {
                const code = "export class ActionFormData {} export class ModalFormData {} export class MessageFormData {}";

                return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(code) };
            }

            return next(id, context);
        },
    });
    await import("../../addon/bp/scripts/main.js");
    events.startup({
        customCommandRegistry: {
            registerCommand(definition, run) {
                assert(!commands.has(definition.name), "Duplicate command " + definition.name);
                commands.set(definition.name, { ...definition, run });
            },
        },
    });
});

after(() => {
    hooks?.deregister();
    delete globalThis.tpaFixture;
});

function reset() {
    players.splice(0, players.length, alice, bob, carol);
    teleports.length = 0;
    pending.length = 0;
    properties.clear();
}

function execute(name, player, targets) {
    const result = commands.get("lilywp:" + name).run({ sourceEntity: player }, targets);

    for (const fn of pending.splice(0)) fn();

    return result.status;
}

test("Public commands and operator-only commands retain their permissions", () => {
    const regular = [
        "tpa",
        "tpahere",
        "tpaccept",
        "tpdeny",
        "rtp",
        "sethome",
        "home",
        "listhome",
        "delhome",
        "removehome",
        "warp",
        "listwarp",
        "spawn",
    ];
    const admin = ["configrtp", "managehomes", "addwarp", "removewarp", "placespawn"];

    for (const name of regular) assert.equal(commands.get("lilywp:" + name)?.permissionLevel, 0, name);
    for (const name of admin) assert.equal(commands.get("lilywp:" + name)?.permissionLevel, 1, name);
    assert.equal(typeof events.spawn, "function");
    assert.equal(typeof events.item, "function");
});

test("Only the chosen recipient can accept a request, and only once", () => {
    reset();
    assert.equal(execute("tpa", alice, [bob]), 0);
    execute("tpaccept", carol);
    assert.equal(teleports.length, 0);
    execute("tpaccept", bob);
    execute("tpaccept", bob);
    assert.deepEqual(teleports, [
        { id: alice.id, location: bob.location, options: { dimension: bob.dimension, keepVelocity: false, checkForBlocks: true } },
    ]);
});

test("Self, multi-target, denied and disconnected requests never teleport anyone", () => {
    reset();
    assert.equal(execute("tpa", alice, [alice]), 1);
    assert.equal(execute("tpa", alice, [bob, carol]), 1);
    assert.equal(properties.size, 0);
    execute("tpa", alice, [bob]);
    execute("tpdeny", bob);
    execute("tpaccept", bob);
    execute("tpa", alice, [bob]);
    players.splice(0, 1);
    execute("tpaccept", bob);
    assert.equal(teleports.length, 0);
});

test("TPA here brings the recipient to the requester after acceptance", () => {
    reset();
    execute("tpahere", alice, [bob]);
    assert.equal(teleports.length, 0);
    execute("tpaccept", bob);
    assert.equal(teleports.length, 1);
    assert.equal(teleports[0].id, bob.id);
    assert.deepEqual(teleports[0].location, alice.location);
});

test("Legacy home migration preserves current homes and other players' data", async () => {
    reset();
    const { getHomesForPlayer } = await import("../../addon/bp/scripts/commands/home.js");
    const { loadObject } = await import("../../addon/bp/scripts/commands/shared.js");
    const key = "lilywaypoints:homes";
    const current = { name: "Base", x: 5 };
    const legacy = { name: "Mine", x: 10 };
    const other = { island: { name: "Island", x: 30 } };
    const backup = { name: "Farm", x: 15 };
    const old = { name: "Base", x: 999 };
    properties.set(key, JSON.stringify({ alice: { base: current }, 41: { base: old, mine: legacy }, bob: other }));
    properties.set("lilywp:homes", JSON.stringify({ alice: { base: old, farm: backup } }));
    assert.deepEqual(getHomesForPlayer(alice), [current, backup, legacy]);
    assert.deepEqual(loadObject(key), { alice: { base: current, mine: legacy, farm: backup }, bob: other });
    assert.deepEqual(getHomesForPlayer(alice), [current, backup, legacy]);
});
