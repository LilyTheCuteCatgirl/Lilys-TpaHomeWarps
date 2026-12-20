import { world } from "@minecraft/server";
import { getIdentityId, getLegacyScoreboardIdentityId } from "./commands/shared.js";

const NAME_DATABASE_PROPERTY = "lilynames:nameDataBase";
const NAME_DATABASE_COUNT_PROPERTY = "lilynames:nameDataBaseCount";
const NAME_DATABASE_MAX_CHARS = 30000;

let nameDatabase = null;

function safeJsonParse(jsonText, fallbackValue) {
    try {
        if (typeof jsonText !== "string" || jsonText.length === 0) return fallbackValue;

        return JSON.parse(jsonText);
    } catch {
        return fallbackValue;
    }
}

function getNameDatabaseChunkKey(index) {
    return index === 1 ? NAME_DATABASE_PROPERTY : `${NAME_DATABASE_PROPERTY}${index}`;
}

function loadNameDatabase() {
    const chunkCount = Number(world.getDynamicProperty(NAME_DATABASE_COUNT_PROPERTY));

    if (!Number.isFinite(chunkCount) || chunkCount < 1) {
        const singleChunk = safeJsonParse(world.getDynamicProperty(NAME_DATABASE_PROPERTY), {});

        return new Map(Object.entries(singleChunk ?? {}));
    }

    const merged = {};

    for (let i = 1; i <= chunkCount; i++) {
        const chunkData = safeJsonParse(world.getDynamicProperty(getNameDatabaseChunkKey(i)), {});

        if (chunkData && typeof chunkData === "object" && !Array.isArray(chunkData)) {
            Object.assign(merged, chunkData);
        }
    }

    return new Map(Object.entries(merged));
}

function getNameDatabase() {
    if (!nameDatabase) nameDatabase = loadNameDatabase();

    return nameDatabase;
}

function saveNameDatabase(database) {
    const previousChunkCount = Number(world.getDynamicProperty(NAME_DATABASE_COUNT_PROPERTY)) || 0;

    const entries = Array.from(database.entries());
    const chunks = [];
    let currentChunk = {};

    for (const [key, value] of entries) {
        const testChunk = { ...currentChunk, [key]: value };

        if (JSON.stringify(testChunk).length > NAME_DATABASE_MAX_CHARS && Object.keys(currentChunk).length > 0) {
            chunks.push(currentChunk);
            currentChunk = { [key]: value };
        } else {
            currentChunk[key] = value;
        }
    }

    if (Object.keys(currentChunk).length > 0 || chunks.length === 0) {
        chunks.push(currentChunk);
    }

    world.setDynamicProperty(NAME_DATABASE_COUNT_PROPERTY, chunks.length);

    for (let i = 0; i < chunks.length; i++) {
        world.setDynamicProperty(getNameDatabaseChunkKey(i + 1), JSON.stringify(chunks[i]));
    }

    for (let i = chunks.length + 1; i <= previousChunkCount; i++) {
        world.setDynamicProperty(getNameDatabaseChunkKey(i), undefined);
    }
}

export function rememberPlayerName(player) {
    try {
        const database = getNameDatabase();
        const keys = new Set();

        // v2 canonical player key.
        const stableId = getIdentityId(player);
        if (stableId) keys.add(String(stableId));

        // Keep the legacy scoreboard key recorded too when Bedrock exposes it.
        // This helps old offline home records remain discoverable during migration.
        const legacyId = getLegacyScoreboardIdentityId(player);
        if (legacyId) keys.add(String(legacyId));

        if (keys.size === 0) return false;

        let changed = false;

        for (const key of keys) {
            if (database.get(key) === player.name) continue;
            database.set(key, player.name);
            changed = true;
        }

        if (changed) saveNameDatabase(database);

        return changed;
    } catch {
        return false;
    }
}

export function getSavedPlayerNameByIdentityId(identityId) {
    try {
        return getNameDatabase().get(String(identityId)) ?? null;
    } catch {
        return null;
    }
}

export function getSavedPlayerNameFromParticipant(participant) {
    if (!participant) return null;

    try {
        const savedName = getSavedPlayerNameByIdentityId(participant.id);
        if (savedName) return savedName;
    } catch {}

    return participant.displayName ?? null;
}

export function getAllSavedPlayerNames() {
    try {
        return Array.from(new Set(getNameDatabase().values()));
    } catch {
        return [];
    }
}

export function getAllSavedPlayerNameEntries() {
    try {
        return Array.from(getNameDatabase().entries()).map(([identityId, name]) => ({
            identityId,
            name,
        }));
    } catch {
        return [];
    }
}

export function clearSavedPlayerNames() {
    try {
        const database = getNameDatabase();
        database.clear();
        saveNameDatabase(database);
    } catch {}
}
