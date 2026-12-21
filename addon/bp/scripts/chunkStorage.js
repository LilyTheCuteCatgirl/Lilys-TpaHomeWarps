// Both waypoint objects and player names use 30,000 JavaScript-character JSON
// chunks. Keep their distinct property names and original chunk boundaries.
const MAX_PROPERTY_CHARS = 30000;

function encodeLegacyChunks(entries) {
    const chunks = [];
    let current = {};

    for (const [key, entry] of entries) {
        const candidate = { ...current, [key]: entry };

        if (JSON.stringify(candidate).length > MAX_PROPERTY_CHARS && Object.keys(current).length > 0) {
            chunks.push(JSON.stringify(current));
            current = { [key]: entry };
        } else {
            current[key] = entry;
        }
    }

    if (Object.keys(current).length > 0 || chunks.length === 0) chunks.push(JSON.stringify(current));

    return chunks;
}

export function encodeObjectChunks(entries) {
    // Preserve the old plain-object behavior for exceptional keys that can
    // change its prototype or JSON.stringify behavior. Normal saved records
    // contain only JSON data and unique string keys (Object.entries/Map).
    if (entries.some(([key, value]) => key === "__proto__" || (key === "toJSON" && typeof value === "function"))) {
        return encodeLegacyChunks(entries);
    }

    const chunks = [];
    let parts = Object.create(null);
    let entryCount = 0;
    let length = 2;
    let encodedCount = 0;

    function flush() {
        // Object.values has the same integer-key ordering as JSON.stringify.
        chunks.push(
            "{" +
                Object.values(parts)
                    .filter((part) => part.length > 0)
                    .join(",") +
                "}",
        );
        parts = Object.create(null);
        entryCount = 0;
        length = 2;
        encodedCount = 0;
    }

    for (const [key, entry] of entries) {
        // Serialize the key and value together once, including all escaping.
        const part = JSON.stringify({ [key]: entry }).slice(1, -1);
        const addition = part.length + (part.length && encodedCount ? 1 : 0);

        if (length + addition > MAX_PROPERTY_CHARS && entryCount > 0) flush();

        parts[key] = part;
        entryCount++;

        if (part.length > 0) {
            length += part.length + (encodedCount > 0 ? 1 : 0);
            encodedCount++;
        }
    }

    if (entryCount > 0 || chunks.length === 0) flush();

    return chunks;
}

function writeIfDifferent(world, key, value) {
    // Read the live property, not a stale cached snapshot. If the read itself
    // fails, still attempt the original write, and let write failures propagate.
    try {
        if (world.getDynamicProperty(key) === value) return;
    } catch {}

    world.setDynamicProperty(key, value);
}

export function saveChunkedObject(world, countKey, chunkKey, entries) {
    const previousRawCount = world.getDynamicProperty(countKey);
    const previousCount = Number(previousRawCount) || 0;
    const chunks = encodeObjectChunks(entries);

    // Keep the original write order and cleanup, including legacy metadata.
    if (previousRawCount !== chunks.length) world.setDynamicProperty(countKey, chunks.length);

    for (let i = 0; i < chunks.length; i++) {
        writeIfDifferent(world, chunkKey(i + 1), chunks[i]);
    }

    for (let i = chunks.length + 1; i <= previousCount; i++) {
        world.setDynamicProperty(chunkKey(i), undefined);
    }
}
