import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, before, test } from "node:test";
import { setImmediate } from "node:timers/promises";

// Load the actual pack in an isolated Node test process with in-memory Bedrock APIs.
const commands = new Map();
const properties = new Map();
const writes = [];
const events = {};
const pending = [];
const teleports = [];
const players = [];
const signal = (key) => ({ subscribe: (handler) => (events[key] = handler) });
const system = { beforeEvents: { startup: signal("startup") }, run: (fn) => pending.push(fn) };
const rtp = { areas: new Set(), loads: 0, checks: 0, clearance: 0, removes: 0, type: "minecraft:stone", wait: null };
const overworld = {
    id: "minecraft:overworld",
    getTopmostBlock({ x, z }) {
        rtp.checks++;

        return {
            x,
            z,
            y: 64,
            typeId: rtp.type,
            isLiquid: rtp.type === "minecraft:water",
            above() {
                rtp.clearance++;

                return { isAir: true };
            },
        };
    },
};
const world = {
    afterEvents: { playerSpawn: signal("spawn"), itemUse: signal("item") },
    getPlayers: () => players,
    getDynamicProperty: (key) => properties.get(key),
    setDynamicProperty(key, value) {
        writes.push(key);
        if (value === undefined) properties.delete(key);
        else properties.set(key, value);
    },
    getDimension: () => overworld,
    getDefaultSpawnLocation: () => ({ x: 0, z: 0 }),
    tickingAreaManager: {
        hasCapacity: () => true,
        async createTickingArea(id) {
            rtp.loads++;
            rtp.areas.add(id);
            if (rtp.wait) await rtp.wait;
        },
        hasTickingArea: (id) => rtp.areas.has(id),
        removeTickingArea(id) {
            rtp.removes++;
            rtp.areas.delete(id);
        },
    },
};

class Player {
    constructor(name, id) {
        this.isValid = true;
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
    writes.length = 0;
    rtp.areas.clear();
    Object.assign(rtp, { loads: 0, checks: 0, clearance: 0, removes: 0, type: "minecraft:stone", wait: null });

    for (const player of players) player.messages.length = 0;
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

test("TPA expiration plus a new request is one save, and replacement stays single-use", () => {
    reset();
    const key = "lilywaypoints:tpaRequests";
    properties.set(key, JSON.stringify({ carol: { requesterId: "alice", expiresAt: 0 } }));
    execute("tpa", alice, [bob]);
    assert.deepEqual(writes, [`${key}:count`, key]);
    assert.deepEqual(Object.keys(JSON.parse(properties.get(key))), ["bob"]);

    execute("tpahere", carol, [bob]);
    execute("tpaccept", bob);
    execute("tpaccept", bob);
    assert.deepEqual(teleports, [
        { id: bob.id, location: carol.location, options: { dimension: carol.dimension, keepVelocity: false, checkForBlocks: true } },
    ]);
});

test("Expired requests cannot be accepted and are still pruned without another mutation", () => {
    reset();
    const key = "lilywaypoints:tpaRequests";
    properties.set(key, JSON.stringify({ bob: { requesterId: "alice", expiresAt: Date.now() - 1 } }));
    execute("tpaccept", bob);
    assert.equal(teleports.length, 0);
    assert.deepEqual(JSON.parse(properties.get(key)), {});
    assert.match(bob.messages.at(-1), /no active/);
});

test("Exact and unique partial online name matches preserve ambiguity and exclusion", async () => {
    reset();
    const { findOnlinePlayerByName } = await import("../../addon/bp/scripts/commands/shared.js");
    const alicia = new Player("Alicia", 47);
    const ali = new Player("Ali", 48);
    players.push(alicia, ali);
    assert.equal(findOnlinePlayerByName("ali").player, ali);
    assert.match(findOnlinePlayerByName("alic").error, /More than one/);
    assert.equal(findOnlinePlayerByName("ALIC", alice).player, alicia);
    assert.match(findOnlinePlayerByName("@a").error, /not a selector/);
});

test("Name index retains duplicate legacy identities and follows rename, join, and clear", async () => {
    reset();
    const { clearSavedPlayerNames, rememberPlayerName, getSavedPlayerNameEntriesMatching, getAllSavedPlayerNameEntries } =
        await import("../../addon/bp/scripts/nameDatabase.js");
    clearSavedPlayerNames();
    assert.equal(rememberPlayerName(alice), true);
    assert.equal(rememberPlayerName(bob), true);

    for (const locale of [false, true]) {
        assert.deepEqual(
            new Set(getSavedPlayerNameEntriesMatching("ALICE", locale).map((entry) => entry.identityId)),
            new Set(["alice", "41"]),
        );
    }

    writes.length = 0;
    assert.equal(rememberPlayerName(alice), false);
    assert.equal(writes.length, 0);
    const renamed = new Player("NewName", 41);
    renamed.id = alice.id;
    assert.equal(rememberPlayerName(renamed), true);

    for (const locale of [false, true]) {
        assert.deepEqual(getSavedPlayerNameEntriesMatching("Alice", locale), []);
        assert.deepEqual(
            new Set(getSavedPlayerNameEntriesMatching("newname", locale).map((entry) => entry.identityId)),
            new Set(["alice", "41"]),
        );
    }
    const another = new Player("NEWNAME", 49);
    assert.equal(rememberPlayerName(another), true);
    assert.equal(getSavedPlayerNameEntriesMatching("newname").length, 4);
    assert.equal(getAllSavedPlayerNameEntries().length, 6);
    assert.equal(properties.get("lilynames:nameDataBaseCount"), 1);
    assert.equal(JSON.parse(properties.get("lilynames:nameDataBase")).alice, "NewName");

    clearSavedPlayerNames();
    assert.deepEqual(getSavedPlayerNameEntriesMatching("newname"), []);
    assert.deepEqual(getAllSavedPlayerNameEntries(), []);
});

test("RTP loads and releases a temporary area, preserves landing checks and cooldown", async () => {
    reset();
    const traveler = new Player("Traveler", 51);
    execute("rtp", traveler);
    await setImmediate();
    assert.equal(rtp.loads, 1);
    assert.equal(rtp.checks, 1);
    assert.equal(rtp.removes, 1);
    assert.equal(rtp.areas.size, 0);
    assert.equal(teleports.length, 1);
    assert.equal(teleports[0].location.y, 65.01);
    assert.equal(teleports[0].options.checkForBlocks, true);
    assert.equal(teleports[0].options.keepVelocity, false);
    execute("rtp", traveler);
    await setImmediate();
    assert.equal(rtp.loads, 1);
    assert.match(traveler.messages.at(-1), /must wait/);
});

test("RTP rejects dangerous surfaces and clears every attempted area", async () => {
    reset();
    const traveler = new Player("UnsafeLanding", 52);
    rtp.type = "minecraft:lava";
    execute("rtp", traveler);
    await setImmediate();
    assert.equal(rtp.loads, 24);
    assert.equal(rtp.checks, 24);
    assert.equal(rtp.removes, 24);
    assert.equal(rtp.areas.size, 0);
    assert.equal(teleports.length, 0);
    assert.match(traveler.messages.at(-1), /Could not find/);
});

test("RTP does not start another search while loading or continue after a disconnect", async () => {
    reset();
    const traveler = new Player("Disconnect", 53);
    let resolve;
    rtp.wait = new Promise((done) => {
        resolve = done;
    });
    execute("rtp", traveler);
    assert.equal(rtp.loads, 1);
    execute("rtp", traveler);
    assert.equal(rtp.loads, 1);
    assert.match(traveler.messages.at(-1), /already running/);
    traveler.isValid = false;
    resolve();
    await setImmediate();
    assert.equal(rtp.loads, 1);
    assert.equal(rtp.checks, 0);
    assert.equal(rtp.removes, 1);
    assert.equal(teleports.length, 0);
    assert.equal(rtp.areas.size, 0);

    // Rejoining can start a new search; the previous guard was released.
    const rejoined = new Player("Disconnect", 53);
    rtp.wait = null;
    execute("rtp", rejoined);
    await setImmediate();
    assert.equal(rtp.loads, 2);
    assert.equal(teleports.length, 1);
    assert.equal(rtp.areas.size, 0);
});

test("Name-based legacy migration only claims one unambiguous owner", async () => {
    reset();
    const { clearSavedPlayerNames, rememberPlayerName } = await import("../../addon/bp/scripts/nameDatabase.js");
    const { getHomesForPlayer } = await import("../../addon/bp/scripts/commands/home.js");
    const { loadObject } = await import("../../addon/bp/scripts/commands/shared.js");
    const key = "lilywaypoints:homes";
    clearSavedPlayerNames();
    const old = new Player("SameName", 61);
    old.id = "old-identity";
    rememberPlayerName(old);
    const base = { name: "Base", x: 10 };
    properties.set(key, JSON.stringify({ "old-identity": { base } }));

    const current = new Player("SAMENAME", 62);
    assert.deepEqual(getHomesForPlayer(current), [base]);
    assert.deepEqual(loadObject(key), { [current.id]: { base } });

    clearSavedPlayerNames();
    const other = new Player("SameName", 63);
    other.id = "other-identity";
    rememberPlayerName(old);
    rememberPlayerName(other);
    const otherHome = { name: "Other", x: 20 };
    const ambiguous = { "old-identity": { base }, "other-identity": { other: otherHome } };
    properties.set(key, JSON.stringify(ambiguous));
    assert.deepEqual(getHomesForPlayer(current), []);
    assert.deepEqual(loadObject(key), ambiguous);
});

test("Waypoint reads continue to observe live changes and do not cache a parse fallback", async () => {
    reset();
    const { loadObject, saveObject } = await import("../../addon/bp/scripts/commands/shared.js");
    const key = "lilywaypoints:warps";
    properties.set(key, '{"base":{"name":"Base"}}');
    const before = loadObject(key);
    before.base.name = "unsaved draft";
    assert.equal(loadObject(key).base.name, "Base");
    properties.set(key, "{bad json");
    assert.deepEqual(loadObject(key, { fallback: true }), { fallback: true });
    properties.set(key, '{"base":{"name":"External edit"}}');
    assert.equal(loadObject(key).base.name, "External edit");
    saveObject(key, { base: { name: "New" } });
    assert.equal(loadObject(key).base.name, "New");
});

test("RTP water config is preserved without skipping the clearance check", async () => {
    reset();
    const traveler = new Player("WaterTest", 64);
    rtp.type = "minecraft:water";
    execute("rtp", traveler);
    await setImmediate();
    assert.equal(teleports.length, 0);
    assert.equal(rtp.loads, 24);
    assert.equal(rtp.areas.size, 0);

    properties.set("lilywaypoints:rtpConfig", '{"allowWater":true}');
    execute("rtp", traveler);
    await setImmediate();
    assert.equal(teleports.length, 1);
    assert.equal(rtp.loads, 25);
    assert.equal(rtp.clearance, 2);
    assert.equal(rtp.removes, 25);
    assert.equal(rtp.areas.size, 0);
});

test("Sethome rejects duplicate names without overwriting existing locations", () => {
    reset();
    const key = "lilywaypoints:homes";
    const player = new Player("SetHomeTest", 70);
    const friend = new Player("SetHomeFriend", 71);
    execute("sethome", player, "base");
    const original = properties.get(key);
    assert.equal(JSON.parse(original)[player.id].base.x, 70);
    player.location = { x: 200, y: 80, z: 50 };
    writes.length = 0;

    for (const duplicate of ["base", "BASE", " base "]) {
        execute("sethome", player, duplicate);
        assert.match(player.messages.at(-1), /cannot replace.*\/delhome/);
        assert.equal(properties.get(key), original);
    }
    assert.equal(writes.length, 0);

    // Names are unique per owner, not globally.
    execute("sethome", friend, "base");
    assert.equal(JSON.parse(properties.get(key))[friend.id].base.x, 71);
    execute("delhome", player, "BASE");
    execute("sethome", player, "base");
    assert.equal(JSON.parse(properties.get(key))[player.id].base.x, 200);
    assert.equal(JSON.parse(properties.get(key))[friend.id].base.x, 71);
});

test("Sethome continues to enforce the ten-home limit and rejects an existing name at the limit", () => {
    reset();
    const key = "lilywaypoints:homes";
    const player = new Player("SetHomeLimit", 72);

    for (let i = 0; i < 10; i++) execute("sethome", player, `home${i}`);

    const original = properties.get(key);
    assert.equal(Object.keys(JSON.parse(original)[player.id]).length, 10);
    writes.length = 0;
    execute("sethome", player, "HOME0");
    assert.match(player.messages.at(-1), /cannot replace/);
    execute("sethome", player, "new");
    assert.match(player.messages.at(-1), /already have 10 homes/);
    assert.equal(writes.length, 0);
    assert.equal(properties.get(key), original);
});
