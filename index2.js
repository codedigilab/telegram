// Vanilla JS Telegram Bot with hardcoded token
// Replace with your token ↓
const TOKEN = "8338258519:AAFTsjJ3q5M0AYQm3vuu-4GFyl12u0kYFUY";  // <--- Put your token here
// index.js — Telegram bot (vanilla JS), sample PDF + read-only feel
// Run: node index.js

const BASE = `https://api.telegram.org/bot${TOKEN}`;

// Protect messages/media from forwarding & saving inside Telegram UI
const PROTECT = true;

// Sample PDF (demo). Replace with your real links later if you want.
const SAMPLE_PDF = "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";

// Subjects shown to the user
const SUBJECTS = ["Chemistry", "Physics", "Maths"];

// Pre-filled with sample PDF for last 3 years so it works out of the box
const yearsFor = () => {
  const y = new Date().getFullYear();
  return [y, y - 1, y - 2];
};
const YRS = yearsFor();

// Helper to build a subject-year map with the same sample pdf
const sampleYears = () => ({ [YRS[0]]: SAMPLE_PDF, [YRS[1]]: SAMPLE_PDF, [YRS[2]]: SAMPLE_PDF });

// Files map (grades 9–12 × subjects → last 3 years)
const FILES = {
  "9":  { Chemistry: sampleYears(), Physics: sampleYears(), Maths: sampleYears() },
  "10": { Chemistry: sampleYears(), Physics: sampleYears(), Maths: sampleYears() },
  "11": { Chemistry: sampleYears(), Physics: sampleYears(), Maths: sampleYears() },
  "12": { Chemistry: sampleYears(), Physics: sampleYears(), Maths: sampleYears() },
};

// ====== Lightweight bot core (no deps) ======
const state = new Map();

const api = async (method, payload) => {
  const res = await fetch(`${BASE}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!data.ok) console.error("API error:", method, data);
  return data.result;
};

const keyboard = (rows) => ({
  keyboard: rows.map(r => r.map(text => ({ text }))),
  resize_keyboard: true, one_time_keyboard: false,
});
const inline = (rows) => ({
  inline_keyboard: rows.map(r => r.map(btn => ({ text: btn.text, callback_data: btn.data }))),
});

const send = (chat_id, text, extra = {}) =>
  api("sendMessage", { chat_id, text, protect_content: PROTECT, ...extra });

const sendDoc = (chat_id, url, caption = "") =>
  api("sendDocument", { chat_id, document: url, caption, protect_content: PROTECT });

const GRADE_ROWS = [["9", "10", "11", "12"]];

const askGrade = (chat_id) =>
  send(chat_id, "Choose your class (grade):", { reply_markup: keyboard(GRADE_ROWS) });

const askSubject = (chat_id, grade) =>
  send(chat_id, `Class ${grade} selected.\nNow pick a subject:`, {
    reply_markup: keyboard([SUBJECTS])
  });

const showPapers = async (chat_id, grade, subject) => {
  const rows = [];
  for (const yr of YRS) {
    const url = FILES?.[grade]?.[subject]?.[yr];
    if (url && url.trim()) {
      rows.push([{ text: `${subject} ${yr}`, data: `paper|${grade}|${subject}|${yr}` }]);
    }
  }
  if (!rows.length) {
    await send(chat_id, `No files configured for Class ${grade} ${subject}.`);
    return;
  }
  await send(chat_id, `Choose a paper:`, { reply_markup: inline(rows) });
};

const handleText = async (msg) => {
  const chat_id = msg.chat.id;
  const text = (msg.text || "").trim();

  if (text === "/start" || text === "/restart") {
    state.delete(chat_id);
    await send(chat_id, "Welcome! 📚 Pick your class, then subject to view last 3 years' papers.");
    return askGrade(chat_id);
  }

  if (["9", "10", "11", "12"].includes(text)) {
    state.set(chat_id, { grade: text });
    return askSubject(chat_id, text);
  }

  if (SUBJECTS.includes(text)) {
    const s = state.get(chat_id) || {};
    if (!s.grade) {
      state.set(chat_id, { subject: text });
      await send(chat_id, "Subject noted. Now choose your class:");
      return askGrade(chat_id);
    }
    s.subject = text;
    state.set(chat_id, s);
    return showPapers(chat_id, s.grade, s.subject);
  }

  return send(chat_id, "Use /start, then choose class and subject.");
};

const handleCallback = async (cq) => {
  const { id, data, message } = cq;
  const chat_id = message.chat.id;
  api("answerCallbackQuery", { callback_query_id: id });

  if (data?.startsWith("paper|")) {
    const [_, grade, subject, year] = data.split("|");
    const url = FILES?.[grade]?.[subject]?.[Number(year)];
    if (url && url.trim()) {
      // Opens in Telegram’s built-in PDF viewer; forwarding/saving is blocked by PROTECT
      await sendDoc(chat_id, url, `Class ${grade} • ${subject} • ${year}`);
    } else {
      await send(chat_id, "File not found.");
    }
    state.delete(chat_id);
    return askGrade(chat_id);
  }
};

let offset = 0;
(async function poll() {
  while (true) {
    try {
      const updates = await api("getUpdates", { timeout: 50, offset, allowed_updates: ["message","callback_query"] }) || [];
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message) await handleText(u.message);
        else if (u.callback_query) await handleCallback(u.callback_query);
      }
    } catch (e) {
      console.error("Polling error:", e?.message || e);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
})();
