import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { before, after, test } from "node:test";
import { setImmediate } from "node:timers/promises";

const homesKey = "lilywaypoints:homes";
const home = { name: "Base", x: 15, y: 64, z: 8, dimension: "minecraft:overworld", updatedAt: 123 };
const mine = { ...home, name: "Mine", x: 72 };
const original = { alice: { base: home, mine }, bob: { base: home } };
const data = new Map();
const responses = [];
const ticks = [];
const writes = [];
const forms = [];
const CommandPermissionLevel = { Any: 0, GameDirectors: 1, Admin: 2, Host: 3, Owner: 4 };
let hooks;
let command;

class Player {
    isValid = true;
    commandPermissionLevel = CommandPermissionLevel.GameDirectors;
    messages = [];
    sendMessage(message) {
        this.messages.push(message);
    }
}

class Form {
    title(title) {
        this.label = title;

        return this;
    }
    async show(player) {
        forms.push(this.label);
        const answer = responses.shift();

        return typeof answer === "function" ? answer(player) : (answer ?? { canceled: true });
    }
}

for (const name of ["body", "button", "button1", "button2", "textField", "submitButton"]) {
    Form.prototype[name] = function () {
        return this;
    };
}

before(async () => {
    const world = {
        getDynamicProperty: (key) => data.get(key),
        setDynamicProperty(key, value) {
            writes.push(key);
            data.set(key, value);
        },
    };
    const system = { run: (fn) => ticks.push(fn) };
    globalThis.manageHomesFixture = {
        Player,
        world,
        system,
        Form,
        CommandPermissionLevel,
        CustomCommandParamType: { String: 1 },
        CustomCommandStatus: { Success: 0, Failure: 1 },
    };
    const modules = new Map([
        [
            "@minecraft/server",
            "export const {Player, world, system, CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus} = globalThis.manageHomesFixture",
        ],
        [
            "@minecraft/server-ui",
            "const {Form} = globalThis.manageHomesFixture; export {Form as ActionFormData, Form as ModalFormData, Form as MessageFormData}",
        ],
    ]);
    hooks = registerHooks({
        resolve(name, context, next) {
            if (!modules.has(name)) return next(name, context);

            return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(modules.get(name)) };
        },
    });
    const { registerManageHomesCommands } = await import("../../addon/bp/scripts/commands/managehomes.js");
    registerManageHomesCommands({
        registerCommand(definition, run) {
            assert.equal(definition.name, "lilywp:managehomes");
            assert.equal(definition.permissionLevel, CommandPermissionLevel.GameDirectors);
            command = run;
        },
    });
});

after(() => {
    hooks?.deregister();
    delete globalThis.manageHomesFixture;
});

// Drive the registered command through the same form selections as a player.
async function manage(action, answer, level = CommandPermissionLevel.GameDirectors) {
    const admin = new Player();
    admin.commandPermissionLevel = level;
    data.clear();
    data.set("lilynames:nameDataBase", JSON.stringify({ alice: "Alice", bob: "Bob" }));
    data.set(homesKey, JSON.stringify(original));
    writes.length = 0;
    forms.length = 0;
    responses.splice(0, responses.length, { selection: 0 }, { selection: action }, answer);
    command({ sourceEntity: admin }, "Alice");

    for (const run of ticks.splice(0)) run();
    await setImmediate();
    assert(!admin.messages.some((m) => m.includes("An error occurred")), admin.messages.join(" "));
    assert.deepEqual(JSON.parse(data.get(homesKey)).bob, original.bob);

    return JSON.parse(data.get(homesKey)).alice;
}

test("Manage Homes renames only the selected home and preserves its location", async () => {
    const result = await manage(1, { formValues: ["Cabin"] });
    assert.match(forms[2], /Rename Home/);
    assert.deepEqual(result, { cabin: { ...home, name: "Cabin", updatedAt: result.cabin.updatedAt }, mine });
    assert(result.cabin.updatedAt > home.updatedAt);
});

test("An operator can remove a home only after choosing Remove", async () => {
    const result = await manage(2, { selection: 0 }, CommandPermissionLevel.Admin);
    assert.match(forms[2], /Remove Home/);
    assert.deepEqual(result, { mine });
});

test("Canceling, omitting confirmation or renaming over another home makes no writes", async () => {
    for (const [action, response] of [
        [1, { canceled: true }],
        [1, { formValues: ["MINE"] }],
        [2, { canceled: true }],
        [2, { selection: 1 }],
        [2, {}],
    ]) {
        assert.deepEqual(await manage(action, response), original.alice);
        assert.equal(writes.length, 0);
    }
});

test("A non-operator cannot open an admin form or write homes", async () => {
    await manage(2, { selection: 0 }, CommandPermissionLevel.Any);
    assert.equal(forms.length, 0);
    assert.equal(writes.length, 0);
});

test("Revoking access or disconnecting during either form blocks changes", async () => {
    for (const action of [1, 2]) {
        for (const change of [{ commandPermissionLevel: 0 }, { isValid: false }]) {
            const result = await manage(
                action,
                (admin) => {
                    Object.assign(admin, change);

                    return action === 1 ? { formValues: ["Cabin"] } : { selection: 0 };
                },
                CommandPermissionLevel.Host,
            );
            assert.equal(forms.length, 3);
            assert.deepEqual(result, original.alice);
            assert.equal(writes.length, 0);
        }
    }
});
