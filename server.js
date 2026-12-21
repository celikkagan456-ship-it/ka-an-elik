const express = require("express");
const bodyParser = require("body-parser");
const TelegramBot = require("node-telegram-bot-api");
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(bodyParser.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const DATA_DIR = path.join(__dirname, "data");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Aktif çalışan her bir birim Map içinde id ile ayrı tutulur
const workers = new Map();
let logs = [];

function log(msg) {
    const time = new Date().toLocaleTimeString("tr-TR");
    const line = `[${time}] ${msg}`;
    console.log(line);
    logs.push(line);
    if (logs.length > 200) logs.shift();
}

function normalizeList(input, splitLines = false) {
    if (!input) return [];
    const regex = splitLines ? /\r?\n|,/ : /,/;
    if (typeof input === "string") {
        return input.split(regex).map(i => i.trim()).filter(Boolean);
    }
    if (Array.isArray(input)) {
        return input.map(i => String(i).trim()).filter(Boolean);
    }
    return [];
}

function parsePeer(rawPeer) {
    const val = String(rawPeer).trim();
    if (/^-?\d+$/.test(val)) {
        try { return BigInt(val); } catch { return Number(val); }
    }
    return val;
}

function readSavedConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
        }
    } catch (e) {}
    return { apiId: "", apiHash: "", bots: [], userbots: [] };
}

function writeSavedConfig(data) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2), "utf8");
}

async function stopWorker(id) {
    const w = workers.get(id);
    if (!w) return false;

    w.running = false;
    if (w.timer) {
        clearTimeout(w.timer);
        w.timer = null;
    }
    if (w.type === "userbot" && w.client) {
        try { await w.client.disconnect(); } catch (e) {}
    }
    workers.delete(id);
    log(`Durduruldu: ${w.label}`);
    return true;
}

async function startSingleWorker(item, apiId, apiHash) {
    const id = String(item.id || "").trim();
    const mode = item.mode === "userbot" ? "userbot" : "bot";
    const chatList = normalizeList(item.chatId, false);
    const messageList = normalizeList(item.messages, true);
    const waitSeconds = Math.max(1, Number(item.delay) || 3);

    if (!id) throw new Error("Geçersiz kart ID.");
    if (chatList.length === 0 || messageList.length === 0) {
        throw new Error("Chat ID veya mesaj havuzu boş.");
    }

    // Aynı kart zaten çalışıyorsa önce temiz kapat
    if (workers.has(id)) {
        await stopWorker(id);
    }

    const worker = {
        id,
        type: mode,
        label: id,
        chatList,
        rawChatList: chatList,
        messageList,
        messageIndex: 0,
        waitSeconds,
        running: true,
        timer: null,
        bot: null,
        client: null
    };

    if (mode === "bot") {
        const token = String(item.token || "").trim();
        if (!token) throw new Error("Bot token boş.");

        const bot = new TelegramBot(token, { polling: false });
        const me = await bot.getMe();
        worker.bot = bot;
        worker.label = `[BOT] @${me.username}`;
    } else {
        const sessionString = String(item.sessionString || "").trim();
        const finalApiId = Number(apiId || process.env.TG_API_ID);
        const finalApiHash = String(apiHash || process.env.TG_API_HASH || "").trim();

        if (!sessionString) throw new Error("Session string boş.");
        if (!finalApiId || !finalApiHash) {
            throw new Error("API ID ve API Hash girilmeli.");
        }

        const client = new TelegramClient(new StringSession(sessionString), finalApiId, finalApiHash, {
            connectionRetries: 5
        });
        await client.connect();
        const authorized = await client.isUserAuthorized();
        if (!authorized) {
            await client.disconnect();
            throw new Error("Session yetkili değil.");
        }
        const me = await client.getMe();
        const tag = me?.username ? `@${me.username}` : (me?.firstName || id);
        worker.client = client;
        worker.label = `[USER] ${tag}`;
        worker.chatList = chatList.map(parsePeer);
    }

    workers.set(id, worker);
    log(`Başlatıldı: ${worker.label} (${chatList.length} hedef, ${messageList.length} mesaj, ${waitSeconds} sn)`);

    async function cycle() {
        if (!worker.running) return;
        const msg = worker.messageList[worker.messageIndex];

        for (let i = 0; i < worker.chatList.length; i++) {
            if (!worker.running) break;
            const target = worker.chatList[i];
            const rawTarget = worker.rawChatList[i];
            try {
                if (worker.type === "bot") {
                    await worker.bot.sendMessage(target, msg);
                } else {
                    await worker.client.sendMessage(target, { message: msg });
                }
                log(`${worker.label} -> ${rawTarget}: ${msg}`);
            } catch (err) {
                log(`Hata [${worker.label} -> ${rawTarget}]: ${err.message}`);
            }
        }

        worker.messageIndex = (worker.messageIndex + 1) % worker.messageList.length;
        if (worker.running) {
            worker.timer = setTimeout(cycle, worker.waitSeconds * 1000);
        }
    }

    worker.timer = setTimeout(cycle, waitSeconds * 1000);
    return { id, label: worker.label };
}

// AYAR KAYDET / GETİR
app.get("/config", (req, res) => {
    res.json(readSavedConfig());
});

app.post("/config", (req, res) => {
    try {
        writeSavedConfig(req.body || {});
        res.json({ status: "saved" });
    } catch (err) {
        res.status(500).json({ status: "error", message: err.message });
    }
});

// TEKİL BAŞLAT / DURDUR
app.post("/start-one", async (req, res) => {
    try {
        const { item, apiId, apiHash } = req.body;
        const info = await startSingleWorker(item, apiId, apiHash);
        res.json({ status: "started", ...info });
    } catch (err) {
        log(`Başlatma hatası: ${err.message}`);
        res.json({ status: "error", message: err.message });
    }
});

app.post("/stop-one", async (req, res) => {
    const { id } = req.body;
    await stopWorker(String(id || ""));
    res.json({ status: "stopped", id });
});

// TOPLU DURDUR
app.post("/stop-all", async (req, res) => {
    const ids = Array.from(workers.keys());
    for (const id of ids) {
        await stopWorker(id);
    }
    log("Tüm aktif birimler durduruldu.");
    res.json({ status: "stopped_all" });
});

// DURUM + LOG
app.get("/logs", (req, res) => {
    const activeIds = Array.from(workers.keys());
    res.json({ logs, activeIds });
});

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
    console.log("Server çalışıyor: " + PORT);
});
