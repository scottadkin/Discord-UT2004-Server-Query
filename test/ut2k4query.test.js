import test from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import UT2k4Query from "../api/ut2k4query.js";
import ServerResponse from "../api/serverresponse.js";

function encodeCompactIndex(value) {
    const isNegative = value < 0;
    let abs = Math.abs(value);
    const bytes = [];

    let b0 = abs & 0x3f;
    abs >>= 6;
    if (isNegative) b0 |= 0x80;
    if (abs > 0) b0 |= 0x40;
    bytes.push(b0);

    while (abs > 0) {
        let bn = abs & 0x7f;
        abs >>= 7;
        if (abs > 0) bn |= 0x80;
        bytes.push(bn);
    }

    return Buffer.from(bytes);
}

function encodeAsciiFString(str) {
    if (str.length === 0) return Buffer.from([0x00]);
    const payload = Buffer.from(str + "\x00", "latin1");
    return Buffer.concat([encodeCompactIndex(payload.length), payload]);
}

function encodeUtf16FString(str) {
    if (str.length === 0) return Buffer.from([0x00]);
    const payload = Buffer.from(str + "\x00", "utf16le");
    const charCount = str.length + 1;
    return Buffer.concat([encodeCompactIndex(-charCount), payload]);
}

function buildBasicPacket({
    serverId = 0,
    serverIp = "",
    gamePort = 7788,
    queryPort = 7789,
    serverName = "CEONSS",
    mapName = "ONS-Torlan",
    gametype = "Onslaught",
    currentPlayers = 0,
    maxPlayers = 32,
    unicodeServerName = false
}) {
    const header = Buffer.from([0x80, 0x00, 0x00, 0x00, 0x00]);
    const idBuf = Buffer.alloc(4);
    idBuf.writeInt32LE(serverId, 0);
    const ipBuf = encodeAsciiFString(serverIp);
    const portsBuf = Buffer.alloc(8);
    portsBuf.writeInt32LE(gamePort, 0);
    portsBuf.writeInt32LE(queryPort, 4);

    const nameBuf = unicodeServerName ? encodeUtf16FString(serverName) : encodeAsciiFString(serverName);
    const mapBuf = encodeAsciiFString(mapName);
    const gameBuf = encodeAsciiFString(gametype);

    const countsBuf = Buffer.alloc(12);
    countsBuf.writeInt32LE(currentPlayers, 0);
    countsBuf.writeInt32LE(maxPlayers, 4);
    countsBuf.writeInt32LE(0, 8);

    return Buffer.concat([header, idBuf, ipBuf, portsBuf, nameBuf, mapBuf, gameBuf, countsBuf]);
}

function buildPlayerEntry({ id, name, ping = 30, score = 10, team = 0, unicode = false }) {
    const idBuf = Buffer.alloc(4);
    idBuf.writeInt32LE(id, 0);
    const nameBuf = unicode ? encodeUtf16FString(name) : encodeAsciiFString(name);
    const statsBuf = Buffer.alloc(12);
    statsBuf.writeInt32LE(ping, 0);
    statsBuf.writeInt32LE(score, 4);
    statsBuf.writeInt32LE(team, 8);
    return Buffer.concat([idBuf, nameBuf, statsBuf]);
}

function buildPlayerPacket(entries) {
    const header = Buffer.from([0x80, 0x00, 0x00, 0x00, 0x02]);
    return Buffer.concat([header, ...entries]);
}

function createMocks() {
    const sentMessages = [];
    const editedMessages = [];
    const updatedServerInfo = [];

    const mockChannel = {
        send: async (payload) => {
            sentMessages.push(payload);
            return { id: `msg-${sentMessages.length}` };
        },
        messages: {
            fetch: async (id) => ({
                id,
                edit: async (payload) => {
                    editedMessages.push({ id, payload });
                    return { id };
                }
            })
        }
    };

    const mockServers = {
        getAllIpPorts: () => [],
        getServerFlag: () => "de",
        getServerAutoMessageId: () => "auto-msg-1",
        setAutoMessageId: () => {},
        updateServerInfo: (ip, port, data) => {
            updatedServerInfo.push({ ip, port, data });
        }
    };

    const mockChannels = {
        getAutoQueryChannel: () => null
    };

    const mockDiscordClient = {
        channels: {
            fetch: async () => mockChannel
        }
    };

    return {
        sentMessages,
        editedMessages,
        updatedServerInfo,
        mockChannel,
        mockServers,
        mockChannels,
        mockDiscordClient
    };
}

async function createTestQuery(mocks, t) {
    const origCreateServer = UT2k4Query.prototype.createServer;
    UT2k4Query.prototype.createServer = function () {
        this.server = dgram.createSocket("udp4");
        this.server.on("message", (message, rinfo) => this.parsePacket(message, rinfo));
        this.server.bind(0);
    };
    let query;
    try {
        query = new UT2k4Query(mocks.mockDiscordClient, mocks.mockServers, mocks.mockChannels);
    } finally {
        UT2k4Query.prototype.createServer = origCreateServer;
    }
    if (t) t.after(() => destroyTestQuery(query));
    query.sendPacket = () => {};
    await new Promise((resolve, reject) => {
        query.server.once("listening", resolve);
        query.server.once("error", reject);
    });
    return query;
}

async function destroyTestQuery(query) {
    clearInterval(query.tickLoop);
    await new Promise((resolve) => query.server.close(resolve));
}

test("UTF-16LE player names in Packet 2 do not break player parsing or cause timeout", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, true);
    assert.equal(query.responses.length, 1);

    const basicPkt = buildBasicPacket({
        gamePort: 7788,
        queryPort: 7789,
        serverName: "CEONSS",
        mapName: "ONS-Torlan",
        gametype: "Onslaught",
        currentPlayers: 3,
        maxPlayers: 32
    });

    const playerPkt = buildPlayerPacket([
        buildPlayerEntry({ id: 0, name: "Red", ping: 0, score: 2, team: 32 }),
        buildPlayerEntry({ id: 0, name: "Blue", ping: 0, score: 1, team: 64 }),
        buildPlayerEntry({ id: 1, name: "EmanReleipS", ping: 42, score: 15, team: 32 }),
        buildPlayerEntry({ id: 2, name: "★Jürgen™", ping: 55, score: 22, team: 64, unicode: true }),
        buildPlayerEntry({ id: 3, name: "\x1b\xff\x01\x01ColoredPlayer", ping: 30, score: 10, team: 32 }),
        buildPlayerEntry({ id: 4, name: "Spectator", ping: 20, score: 0, team: 0 })
    ]);

    const rinfo = { address: "51.77.68.111", port: 7789 };
    query.parsePacket(basicPkt, rinfo);
    query.parsePacket(playerPkt, rinfo);

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(query.responses[0].bGotAllData, true);
    assert.equal(mocks.editedMessages.length, 1);
    const embed = mocks.editedMessages[0].payload.embeds[0].toJSON();
    assert.match(embed.fields.map((f) => f.value).join("\n"), /★Jürgen™/);
    assert.match(embed.fields.map((f) => f.value).join("\n"), /ColoredPlayer/);
    assert.match(embed.fields.map((f) => f.value).join("\n"), /Spectator/);
});

test("UTF-16LE server name and empty strings parse without misaligning offsets", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, false);

    const basicPkt = buildBasicPacket({
        gamePort: 7788,
        queryPort: 7789,
        serverName: "CEONSS • EU™",
        unicodeServerName: true,
        currentPlayers: 2,
        maxPlayers: 32
    });

    const playerPkt = buildPlayerPacket([
        buildPlayerEntry({ id: 1, name: "", ping: 25, score: 5, team: 0 }),
        buildPlayerEntry({ id: 2, name: "PlayerTwo", ping: 30, score: 12, team: 0 })
    ]);

    const rinfo = { address: "51.77.68.111", port: 7789 };
    query.parsePacket(basicPkt, rinfo);
    query.parsePacket(playerPkt, rinfo);

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(query.responses[0].bGotAllData, true);
    assert.equal(query.responses[0].data.currentPlayers, 2);
    assert.equal(mocks.sentMessages.length, 1);
});

test("Out-of-order UDP packets (Packet 2 arriving before Packet 0) complete properly", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, false);

    const basicPkt = buildBasicPacket({ currentPlayers: 3, maxPlayers: 32 });
    const playerPkt = buildPlayerPacket([
        buildPlayerEntry({ id: 1, name: "P1", score: 10, team: 0 }),
        buildPlayerEntry({ id: 2, name: "P2", score: 20, team: 0 })
    ]);

    const rinfo = { address: "51.77.68.111", port: 7789 };
    // Player packet arrives BEFORE basic packet
    query.parsePacket(playerPkt, rinfo);
    query.parsePacket(basicPkt, rinfo);

    assert.equal(query.responses[0].bGotBasic, true);
    assert.equal(query.responses[0].playerPacketsReceived, 1);
});

test("Concurrent basic pingInterval and full query do not steal each other's packets", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getServerBasic("51.77.68.111", 7788);
    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, false);

    const rinfo = { address: "51.77.68.111", port: 7789 };
    const basicPkt = buildBasicPacket({ currentPlayers: 2, maxPlayers: 32 });
    const playerPkt = buildPlayerPacket([
        buildPlayerEntry({ id: 1, name: "Alpha", score: 10, team: 0 }),
        buildPlayerEntry({ id: 2, name: "Beta", score: 20, team: 0 })
    ]);

    // Player packet for full query arrives before basic pingInterval gets its basic response
    query.parsePacket(playerPkt, rinfo);
    query.parsePacket(basicPkt, rinfo);
    query.parsePacket(basicPkt, rinfo);

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(query.responses[0].type, "basic");
    assert.equal(query.responses[0].bGotAllData, true);
    assert.equal(query.responses[1].type, "full");
    assert.equal(query.responses[1].bGotAllData, true);
    assert.equal(mocks.sentMessages.length, 1);
});

test("Large 32-player server split across 3 player packets receives all 32 players", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, true);

    const rinfo = { address: "51.77.68.111", port: 7789 };
    const basicPkt = buildBasicPacket({ currentPlayers: 32, maxPlayers: 32 });

    const chunk1 = [
        buildPlayerEntry({ id: 0, name: "Red", score: 3, team: 32 }),
        buildPlayerEntry({ id: 0, name: "Blue", score: 2, team: 64 }),
        ...Array.from({ length: 10 }, (_, idx) =>
            buildPlayerEntry({ id: idx + 1, name: `Player${idx + 1}`, score: 10 + idx, team: idx % 2 === 0 ? 32 : 64 })
        )
    ];
    const chunk2 = Array.from({ length: 12 }, (_, idx) =>
        buildPlayerEntry({ id: idx + 11, name: `Player${idx + 11}`, score: 20 + idx, team: idx % 2 === 0 ? 32 : 64 })
    );
    const chunk3 = Array.from({ length: 10 }, (_, idx) =>
        buildPlayerEntry({ id: idx + 23, name: `Player${idx + 23}`, score: 30 + idx, team: idx % 2 === 0 ? 32 : 64 })
    );

    query.parsePacket(basicPkt, rinfo);
    query.parsePacket(buildPlayerPacket(chunk1), rinfo);
    query.parsePacket(buildPlayerPacket(chunk2), rinfo);
    assert.equal(query.responses[0].bGotAllData, false);
    query.parsePacket(buildPlayerPacket(chunk3), rinfo);

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(query.responses[0].bGotAllData, true);
    const nonTeamPlayers = query.responses[0].data.players.filter((p) => p.id !== 0);
    assert.equal(nonTeamPlayers.length, 32);
    assert.equal(mocks.editedMessages.length, 1);
});

test("Player ID >= 256 and score >= 256 are parsed as full 32-bit integers", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, false);

    const rinfo = { address: "51.77.68.111", port: 7789 };
    query.parsePacket(buildBasicPacket({ currentPlayers: 1, maxPlayers: 32 }), rinfo);
    query.parsePacket(
        buildPlayerPacket([
            buildPlayerEntry({ id: 0, name: "Red", score: 1, team: 32 }),
            buildPlayerEntry({ id: 0, name: "Blue", score: 0, team: 64 }),
            buildPlayerEntry({ id: 256, name: "Veteran", ping: 320, score: 412, team: 32 })
        ]),
        rinfo
    );

    const veteran = query.responses[0].data.players.find((p) => p.id === 256);
    assert.ok(veteran);
    assert.match(veteran.name, /Veteran/);
    assert.equal(veteran.ping, 320);
    assert.equal(veteran.score, 412);
});

test("Response with basic + player packet but connecting player flushes instead of timing out, while silent server times out", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    // Query 1: server answers basic (currentPlayers = 4) and 1 player packet (only 2 players replicated yet)
    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, false);
    const rinfo = { address: "51.77.68.111", port: 7789 };
    query.parsePacket(buildBasicPacket({ currentPlayers: 4, maxPlayers: 32 }), rinfo);
    query.parsePacket(
        buildPlayerPacket([
            buildPlayerEntry({ id: 1, name: "P1", score: 5, team: 0 }),
            buildPlayerEntry({ id: 2, name: "P2", score: 3, team: 0 })
        ]),
        rinfo
    );

    // Query 2: completely silent server
    await query.getFullServer("51.77.68.112", 7788, mocks.mockChannel, false);

    // Backdate timestamps past responseTimeout and wait for next tick
    for (const r of query.responses) {
        r.timeStamp -= 10;
    }
    await new Promise((r) => setTimeout(r, 1200));

    assert.equal(mocks.sentMessages.length, 2);
    const embedMsg = mocks.sentMessages.find((m) => typeof m === "object" && m.embeds);
    const timeoutMsg = mocks.sentMessages.find((m) => typeof m === "string");
    assert.ok(embedMsg, "Partial response that received both basic and player packets should send embed");
    assert.match(timeoutMsg, /51\.77\.68\.112:7788.*Timed Out/);
});

test("Truncated or malformed UDP packets do not throw in parsePacket", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, false);
    const rinfo = { address: "51.77.68.111", port: 7789 };

    assert.doesNotThrow(() => {
        query.parsePacket(Buffer.from([]), rinfo);
        query.parsePacket(Buffer.from([0x80, 0x00, 0x00]), rinfo);
        query.parsePacket(Buffer.from([0x80, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]), rinfo);
        query.parsePacket(Buffer.from([0x80, 0x00, 0x00, 0x00, 0x02, 0x01, 0x00, 0x00, 0x00, 0x05, 0x41]), rinfo);
    });
});

test("Spectators in first player packet do not trigger premature completion before second player packet", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, true);
    const rinfo = { address: "51.77.68.111", port: 7789 };

    query.parsePacket(buildBasicPacket({ currentPlayers: 4, maxPlayers: 32 }), rinfo);
    query.parsePacket(
        buildPlayerPacket([
            buildPlayerEntry({ id: 0, name: "Red", score: 1, team: 32 }),
            buildPlayerEntry({ id: 0, name: "Blue", score: 1, team: 64 }),
            buildPlayerEntry({ id: 1, name: "Active1", team: 32 }),
            buildPlayerEntry({ id: 2, name: "Active2", team: 64 }),
            buildPlayerEntry({ id: 3, name: "Spec1", team: 0 }),
            buildPlayerEntry({ id: 4, name: "Spec2", team: 0 })
        ]),
        rinfo
    );

    assert.equal(query.responses[0].bGotAllData, false);

    query.parsePacket(
        buildPlayerPacket([
            buildPlayerEntry({ id: 5, name: "Active3", team: 32 }),
            buildPlayerEntry({ id: 6, name: "Active4", team: 64 })
        ]),
        rinfo
    );

    assert.equal(query.responses[0].bGotAllData, true);
});

test("Auto-query recovers when previous Discord auto message was deleted (code 10008)", async (t) => {
    const mocks = createMocks();
    let savedMsgId = null;
    mocks.mockServers.setAutoMessageId = (_ip, _port, msgId) => {
        savedMsgId = msgId;
    };
    mocks.mockChannel.messages.fetch = async () => {
        const err = new Error("Unknown Message");
        err.code = 10008;
        throw err;
    };

    const query = await createTestQuery(mocks, t);
    await query.getFullServer("51.77.68.111", 7788, mocks.mockChannel, true);
    const rinfo = { address: "51.77.68.111", port: 7789 };
    query.parsePacket(buildBasicPacket({ currentPlayers: 0, maxPlayers: 32 }), rinfo);

    await new Promise((r) => setTimeout(r, 30));

    assert.equal(mocks.sentMessages.length, 1);
    assert.equal(savedMsgId, "msg-1");
});

test("getServerBasic resolves hostname into r.ip so basic ping matches rinfo.address", async (t) => {
    const mocks = createMocks();
    const query = await createTestQuery(mocks, t);

    await query.getServerBasic("localhost", 7788);
    assert.equal(query.responses.length, 1);
    const resolvedIp = query.responses[0].ip;
    assert.match(resolvedIp, /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);

    query.parsePacket(buildBasicPacket({ currentPlayers: 1, maxPlayers: 16 }), { address: resolvedIp, port: 7789 });
    assert.equal(query.responses[0].bGotAllData, true);
    assert.equal(mocks.updatedServerInfo.length, 1);
    assert.equal(mocks.updatedServerInfo[0].ip, "localhost");
});
