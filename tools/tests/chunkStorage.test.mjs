import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeObjectChunks, saveChunkedObject } from "../../addon/bp/scripts/chunkStorage.js";

// The pre-optimization chunking algorithm, used to compare exact raw output,
// not just the decoded JSON. Includes old integer-key and overflow handling.
function legacyChunks(entries) {
    const chunks = [];
    let current = {};

    for (const [key, entry] of entries) {
        const candidate = { ...current, [key]: entry };

        if (JSON.stringify(candidate).length > 30000 && Object.keys(current).length > 0) {
            chunks.push(current);
            current = { [key]: entry };
        } else {
            current[key] = entry;
        }
    }

    if (Object.keys(current).length > 0 || chunks.length === 0) chunks.push(current);

    return chunks.map((chunk) => JSON.stringify(chunk));
}

const names = Array.from({ length: 1000 }, (_, i) => [`player-${String(i).padStart(6, "0")}`, `ExampleName${String(i).padStart(4, "0")}`]);
const homes = Array.from({ length: 150 }, (_, i) => [
    `owner-${i}`,
    Object.fromEntries(
        Array.from({ length: 10 }, (_, j) => [
            `home-${j}`,
            { name: `Home "${j}" 🐱`, x: i * -100, y: 64, z: j, dimension: "minecraft:overworld", updatedAt: 123 },
        ]),
    ),
]);

test("Chunk encoding preserves the exact legacy JSON and boundaries", () => {
    const cases = [
        [],
        [["first", "hello"]],
        [["a", "x".repeat(29992)]],
        [
            ["a", "x".repeat(29992)],
            ["b", "y"],
        ],
        [
            ["a", "x".repeat(29993)],
            ["b", "y"],
        ],
        [
            ["a", "x".repeat(29991)],
            ["b", undefined],
        ],
        [
            ["a", "x".repeat(29993)],
            ["b", undefined],
        ],
        [
            ["a", undefined],
            ["b", "x".repeat(30000)],
        ],
        [
            ["2", "two"],
            ["01", "leading"],
            ["0", "zero"],
            ["1", "one"],
            ["4294967295", "ordinary"],
            ["4", "four"],
        ],
        [
            ["0", "x".repeat(29995)],
            ["4", "four"],
            ["1", "one"],
        ],
        [['escape\n\t"\\', { detailed: ["é", "🐱", "\ud800", null, 3.14, false] }]],
        [
            ["__proto__", { nested: true }],
            ["x", "y"],
        ],
        [
            ["a", "x".repeat(29992)],
            ["__proto__", { nested: true }],
            ["b", "y"],
        ],
        [
            ["constructor", 1],
            ["toJSON", "not a function"],
        ],
        [
            ["empty", undefined],
            ["null", null],
            ["array", [undefined, 1]],
        ],
        names,
        homes,
    ];

    for (const entries of cases) assert.deepEqual(encodeObjectChunks(entries), legacyChunks(entries));
});

function countSerialization(encode, entries) {
    const stringify = JSON.stringify;
    let characters = 0;
    let calls = 0;

    JSON.stringify = (...args) => {
        const result = stringify(...args);
        calls++;
        characters += result?.length ?? 0;

        return result;
    };

    try {
        return { result: encode(entries), characters, calls };
    } finally {
        JSON.stringify = stringify;
    }
}

test("Large name and home saves serialize each entry only once", () => {
    for (const entries of [names, homes]) {
        const before = countSerialization(legacyChunks, entries);
        const after = countSerialization(encodeObjectChunks, entries);
        assert.deepEqual(after.result, before.result);
        assert.equal(after.calls, entries.length);
        assert(after.characters < before.characters / 10);
    }
});

function mockWorld(initial = []) {
    const data = new Map(initial);
    const writes = [];
    let reads = 0;

    return {
        data,
        writes,
        get reads() {
            return reads;
        },
        getDynamicProperty(key) {
            reads++;

            return data.get(key);
        },
        setDynamicProperty(key, value) {
            writes.push([key, value]);
            if (value === undefined) data.delete(key);
            else data.set(key, value);
        },
    };
}

test("Chunk writes retain the original keys, skip only live identical values, and clean up on shrink", () => {
    for (const [countKey, chunkKey] of [
        ["lilywaypoints:homes:count", (i) => (i === 1 ? "lilywaypoints:homes" : `lilywaypoints:homes:${i}`)],
        ["lilynames:nameDataBaseCount", (i) => (i === 1 ? "lilynames:nameDataBase" : `lilynames:nameDataBase${i}`)],
    ]) {
        const expected = legacyChunks(names);
        const world = mockWorld([[chunkKey(1), '{"legacy":"name"}']]);
        saveChunkedObject(world, countKey, chunkKey, names);
        assert.equal(world.data.get(countKey), expected.length);
        assert.deepEqual(
            expected.map((_, i) => world.data.get(chunkKey(i + 1))),
            expected,
        );

        world.writes.length = 0;
        saveChunkedObject(world, countKey, chunkKey, names);
        assert.deepEqual(world.writes, []);

        const edited = names.map((entry) => [...entry]);
        edited[edited.length - 1][1] = "DifferentName0000";
        saveChunkedObject(world, countKey, chunkKey, edited);
        assert.deepEqual(
            world.writes.map(([key]) => key),
            [chunkKey(expected.length)],
        );
        assert.deepEqual(
            legacyChunks(edited),
            expected.map((_, i) => world.data.get(chunkKey(i + 1))),
        );

        // Do not skip a write merely because a previous save wrote the same value.
        world.data.set(chunkKey(1), '{"external":"edit"}');
        world.writes.length = 0;
        saveChunkedObject(world, countKey, chunkKey, edited);
        assert.deepEqual(
            world.writes.map(([key]) => key),
            [chunkKey(1)],
        );

        world.writes.length = 0;
        saveChunkedObject(world, countKey, chunkKey, []);
        assert.equal(world.data.get(countKey), 1);
        assert.equal(world.data.get(chunkKey(1)), "{}");
        assert.equal(world.data.has(chunkKey(2)), false);
        assert.deepEqual(
            world.writes.map(([key]) => key),
            [countKey, chunkKey(1), chunkKey(2)],
        );
    }
});

test("Existing metadata normalization and write error propagation are preserved", () => {
    const world = mockWorld([
        ["count", "1"],
        ["first", "{}"],
    ]);
    saveChunkedObject(world, "count", () => "first", []);
    assert.deepEqual(world.writes, [["count", 1]]);

    world.setDynamicProperty = () => {
        throw Error("write failed");
    };
    assert.throws(() => saveChunkedObject(world, "count", () => "first", [["a", 1]]), /write failed/);
});
