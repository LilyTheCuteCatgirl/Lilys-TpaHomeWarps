import { world } from "@minecraft/server";
import { saveChunkedObject } from "./chunkStorage.js";
import { getIdentityId, getLegacyScoreboardIdentityId } from "./commands/shared.js";

const NAME_DATABASE_PROPERTY = "lilynames:nameDataBase";
const NAME_DATABASE_COUNT_PROPERTY = "lilynames:nameDataBaseCount";

let nameDatabase = null;
const nameIndexes = new Map();

function normalizeName(name, locale) {
    const text = String(name ?? "");

    return locale ? text.toLocaleLowerCase() : text.toLowerCase();
}

function addIndexEntry(index, normalizedName, identityId) {
    let identities = index.get(normalizedName);

    if (!identities) {
        identities = new Set();
        index.set(normalizedName, identities);
    }
    identities.add(identityId);
}

function updateNameIndexes(key, previousName, name) {
    for (const [locale, index] of nameIndexes) {
        if (typeof name !== "string" || (previousName !== undefined && typeof previousName !== "string")) {
            nameIndexes.delete(locale);
            continue;
        }

        const previous = previousName === undefined ? null : normalizeName(previousName, locale);
        const next = normalizeName(name, locale);

        if (previous === next) continue;
        if (previous !== null) {
            const identities = index.get(previous);
            identities?.delete(key);
            if (identities?.size === 0) index.delete(previous);
        }
        addIndexEntry(index, next, key);
    }
}

export function getSavedPlayerNameEntriesMatching(name, locale = false) {
    let database;

    try {
        database = getNameDatabase();
    } catch {
        return [];
    }

    const normalized = normalizeName(name, locale);
    let index = nameIndexes.get(locale);

    if (!index) {
        index = new Map();

        for (const [identityId, savedName] of database) {
            // Unusual legacy values still use the old String(...) comparison.
            if (typeof savedName !== "string") {
                return Array.from(database, ([identityId, name]) => ({ identityId, name })).filter(
                    (entry) => normalizeName(entry.name, locale) === normalized,
                );
            }
            addIndexEntry(index, normalizeName(savedName, locale), identityId);
        }

        nameIndexes.set(locale, index);
    }

    return Array.from(index.get(normalized) ?? [], (identityId) => ({ identityId, name: database.get(identityId) }));
}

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
    saveChunkedObject(world, NAME_DATABASE_COUNT_PROPERTY, getNameDatabaseChunkKey, Array.from(database.entries()));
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
        const name = player.name;

        for (const key of keys) {
            const previousName = database.get(key);

            if (previousName === name) continue;
            database.set(key, name);
            updateNameIndexes(key, previousName, name);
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
        nameIndexes.clear();
        saveNameDatabase(database);
    } catch {}
}
