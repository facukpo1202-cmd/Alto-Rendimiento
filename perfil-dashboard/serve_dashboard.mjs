import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 8765);
const host = process.env.HOST || (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const dataPath = process.env.DATA_PATH
  ? resolve(process.env.DATA_PATH)
  : join(root, "data", "dashboard-db.json");
const isProduction = Boolean(process.env.PORT);
const adminCode = process.env.ADMIN_CODE || (isProduction ? "" : "FACU2026");
const maxBodySize = 25 * 1024 * 1024;
const sessionTtlMs = 12 * 60 * 60 * 1000;
const sessions = new Map();
const defaultState = {
  profiles: [],
  registrations: [],
  checkins: [],
  coachWhatsapp: ""
};
const studentHiddenFields = new Set([
  "objective",
  "injuries",
  "restrictions",
  "availability",
  "coachNote",
  "studentPassword",
  "source"
]);
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp"
};

function normalizeText(value) {
  return String(value ?? "").trim().toLowerCase();
}

function normalizeEmail(value) {
  return normalizeText(value);
}

function normalizePhone(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function phonesMatch(a, b) {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  if (!left || !right) return false;
  return left === right || left.endsWith(right.slice(-10)) || right.endsWith(left.slice(-10));
}

function makeId(value) {
  return `${normalizeText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "registro"}-${Date.now().toString(36)}`;
}

function safeCompare(left, right) {
  const leftHash = createHash("sha256").update(String(left || "")).digest("hex");
  const rightHash = createHash("sha256").update(String(right || "")).digest("hex");
  return leftHash === rightHash;
}

function readState() {
  try {
    if (!existsSync(dataPath)) return structuredClone(defaultState);
    const parsed = JSON.parse(readFileSync(dataPath, "utf8"));
    return {
      ...defaultState,
      ...parsed,
      profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
      registrations: Array.isArray(parsed.registrations) ? parsed.registrations : [],
      checkins: Array.isArray(parsed.checkins) ? parsed.checkins : [],
      coachWhatsapp: typeof parsed.coachWhatsapp === "string" ? parsed.coachWhatsapp : ""
    };
  } catch {
    return structuredClone(defaultState);
  }
}

function writeState(state) {
  mkdirSync(dirname(dataPath), { recursive: true });
  writeFileSync(dataPath, JSON.stringify({ ...defaultState, ...state }, null, 2), "utf8");
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBodySize) {
        reject(new Error("Payload too large"));
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

async function readJsonBody(request) {
  const body = await readRequestBody(request);
  return body ? JSON.parse(body) : {};
}

function createSession(session) {
  const token = randomBytes(32).toString("hex");
  sessions.set(token, { ...session, expiresAt: Date.now() + sessionTtlMs });
  return token;
}

function readSession(request) {
  const header = request.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + sessionTtlMs;
  return { token, session };
}

function publicSession(session) {
  if (session.role === "admin") return { role: "admin" };
  return {
    role: "student",
    profileId: session.profileId,
    email: session.email || "",
    whatsapp: session.whatsapp || ""
  };
}

function sanitizeProfileForStudent(profile) {
  const safe = { ...profile };
  for (const field of studentHiddenFields) {
    delete safe[field];
  }
  return safe;
}

function stateForSession(state, session) {
  if (session.role === "admin") return state;
  const profile = state.profiles.find((item) => item.id === session.profileId);
  return {
    profiles: profile ? [sanitizeProfileForStudent(profile)] : [],
    registrations: [],
    checkins: state.checkins.filter((checkin) => checkin.profileId === session.profileId),
    coachWhatsapp: state.coachWhatsapp || ""
  };
}

function findRegistration(state, email, whatsapp) {
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhone(whatsapp);
  return state.registrations.find(
    (item) =>
      (cleanEmail && normalizeEmail(item.email) === cleanEmail) ||
      (cleanPhone && phonesMatch(item.whatsapp, cleanPhone))
  );
}

function findProfileForStudent(state, email, whatsapp, registration) {
  if (registration?.linkedProfileId) {
    const linked = state.profiles.find((profile) => profile.id === registration.linkedProfileId);
    if (linked) return linked;
  }

  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhone(whatsapp);
  return state.profiles.find((profile) => {
    const profileEmail = normalizeEmail(profile.email);
    const profilePhone = profile.whatsapp || profile.phone;
    return (cleanEmail && profileEmail === cleanEmail) || (cleanPhone && phonesMatch(profilePhone, cleanPhone));
  });
}

function upsertRegistration(state, email, whatsapp, password, linkedProfileId = "") {
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhone(whatsapp);
  const existing = state.registrations.find(
    (item) =>
      (linkedProfileId && item.linkedProfileId === linkedProfileId) ||
      (cleanEmail && normalizeEmail(item.email) === cleanEmail) ||
      (cleanPhone && phonesMatch(item.whatsapp, cleanPhone))
  );
  const payload = {
    id: existing?.id || makeId(cleanEmail || cleanPhone || "registro"),
    email: cleanEmail,
    whatsapp: cleanPhone || existing?.whatsapp || "",
    password: password || existing?.password || "",
    linkedProfileId: linkedProfileId || existing?.linkedProfileId || "",
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  if (existing) {
    state.registrations = state.registrations.map((item) => (item.id === existing.id ? payload : item));
  } else {
    state.registrations = [payload, ...state.registrations];
  }

  return payload;
}

function mergeStudentCheckins(current, incoming, profileId) {
  const incomingOwn = Array.isArray(incoming)
    ? incoming.filter((checkin) => checkin && checkin.profileId === profileId)
    : [];
  const others = current.checkins.filter((checkin) => checkin.profileId !== profileId);
  const ownById = new Map(
    current.checkins
      .filter((checkin) => checkin.profileId === profileId)
      .map((checkin) => [checkin.id, checkin])
  );

  for (const checkin of incomingOwn) {
    ownById.set(checkin.id || makeId("checkin"), {
      ...checkin,
      profileId
    });
  }

  current.checkins = [...others, ...ownById.values()];
}

function authPayload(state, token, session) {
  return {
    token,
    session: publicSession(session),
    state: stateForSession(state, session)
  };
}

async function handleAdminLogin(request, response) {
  const body = await readJsonBody(request);
  if (!adminCode) {
    sendJson(response, 503, { error: "Falta configurar ADMIN_CODE en el hosting." });
    return;
  }
  if (!safeCompare(body.adminCode, adminCode)) {
    sendJson(response, 401, { error: "Clave incorrecta." });
    return;
  }

  const state = readState();
  const session = { role: "admin" };
  const token = createSession(session);
  sendJson(response, 200, authPayload(state, token, session));
}

async function handleStudentLogin(request, response) {
  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  const whatsapp = normalizePhone(body.whatsapp);
  const password = String(body.password || "");

  if (!email || !password) {
    sendJson(response, 400, { error: "Agrega Gmail y contrasena para ingresar." });
    return;
  }

  const state = readState();
  const registration = findRegistration(state, email, whatsapp);
  const profile = findProfileForStudent(state, email, whatsapp, registration);
  const expectedPassword = registration?.password || profile?.studentPassword || "";

  if (expectedPassword && !safeCompare(password, expectedPassword)) {
    sendJson(response, 401, { error: "La contrasena no coincide con este Gmail o WhatsApp." });
    return;
  }

  if (!profile) {
    upsertRegistration(state, email, whatsapp, expectedPassword || password, "");
    writeState(state);
    sendJson(response, 202, {
      pending: true,
      message:
        "Tu registro quedo guardado, pero todavia no hay un perfil vinculado. Avisale al profe para que lo apruebe."
    });
    return;
  }

  if (!profile.email || !profile.whatsapp) {
    profile.email = profile.email || email;
    profile.whatsapp = profile.whatsapp || whatsapp;
    profile.updatedAt = new Date().toISOString();
  }
  upsertRegistration(state, email, whatsapp, expectedPassword || password, profile.id);
  writeState(state);

  const session = { role: "student", profileId: profile.id, email, whatsapp };
  const token = createSession(session);
  sendJson(response, 200, authPayload(state, token, session));
}

async function handleStateWrite(request, response, session) {
  const body = await readJsonBody(request);
  const current = readState();

  if (session.role === "admin") {
    writeState({
      profiles: Array.isArray(body.profiles) ? body.profiles : [],
      registrations: Array.isArray(body.registrations) ? body.registrations : [],
      checkins: Array.isArray(body.checkins) ? body.checkins : [],
      coachWhatsapp: typeof body.coachWhatsapp === "string" ? body.coachWhatsapp : ""
    });
    const next = readState();
    sendJson(response, 200, { session: publicSession(session), state: stateForSession(next, session) });
    return;
  }

  mergeStudentCheckins(current, body.checkins, session.profileId);
  writeState(current);
  sendJson(response, 200, { session: publicSession(session), state: stateForSession(current, session) });
}

async function handleApi(request, response, pathname) {
  try {
    if (pathname === "/api/health") {
      sendJson(response, 200, { ok: true });
      return true;
    }

    if (pathname === "/api/admin/login" && request.method === "POST") {
      await handleAdminLogin(request, response);
      return true;
    }

    if (pathname === "/api/student/login" && request.method === "POST") {
      await handleStudentLogin(request, response);
      return true;
    }

    const auth = readSession(request);
    if (!auth) {
      sendJson(response, 401, { error: "Sesion requerida." });
      return true;
    }

    if (pathname === "/api/me" && request.method === "GET") {
      const state = readState();
      sendJson(response, 200, authPayload(state, auth.token, auth.session));
      return true;
    }

    if (pathname === "/api/state" && request.method === "GET") {
      const state = readState();
      sendJson(response, 200, stateForSession(state, auth.session));
      return true;
    }

    if (pathname === "/api/state" && request.method === "PUT") {
      await handleStateWrite(request, response, auth.session);
      return true;
    }

    sendJson(response, 404, { error: "Not found" });
    return true;
  } catch (error) {
    sendJson(response, error.message === "Payload too large" ? 413 : 400, { error: error.message });
    return true;
  }
}

function serveStatic(request, response, pathname) {
  const cleanPath = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  let filePath = join(root, cleanPath === "/" ? "index.html" : cleanPath);

  if (!filePath.startsWith(root) || !existsSync(filePath)) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  if (statSync(filePath).isDirectory()) {
    filePath = join(filePath, "index.html");
  }

  response.writeHead(200, {
    "Content-Type": types[extname(filePath).toLowerCase()] || "application/octet-stream"
  });
  createReadStream(filePath).pipe(response);
}

createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", `http://${host}:${port}`);
  if (requestUrl.pathname.startsWith("/api/")) {
    await handleApi(request, response, requestUrl.pathname);
    return;
  }
  serveStatic(request, response, requestUrl.pathname);
}).listen(port, host, () => {
  console.log(`Dashboard listo en http://${host}:${port}/`);
});
