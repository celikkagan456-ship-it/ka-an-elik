const express = require("express");
const TelegramBot = require("node-telegram-bot-api");

const app = express();
const PORT = process.env.PORT || 3000;
const PANEL_PASSWORD = process.env.PANEL_PASSWORD || "ruhi123";

app.use(express.json({ limit: "100kb" }));
app.use(express.static("public"));

function checkPassword(req, res, next) {
  const password = req.headers["x-panel-password"];

  if (password !== PANEL_PASSWORD) {
    return res.status(401).json({
      error: "Panel şifresi hatalı."
    });
  }

  next();
}

app.get("/api/check", checkPassword, (req, res) => {
  res.json({ success: true });
});

app.post("/api/bot/send", checkPassword, async (req, res) => {
  const { token, chatId, text } = req.body || {};

  if (!token || !chatId || !text) {
    return res.status(400).json({
      error: "Token, Chat ID ve mesaj gereklidir."
    });
  }

  if (
    typeof token !== "string" ||
    typeof chatId !== "string" ||
    typeof text !== "string" ||
    token.length > 200 ||
    chatId.length > 100 ||
    text.length > 4000
  ) {
    return res.status(400).json({
      error: "Girilen bilgiler geçersiz veya çok uzun."
    });
  }

  try {
    const bot = new TelegramBot(token);
    const result = await bot.sendMessage(chatId, text);

    return res.json({
      success: true,
      messageId: result.message_id
    });
  } catch (error) {
    return res.status(400).json({
      error: error.message || "Telegram mesajı gönderilemedi."
    });
  }
});

app.get("/health", (req, res) => {
  res.send("Sistem çalışıyor.");
});

app.listen(PORT, () => {
  console.log(`Panel çalışıyor: ${PORT}`);
});