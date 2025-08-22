// main.ts — Deno Deploy (no Node, no packages)
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

// === Environment config ===
const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const SECRET_TOKEN = Deno.env.get("SECRET_TOKEN")!;
const BASE_URL = Deno.env.get("BASE_URL") ?? ""; // optional if PAPER_MAP is used
const PAPER_MAP_RAW = Deno.env.get("PAPER_MAP") ?? ""; // optional JSON

if (!BOT_TOKEN || !SECRET_TOKEN) {
  console.error("Missing TELEGRAM_BOT_TOKEN or SECRET_TOKEN environment variables.");
}

type SubjectCode = "chemistry" | "physics" | "maths";
const SUBJECT_LABELS: Record<SubjectCode, string> = {
  chemistry: "Chemistry",
  physics:   "Physics",
  maths:     "Maths",
};

const GRADES = ["9", "10", "11", "12"] as const;
type Grade = typeof GRADES[number];

// Optional JSON mapping example (put this JSON string into PAPER_MAP env var)
// {
//   "9": {
//     "maths":   { "2024": "https://.../class9_maths_2024_qp.pdf", "2023": "...", "2022": "..." },
//     "physics": { "2024": "https://.../class9_physics_2024.pdf",  "2023": "...", "2022": "..." },
//     "chemistry": { "2024": "https://.../...", "2023": "...", "2022": "..." }
//   },
//   "10": { ... },
//   "11": { ... },
//   "12": { ... }
// }
let PAPER_MAP: Record<string, Record<string, Record<string, string>>> | null = null;
try { if (PAPER_MAP_RAW) PAPER_MAP = JSON.parse(PAPER_MAP_RAW); } catch { PAPER_MAP = null; }

// === HTTP server ===
serve(async (req: Request) => {
  const url = new URL(req.url);

  // Health check
  if (req.method === "GET") {
    return new Response("✅ Telegram Question Papers bot (Deno Deploy) is running.", { status: 200 });
  }

  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

  // Verify Telegram webhook secret
  const secret = req.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!secret || secret !== SECRET_TOKEN) return new Response("Unauthorized", { status: 401 });

  // Parse update
  let update: any;
  try { update = await req.json(); }
  catch { return new Response("Bad Request: invalid JSON", { status: 400 }); }

  // Handle message or callback query
  try {
    if (update.message) {
      await onMessage(update.message);
    } else if (update.callback_query) {
      await onCallbackQuery(update.callback_query);
    }
  } catch (e) {
    console.error("Handler error:", e);
  }

  return new Response("ok", { status: 200 });
});

// === Handlers ===
async function onMessage(msg: any) {
  const chatId = msg.chat?.id;
  const text = (msg.text ?? "").trim();

  if (!chatId) return;

  if (text === "/start" || text === "/help") {
    const intro =
      "*Question Papers Bot*\n" +
      "Select your *Class* (9–12), then *Subject*. You'll get the *last 3 years* papers.\n\n" +
      "_Optimized for low latency & bandwidth._";
    await sendMessage(chatId, intro, { inline_keyboard: gradeKeyboard() });
    return;
  }

  // If user typed anything else, show the grade menu
  await sendMessage(chatId, "Choose your *Class*:", { inline_keyboard: gradeKeyboard() });
}

async function onCallbackQuery(q: any) {
  const id = q.id;
  const data: string = q.data ?? "";
  const msg = q.message;
  const chatId = msg?.chat?.id;
  const messageId = msg?.message_id;

  // Acknowledge quickly (no popup text)
  await answerCallbackQuery(id);

  if (!chatId || !messageId) return;

  // Routes: g:<grade> | s:<grade>:<subject> | back:grades | back:subs:<grade>
  if (data.startsWith("g:")) {
    const grade = data.split(":")[1] as Grade;
    if (!GRADES.includes(grade)) return;
    const text = `Class *${grade}* selected.\nNow pick a *Subject*:`;
    await editMessageText(chatId, messageId, text, { inline_keyboard: subjectKeyboard(grade) });
    return;
  }

  if (data.startsWith("s:")) {
    const [, grade, subject] = data.split(":");
    if (!GRADES.includes(grade as Grade)) return;
    if (!isSubject(subject)) return;

    const years = lastNYears(3); // e.g., [2024, 2023, 2022]
    const links = years.map(y => resolvePaperUrl(grade as Grade, subject as SubjectCode, String(y))).filter(Boolean) as string[];

    if (links.length !== years.length) {
      const warn = "_Some paper links are not configured. Please check your BASE_URL or PAPER_MAP._";
      await editMessageText(chatId, messageId,
        `Class *${grade}* • *${SUBJECT_LABELS[subject as SubjectCode]}*\n${warn}`,
        { inline_keyboard: backToSubjectsKeyboard(grade as Grade) });
      return;
    }

    const text =
      `Class *${grade}* • *${SUBJECT_LABELS[subject as SubjectCode]}*\n` +
      `Here are the last *3 years* question papers:\n\n` +
      years.map((y, i) => `• [${y}](${escapeMdLink(links[i])})`).join("\n") +
      `\n\n_Tap a year to download._`;

    // Single message with URL buttons (fewer API calls = faster)
    await editMessageText(chatId, messageId, text, {
      inline_keyboard: [
        years.map((y, i) => ({ text: String(y), url: links[i] })),
        [{ text: "← Back", callback_data: `back:subs:${grade}` }],
      ],
    });

    return;
  }

  if (data === "back:grades") {
    await editMessageText(chatId, messageId, "Choose your *Class*:", { inline_keyboard: gradeKeyboard() });
    return;
  }

  if (data.startsWith("back:subs:")) {
    const grade = data.split(":")[2] as Grade;
    await editMessageText(chatId, messageId, `Class *${grade}* selected.\nNow pick a *Subject*:`, {
      inline_keyboard: subjectKeyboard(grade),
    });
    return;
  }
}

// === UI builders ===
function gradeKeyboard() {
  // 2 x 2 grid (9–12)
  return [
    [{ text: "Class 9",  callback_data: "g:9" },  { text: "Class 10", callback_data: "g:10" }],
    [{ text: "Class 11", callback_data: "g:11" }, { text: "Class 12", callback_data: "g:12" }],
  ];
}

function subjectKeyboard(grade: Grade) {
  return [
    [{ text: "Chemistry", callback_data: `s:${grade}:chemistry` }],
    [{ text: "Physics",   callback_data: `s:${grade}:physics` }],
    [{ text: "Maths",     callback_data: `s:${grade}:maths` }],
    [{ text: "← Back",    callback_data: "back:grades" }],
  ];
}

function backToSubjectsKeyboard(grade: Grade) {
  return [[{ text: "← Back", callback_data: `back:subs:${grade}` }]];
}

// === Link resolution ===
function lastNYears(n: number) {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  // "last 3 years" = previous 1..3 (excludes current exam cycle)
  return Array.from({ length: n }, (_, i) => currentYear - (i + 1));
}

function isSubject(s: string): s is SubjectCode {
  return s === "chemistry" || s === "physics" || s === "maths";
}

function resolvePaperUrl(grade: Grade, subject: SubjectCode, year: string): string | null {
  // Priority 1: PAPER_MAP
  if (PAPER_MAP && PAPER_MAP[grade]?.[subject]?.[year]) {
    return PAPER_MAP[grade][subject][year];
  }
  // Priority 2: BASE_URL pattern: <BASE_URL>/<grade>/<subject>/<year>.pdf
  if (BASE_URL) {
    return `${BASE_URL}/${grade}/${subject}/${year}.pdf`;
  }
  return null;
}

// === Telegram API helpers ===
async function sendMessage(chatId: number, text: string, replyMarkup?: any) {
  return callBot("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: replyMarkup,
  });
}

async function editMessageText(chatId: number, messageId: number, text: string, replyMarkup?: any) {
  return callBot("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: replyMarkup,
  });
}

async function answerCallbackQuery(id: string, text?: string) {
  return callBot("answerCallbackQuery", { callback_query_id: id, text });
}

async function callBot(method: string, body: Record<string, unknown>) {
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (_e) {
    // ignore network/transient errors (Deno Deploy is ephemeral; keep it lean)
  }
}

// === Utils ===
function escapeMdLink(url: string) {
  // minimal escape for markdown URLs (inside [text](url))
  return url.replace(/\)/g, "%29").replace(/\(/g, "%28");
}
