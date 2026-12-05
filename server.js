"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const FEE_PER_STUDENT = 150;
const MAX_BODY_BYTES = 1024 * 1024;
const SESSION_COOKIE = "mirror_admin_session";
const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_ADMIN_LOGIN_ATTEMPTS = 8;
const EVENT_LIMITS = new Map([
  ["Quiz", 2],
  ["Paper Presentation", 2],
  ["Web Designing", 2],
  ["Solo Dance", 1],
  ["Group Dance", 7],
  ["Short Film", 2]
]);
const PUBLIC_FILES = new Map([
  ["/", ["spot-reg.html", "text/html; charset=utf-8"]],
  ["/spot-reg.html", ["spot-reg.html", "text/html; charset=utf-8"]],
  ["/admin", ["admin.html", "text/html; charset=utf-8"]],
  ["/admin.html", ["admin.html", "text/html; charset=utf-8"]],
  ["/registration.js", ["registration.js", "text/javascript; charset=utf-8"]],
  ["/admin.js", ["admin.js", "text/javascript; charset=utf-8"]],
  ["/export-utils.js", ["export-utils.js", "text/javascript; charset=utf-8"]],
  ["/college-seal.png", ["college-seal.png", "image/png"]],
  ["/mirror-header-logo.png", ["mirror-header-logo.png", "image/png"]],
  ["/mirror-invitation.png", ["mirror-invitation.png", "image/png"]],
  ["/mirror-logo.png", ["mirror-logo.png", "image/png"]],
  ["/college-crest.png", ["college-crest.png", "image/png"]],
  ["/mirror-poster.png", ["mirror-poster.png", "image/png"]]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeText(value) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

function normalizePhone(value) {
  let digits = value.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (!/^[6-9]\d{9}$/.test(digits)) {
    throw new HttpError(400, "Each student needs a valid 10-digit Indian mobile number.");
  }
  return digits;
}

function readString(value, field, maximumLength) {
  if (typeof value !== "string") throw new HttpError(400, `${field} is required.`);
  const cleaned = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > maximumLength) {
    throw new HttpError(400, `${field} must be between 1 and ${maximumLength} characters.`);
  }
  return cleaned;
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let tooLarge = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(new HttpError(413, "Request body is too large."));
      }
    });
    request.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new HttpError(400, "Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, value, headers) {
  response.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }, headers || {}));
  response.end(JSON.stringify(value));
}

function isLoopback(address) {
  return address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1";
}

function checkSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "Invalid request origin.");
  }
  if (originHost !== request.headers.host) throw new HttpError(403, "Cross-origin requests are not allowed.");
}

function createSchema(database) {
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS colleges (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS participants (
      id INTEGER PRIMARY KEY,
      college_id INTEGER NOT NULL REFERENCES colleges(id),
      name TEXT NOT NULL,
      class_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      food_choice TEXT NOT NULL CHECK (food_choice IN ('Veg', 'Non-veg')),
      identity_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (college_id, identity_key)
    );
    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY,
      college_id INTEGER NOT NULL REFERENCES colleges(id),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('Cash', 'GPay')),
      upi_last_four TEXT,
      fee_due INTEGER NOT NULL CHECK (fee_due >= 0),
      created_at TEXT NOT NULL,
      CHECK (
        (payment_method = 'Cash' AND upi_last_four IS NULL) OR
        (payment_method = 'GPay' AND upi_last_four GLOB '[0-9][0-9][0-9][0-9]')
      )
    );
    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY,
      registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      event_name TEXT NOT NULL,
      team_number INTEGER NOT NULL CHECK (team_number BETWEEN 1 AND 10),
      UNIQUE (registration_id, event_name, team_number)
    );
    CREATE TABLE IF NOT EXISTS team_members (
      team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      participant_id INTEGER NOT NULL REFERENCES participants(id),
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 7),
      PRIMARY KEY (team_id, participant_id),
      UNIQUE (team_id, position)
    );
    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_participants_college ON participants(college_id);
    CREATE INDEX IF NOT EXISTS idx_registrations_college ON registrations(college_id);
    CREATE INDEX IF NOT EXISTS idx_team_members_participant ON team_members(participant_id);
  `);
}

function createPostgresSchema(pool) {
  return pool.query(`
    CREATE TABLE IF NOT EXISTS colleges (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS participants (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      college_id BIGINT NOT NULL REFERENCES colleges(id),
      name TEXT NOT NULL,
      class_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      food_choice TEXT NOT NULL CHECK (food_choice IN ('Veg', 'Non-veg')),
      identity_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (college_id, identity_key)
    );
    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY,
      college_id BIGINT NOT NULL REFERENCES colleges(id),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('Cash', 'GPay')),
      upi_last_four TEXT,
      fee_due INTEGER NOT NULL CHECK (fee_due >= 0),
      created_at TEXT NOT NULL,
      CHECK (
        (payment_method = 'Cash' AND upi_last_four IS NULL) OR
        (payment_method = 'GPay' AND upi_last_four ~ '^[0-9]{4}$')
      )
    );
    CREATE TABLE IF NOT EXISTS teams (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      event_name TEXT NOT NULL,
      team_number INTEGER NOT NULL CHECK (team_number BETWEEN 1 AND 10),
      UNIQUE (registration_id, event_name, team_number)
    );
    CREATE TABLE IF NOT EXISTS team_members (
      team_id BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      participant_id BIGINT NOT NULL REFERENCES participants(id),
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 7),
      PRIMARY KEY (team_id, participant_id),
      UNIQUE (team_id, position)
    );
    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      username TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_participants_college ON participants(college_id);
    CREATE INDEX IF NOT EXISTS idx_registrations_college ON registrations(college_id);
    CREATE INDEX IF NOT EXISTS idx_team_members_participant ON team_members(participant_id);
  `);
}

function postgresSql(sql) {
  let parameterIndex = 0;
  return sql.replace(/\?/g, () => `$${++parameterIndex}`);
}

function validateSubmission(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Registration details are required.");
  }
  const collegeName = readString(body.collegeName, "College name", 120);
  if (!Array.isArray(body.eventRegistrations) || body.eventRegistrations.length < 1 ||
      body.eventRegistrations.length > EVENT_LIMITS.size) {
    throw new HttpError(400, "Choose at least one valid event.");
  }
  if (body.paymentMethod !== "Cash" && body.paymentMethod !== "GPay") {
    throw new HttpError(400, "Choose Cash or GPay.");
  }
  let upiLastFour = null;
  if (body.paymentMethod === "GPay") {
    if (typeof body.upiTransactionLastFour !== "string" || !/^\d{4}$/.test(body.upiTransactionLastFour)) {
      throw new HttpError(400, "Enter the last four digits of the UPI transaction ID.");
    }
    upiLastFour = body.upiTransactionLastFour;
  } else if (body.upiTransactionLastFour !== null && body.upiTransactionLastFour !== undefined && body.upiTransactionLastFour !== "") {
    throw new HttpError(400, "Cash registrations must not include UPI transaction digits.");
  }

  const eventNames = new Set();
  const identityKeys = new Set();
  const submittedFoodChoices = new Map();
  const registrations = body.eventRegistrations.map((eventRegistration) => {
    if (!eventRegistration || typeof eventRegistration !== "object" || !EVENT_LIMITS.has(eventRegistration.eventName)) {
      throw new HttpError(400, "One of the selected events is invalid.");
    }
    const eventName = eventRegistration.eventName;
    if (eventNames.has(eventName)) throw new HttpError(400, "An event cannot be submitted more than once.");
    eventNames.add(eventName);
    if (!Array.isArray(eventRegistration.teams) || eventRegistration.teams.length < 1 || eventRegistration.teams.length > 10) {
      throw new HttpError(400, `${eventName} must have between one and ten teams.`);
    }
    const eventIdentityKeys = new Set();
    const teams = eventRegistration.teams.map((team, teamIndex) => {
      if (!team || !Array.isArray(team.members) || team.members.length < 1 ||
          team.members.length > EVENT_LIMITS.get(eventName)) {
        throw new HttpError(400, `${eventName} team ${teamIndex + 1} has an invalid number of members.`);
      }
      const members = team.members.map((member) => {
        if (!member || typeof member !== "object") throw new HttpError(400, "Student details are required.");
        const name = readString(member.name, "Student name", 100);
        const className = readString(member.className, "Student class", 80);
        const phone = normalizePhone(readString(member.phone, "Student phone", 20));
        if (member.foodChoice !== "Veg" && member.foodChoice !== "Non-veg") {
          throw new HttpError(400, `Choose a valid food option for ${name}.`);
        }
        const identityKey = JSON.stringify([
          normalizeText(name),
          normalizeText(className),
          phone
        ]);
        const existingFoodChoice = submittedFoodChoices.get(identityKey);
        if (existingFoodChoice && existingFoodChoice !== member.foodChoice) {
          throw new HttpError(400, `${name} has conflicting food choices in this registration.`);
        }
        submittedFoodChoices.set(identityKey, member.foodChoice);
        if (eventIdentityKeys.has(identityKey)) {
          throw new HttpError(400, `${name} appears more than once in ${eventName}.`);
        }
        eventIdentityKeys.add(identityKey);
        identityKeys.add(identityKey);
        return { name, className, phone, foodChoice: member.foodChoice, identityKey };
      });
      return { members };
    });
    return { eventName, teams };
  });
  return { collegeName, registrations, paymentMethod: body.paymentMethod, upiLastFour, identityKeys };
}

function createServer(options) {
  const hasRemoteAdminOption = options && Object.prototype.hasOwnProperty.call(options, "remoteAdmin");
  const remoteAdminConfig = hasRemoteAdminOption
    ? options.remoteAdmin
    : process.env.REMOTE_ADMIN_ENABLED === "true"
      ? {
          username: process.env.ADMIN_USERNAME || "1234",
          password: process.env.ADMIN_PASSWORD
        }
      : null;
  const remoteAdminEnabled = Boolean(remoteAdminConfig);
  let remoteAdminUsername = "";
  let remoteAdminSalt = null;
  let remoteAdminHash = null;
  if (remoteAdminEnabled) {
    if (!remoteAdminConfig || typeof remoteAdminConfig !== "object" ||
        typeof remoteAdminConfig.username !== "string" ||
        !/^[a-zA-Z0-9._-]{3,40}$/.test(remoteAdminConfig.username)) {
      throw new Error("Hosted admin username must be 3–40 letters, numbers, dots, underscores or hyphens.");
    }
    if (typeof remoteAdminConfig.password !== "string" ||
        remoteAdminConfig.password.length < 12 ||
        remoteAdminConfig.password.length > 200) {
      throw new Error("Hosted admin password must be between 12 and 200 characters.");
    }
    remoteAdminUsername = remoteAdminConfig.username;
    remoteAdminSalt = crypto.randomBytes(16);
    remoteAdminHash = crypto.scryptSync(
      remoteAdminConfig.password,
      remoteAdminSalt,
      64,
      { maxmem: 64 * 1024 * 1024 }
    );
  }
  const databaseUrl = options && Object.prototype.hasOwnProperty.call(options, "databaseUrl")
    ? options.databaseUrl
    : process.env.DATABASE_URL;
  if (process.env.REQUIRE_DATABASE_URL === "true" &&
      (typeof databaseUrl !== "string" || databaseUrl.trim() === "")) {
    throw new Error("DATABASE_URL is required for this hosted deployment.");
  }
  const postgresPool = options && options.postgresPool
    ? options.postgresPool
    : databaseUrl
      ? new Pool({
        connectionString: databaseUrl,
        max: 5,
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 10000
      })
      : null;
  if (postgresPool) {
    postgresPool.on("error", (error) => {
      console.error("Unexpected PostgreSQL pool error:", error);
    });
  }
  const dataDirectory = options && options.dataDirectory
    ? options.dataDirectory
    : process.env.DATA_DIR || path.join(__dirname, "data");
  let sqliteDatabase = null;
  if (!postgresPool) {
    fs.mkdirSync(dataDirectory, { recursive: true });
    sqliteDatabase = new DatabaseSync(path.join(dataDirectory, "mirror-registration.sqlite"));
    createSchema(sqliteDatabase);
  }
  const databaseReady = postgresPool ? createPostgresSchema(postgresPool) : Promise.resolve();

  async function databaseGet(sql, params) {
    if (postgresPool) {
      const result = await postgresPool.query(postgresSql(sql), params || []);
      return result.rows[0];
    }
    return sqliteDatabase.prepare(sql).get(...(params || []));
  }

  async function databaseAll(sql, params) {
    if (postgresPool) {
      const result = await postgresPool.query(postgresSql(sql), params || []);
      return result.rows;
    }
    return sqliteDatabase.prepare(sql).all(...(params || []));
  }

  async function databaseRun(sql, params) {
    if (postgresPool) {
      return postgresPool.query(postgresSql(sql), params || []);
    }
    return sqliteDatabase.prepare(sql).run(...(params || []));
  }

  function clientQuery(client, sql, params) {
    return client.query(postgresSql(sql), params || []);
  }

  async function getAdminCount() {
    const result = await databaseGet("SELECT COUNT(*) AS count FROM admin_users");
    return Number(result.count);
  }

  const sessions = new Map();
  const loginAttempts = new Map();
  const registrationQueues = new Map();
  const secureCookies = remoteAdminEnabled || process.env.NODE_ENV === "production";

  function checkRemoteLoginRateLimit(username) {
    const now = Date.now();
    for (const [key, timestamps] of loginAttempts) {
      const recentAttempts = timestamps.filter((timestamp) => now - timestamp < ADMIN_LOGIN_WINDOW_MS);
      if (recentAttempts.length) loginAttempts.set(key, recentAttempts);
      else loginAttempts.delete(key);
    }
    const key = username.toLocaleLowerCase("en-US");
    const attempts = loginAttempts.get(key) || [];
    if (attempts.length >= MAX_ADMIN_LOGIN_ATTEMPTS) {
      throw new HttpError(429, "Too many login attempts. Please wait 15 minutes and try again.");
    }
    attempts.push(now);
    loginAttempts.set(key, attempts);
    if (loginAttempts.size > 1000) loginAttempts.delete(loginAttempts.keys().next().value);
  }

  function getSession(request) {
    const cookies = request.headers.cookie || "";
    const entry = cookies.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
    if (!entry) return null;
    const token = entry.slice(SESSION_COOKIE.length + 1);
    const expiresAt = sessions.get(token);
    if (!expiresAt || expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return token;
  }

  function requireAdmin(request) {
    const token = getSession(request);
    if (!token) throw new HttpError(401, "Admin login required.");
    return token;
  }

  function createAdminSession(response) {
    const token = crypto.randomBytes(32).toString("base64url");
    sessions.set(token, Date.now() + SESSION_LIFETIME_MS);
    const secure = secureCookies ? "; Secure" : "";
    response.setHeader("Set-Cookie",
      `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_LIFETIME_MS / 1000}${secure}`);
  }

  function createSqliteRegistration(body) {
    const submission = validateSubmission(body);
    const collegeKey = normalizeText(submission.collegeName);
    const registrationId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    let uniqueParticipantsInSubmission = 0;
    let newlyAddedParticipants = 0;
    const spotAssignments = new Map();

    sqliteDatabase.exec("BEGIN IMMEDIATE");
    try {
      sqliteDatabase.prepare(
        "INSERT INTO colleges (name, normalized_name, created_at) VALUES (?, ?, ?) ON CONFLICT(normalized_name) DO NOTHING"
      ).run(submission.collegeName, collegeKey, timestamp);
      const college = sqliteDatabase.prepare("SELECT id FROM colleges WHERE normalized_name = ?").get(collegeKey);
      const findParticipant = sqliteDatabase.prepare(
        "SELECT id, food_choice FROM participants WHERE college_id = ? AND identity_key = ?"
      );
      const insertParticipant = sqliteDatabase.prepare(
        "INSERT INTO participants (college_id, name, class_name, phone, food_choice, identity_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      );
      const participantIds = new Map();
      for (const eventRegistration of submission.registrations) {
        for (const team of eventRegistration.teams) {
          for (const member of team.members) {
            if (participantIds.has(member.identityKey)) continue;
            uniqueParticipantsInSubmission += 1;
            let participant = findParticipant.get(college.id, member.identityKey);
            if (participant) {
              if (participant.food_choice !== member.foodChoice) {
                throw new HttpError(409, `${member.name} already has a different food choice recorded for this college.`);
              }
            } else {
              const inserted = insertParticipant.run(
                college.id, member.name, member.className, member.phone,
                member.foodChoice, member.identityKey, timestamp
              );
              participant = { id: Number(inserted.lastInsertRowid), food_choice: member.foodChoice };
              newlyAddedParticipants += 1;
            }
            participantIds.set(member.identityKey, participant.id);
            spotAssignments.set(member.identityKey, {
              name: member.name,
              className: member.className,
              phone: member.phone,
              spotId: `spot-${participant.id}`
            });
          }
        }
      }

      const feeDue = newlyAddedParticipants * FEE_PER_STUDENT;
      sqliteDatabase.prepare(
        "INSERT INTO registrations (id, college_id, payment_method, upi_last_four, fee_due, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(registrationId, college.id, submission.paymentMethod, submission.upiLastFour, feeDue, timestamp);

      const insertTeam = sqliteDatabase.prepare(
        "INSERT INTO teams (registration_id, event_name, team_number) VALUES (?, ?, ?)"
      );
      const insertTeamMember = sqliteDatabase.prepare(
        "INSERT INTO team_members (team_id, participant_id, position) VALUES (?, ?, ?)"
      );
      for (const eventRegistration of submission.registrations) {
        eventRegistration.teams.forEach((team, teamIndex) => {
          const createdTeam = insertTeam.run(registrationId, eventRegistration.eventName, teamIndex + 1);
          team.members.forEach((member, memberIndex) => {
            insertTeamMember.run(
              Number(createdTeam.lastInsertRowid),
              participantIds.get(member.identityKey),
              memberIndex + 1
            );
          });
        });
      }
      sqliteDatabase.exec("COMMIT");
      return {
        registrationId,
        uniqueParticipantsInSubmission,
        newlyAddedParticipants,
        feeDue,
        spotAssignments: Array.from(spotAssignments.values())
      };
    } catch (error) {
      sqliteDatabase.exec("ROLLBACK");
      throw error;
    }
  }

  async function createPostgresRegistration(body) {
    const submission = validateSubmission(body);
    const collegeKey = normalizeText(submission.collegeName);
    const previousRegistration = registrationQueues.get(collegeKey) || Promise.resolve();
    let releaseRegistration;
    const currentRegistration = new Promise((resolve) => {
      releaseRegistration = resolve;
    });
    registrationQueues.set(collegeKey, currentRegistration);
    await previousRegistration;

    try {
      return await createPostgresRegistrationTransaction(submission, collegeKey);
    } finally {
      releaseRegistration();
      if (registrationQueues.get(collegeKey) === currentRegistration) {
        registrationQueues.delete(collegeKey);
      }
    }
  }

  async function createPostgresRegistrationTransaction(submission, collegeKey) {
    const registrationId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    let uniqueParticipantsInSubmission = 0;
    let newlyAddedParticipants = 0;
    const spotAssignments = new Map();
    const client = await postgresPool.connect();

    try {
      await client.query("BEGIN");
      const collegeResult = await clientQuery(
        client,
        "INSERT INTO colleges (name, normalized_name, created_at) VALUES (?, ?, ?) ON CONFLICT (normalized_name) DO UPDATE SET name = colleges.name RETURNING id",
        [submission.collegeName, collegeKey, timestamp]
      );
      const college = collegeResult.rows[0];
      if (!college) throw new Error("College could not be loaded after insert.");
      const collegeId = Number(college.id);
      const participantIds = new Map();

      for (const eventRegistration of submission.registrations) {
        for (const team of eventRegistration.teams) {
          for (const member of team.members) {
            if (participantIds.has(member.identityKey)) continue;
            uniqueParticipantsInSubmission += 1;
            let participantResult = await clientQuery(
              client,
              "SELECT id, food_choice FROM participants WHERE college_id = ? AND identity_key = ?",
              [collegeId, member.identityKey]
            );
            let participant = participantResult.rows[0];
            if (!participant) {
              participantResult = await clientQuery(
                client,
                "INSERT INTO participants (college_id, name, class_name, phone, food_choice, identity_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (college_id, identity_key) DO NOTHING RETURNING id, food_choice",
                [
                  collegeId, member.name, member.className, member.phone,
                  member.foodChoice, member.identityKey, timestamp
                ]
              );
              participant = participantResult.rows[0];
              if (participant) {
                newlyAddedParticipants += 1;
              } else {
                participantResult = await clientQuery(
                  client,
                  "SELECT id, food_choice FROM participants WHERE college_id = ? AND identity_key = ?",
                  [collegeId, member.identityKey]
                );
                participant = participantResult.rows[0];
                if (!participant) throw new Error("Participant could not be loaded after an identity conflict.");
              }
            }
            if (participant.food_choice !== member.foodChoice) {
              throw new HttpError(409, `${member.name} already has a different food choice recorded for this college.`);
            }
            const participantId = Number(participant.id);
            participantIds.set(member.identityKey, participantId);
            spotAssignments.set(member.identityKey, {
              name: member.name,
              className: member.className,
              phone: member.phone,
              spotId: `spot-${participantId}`
            });
          }
        }
      }

      const feeDue = newlyAddedParticipants * FEE_PER_STUDENT;
      await clientQuery(
        client,
        "INSERT INTO registrations (id, college_id, payment_method, upi_last_four, fee_due, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [registrationId, collegeId, submission.paymentMethod, submission.upiLastFour, feeDue, timestamp]
      );

      for (const eventRegistration of submission.registrations) {
        for (const [teamIndex, team] of eventRegistration.teams.entries()) {
          const createdTeam = await clientQuery(
            client,
            "INSERT INTO teams (registration_id, event_name, team_number) VALUES (?, ?, ?) RETURNING id",
            [registrationId, eventRegistration.eventName, teamIndex + 1]
          );
          const teamId = Number(createdTeam.rows[0].id);
          for (const [memberIndex, member] of team.members.entries()) {
            await clientQuery(
              client,
              "INSERT INTO team_members (team_id, participant_id, position) VALUES (?, ?, ?)",
              [teamId, participantIds.get(member.identityKey), memberIndex + 1]
            );
          }
        }
      }
      await client.query("COMMIT");
      return {
        registrationId,
        uniqueParticipantsInSubmission,
        newlyAddedParticipants,
        feeDue,
        spotAssignments: Array.from(spotAssignments.values())
      };
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("PostgreSQL registration rollback failed:", rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  function createRegistration(body) {
    return postgresPool ? createPostgresRegistration(body) : createSqliteRegistration(body);
  }

  async function deleteParticipant(participantId) {
    if (postgresPool) {
      const client = await postgresPool.connect();
      try {
        await client.query("BEGIN");
        const participantResult = await clientQuery(
          client,
          "SELECT id, college_id, created_at FROM participants WHERE id = ? FOR UPDATE",
          [participantId]
        );
        const participant = participantResult.rows[0];
        if (!participant) {
          await client.query("COMMIT");
          return false;
        }
        const participantTeams = await clientQuery(
          client,
          "SELECT t.id FROM teams t JOIN team_members tm ON tm.team_id = t.id WHERE tm.participant_id = ?",
          [participantId]
        );
        const billedRegistration = await clientQuery(
          client,
          `SELECT r.id
           FROM registrations r
           JOIN teams t ON t.registration_id = r.id
           JOIN team_members tm ON tm.team_id = t.id
           WHERE tm.participant_id = ? AND r.college_id = ?
             AND r.created_at = ? AND r.fee_due >= ?
           ORDER BY r.id
           LIMIT 1`,
          [participantId, participant.college_id, participant.created_at, FEE_PER_STUDENT]
        );
        await clientQuery(client, "DELETE FROM team_members WHERE participant_id = ?", [participantId]);
        for (const team of participantTeams.rows) {
          const remainingMembers = await clientQuery(
            client,
            "SELECT COUNT(*) AS count FROM team_members WHERE team_id = ?",
            [team.id]
          );
          if (Number(remainingMembers.rows[0].count) === 0) {
            await clientQuery(client, "DELETE FROM teams WHERE id = ?", [team.id]);
          }
        }
        if (billedRegistration.rows[0]) {
          await clientQuery(
            client,
            "UPDATE registrations SET fee_due = fee_due - ? WHERE id = ? AND fee_due >= ?",
            [FEE_PER_STUDENT, billedRegistration.rows[0].id, FEE_PER_STUDENT]
          );
        }
        await clientQuery(client, "DELETE FROM participants WHERE id = ?", [participantId]);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("PostgreSQL participant deletion rollback failed:", rollbackError);
        }
        throw error;
      } finally {
        client.release();
      }
    }

    sqliteDatabase.exec("BEGIN IMMEDIATE");
    try {
      const participant = sqliteDatabase.prepare(
        "SELECT id, college_id, created_at FROM participants WHERE id = ?"
      ).get(participantId);
      if (!participant) {
        sqliteDatabase.exec("COMMIT");
        return false;
      }
      const participantTeams = sqliteDatabase.prepare(
        "SELECT t.id FROM teams t JOIN team_members tm ON tm.team_id = t.id WHERE tm.participant_id = ?"
      ).all(participantId);
      const billedRegistration = sqliteDatabase.prepare(
        `SELECT r.id
         FROM registrations r
         JOIN teams t ON t.registration_id = r.id
         JOIN team_members tm ON tm.team_id = t.id
         WHERE tm.participant_id = ? AND r.college_id = ?
           AND r.created_at = ? AND r.fee_due >= ?
         ORDER BY r.id
         LIMIT 1`
      ).get(participantId, participant.college_id, participant.created_at, FEE_PER_STUDENT);
      sqliteDatabase.prepare("DELETE FROM team_members WHERE participant_id = ?").run(participantId);
      const countTeamMembers = sqliteDatabase.prepare(
        "SELECT COUNT(*) AS count FROM team_members WHERE team_id = ?"
      );
      const deleteTeam = sqliteDatabase.prepare("DELETE FROM teams WHERE id = ?");
      for (const team of participantTeams) {
        if (Number(countTeamMembers.get(team.id).count) === 0) deleteTeam.run(team.id);
      }
      if (billedRegistration) {
        sqliteDatabase.prepare(
          "UPDATE registrations SET fee_due = fee_due - ? WHERE id = ? AND fee_due >= ?"
        ).run(FEE_PER_STUDENT, billedRegistration.id, FEE_PER_STUDENT);
      }
      sqliteDatabase.prepare("DELETE FROM participants WHERE id = ?").run(participantId);
      sqliteDatabase.exec("COMMIT");
      return true;
    } catch (error) {
      sqliteDatabase.exec("ROLLBACK");
      throw error;
    }
  }

  async function getDashboardSummary() {
    const totals = await databaseGet(`
      SELECT
        COUNT(*) AS "totalParticipants",
        SUM(CASE WHEN food_choice = 'Veg' THEN 1 ELSE 0 END) AS "vegCount",
        SUM(CASE WHEN food_choice = 'Non-veg' THEN 1 ELSE 0 END) AS "nonVegCount"
      FROM participants
    `);
    const feeTotals = await databaseGet('SELECT COALESCE(SUM(fee_due), 0) AS "totalFees" FROM registrations');
    const rows = await databaseAll(`
      SELECT
        c.id AS "collegeId",
        c.name AS "collegeName",
        p.id AS "participantId",
        p.name,
        p.class_name AS "className",
        p.phone,
        p.food_choice AS "foodChoice",
        t.event_name AS "eventName",
        t.team_number AS "teamNumber",
        r.payment_method AS "paymentMethod",
        r.upi_last_four AS "upiLastFour",
        r.created_at AS "registeredAt"
      FROM colleges c
      JOIN participants p ON p.college_id = c.id
      LEFT JOIN team_members tm ON tm.participant_id = p.id
      LEFT JOIN teams t ON t.id = tm.team_id
      LEFT JOIN registrations r ON r.id = t.registration_id
      ORDER BY LOWER(c.name), LOWER(p.name), r.created_at, t.event_name, t.team_number
    `);
    const collegeMap = new Map();
    for (const row of rows) {
      const collegeId = Number(row.collegeId);
      const participantId = Number(row.participantId);
      let college = collegeMap.get(collegeId);
      if (!college) {
        college = { id: collegeId, name: row.collegeName, participants: [], participantMap: new Map() };
        collegeMap.set(collegeId, college);
      }
      let participant = college.participantMap.get(participantId);
      if (!participant) {
        participant = {
          id: participantId,
          spotId: `spot-${participantId}`,
          name: row.name,
          className: row.className,
          phone: row.phone,
          foodChoice: row.foodChoice,
          participations: []
        };
        college.participantMap.set(participantId, participant);
        college.participants.push(participant);
      }
      if (row.eventName) {
        participant.participations.push({
          eventName: row.eventName,
          teamNumber: row.teamNumber,
          paymentMethod: row.paymentMethod,
          upiLastFour: row.upiLastFour,
          registeredAt: row.registeredAt
        });
      }
    }
    const colleges = Array.from(collegeMap.values()).map((college) => {
      const participants = college.participants;
      return {
        id: college.id,
        name: college.name,
        participantCount: participants.length,
        vegCount: participants.filter((participant) => participant.foodChoice === "Veg").length,
        nonVegCount: participants.filter((participant) => participant.foodChoice === "Non-veg").length,
        participants
      };
    });
    const paymentTotals = await databaseGet(`
      SELECT
        SUM(CASE WHEN payment_method = 'Cash' THEN fee_due ELSE 0 END) AS "cashFees",
        SUM(CASE WHEN payment_method = 'GPay' THEN fee_due ELSE 0 END) AS "gpayFees"
      FROM registrations
    `);
    return {
      totals: {
        participants: Number(totals.totalParticipants || 0),
        veg: Number(totals.vegCount || 0),
        nonVeg: Number(totals.nonVegCount || 0),
        fees: Number(feeTotals.totalFees || 0),
        cashFees: Number(paymentTotals.cashFees || 0),
        gpayFees: Number(paymentTotals.gpayFees || 0)
      },
      colleges
    };
  }

  async function handle(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    try {
      await databaseReady;
      if ((url.pathname === "/admin" || url.pathname === "/admin.html" || url.pathname.startsWith("/api/admin/")) &&
          !remoteAdminEnabled && !isLoopback(request.socket.remoteAddress)) {
        throw new HttpError(403, "Admin access is restricted to this computer. Open http://localhost:3000/admin.");
      }
      if (request.method === "GET" && PUBLIC_FILES.has(url.pathname)) {
        const [fileName, contentType] = PUBLIC_FILES.get(url.pathname);
        const filePath = path.join(__dirname, fileName);
        if (!fs.existsSync(filePath)) throw new HttpError(404, "Requested file was not found.");
        response.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": contentType.startsWith("text/") ? "no-cache" : "public, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'"
        });
        fs.createReadStream(filePath).pipe(response);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/stats") {
        const stats = await databaseGet(`
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN food_choice = 'Veg' THEN 1 ELSE 0 END) AS veg,
            SUM(CASE WHEN food_choice = 'Non-veg' THEN 1 ELSE 0 END) AS "nonVeg"
          FROM participants
        `);
        sendJson(response, 200, {
          total: Number(stats.total || 0),
          veg: Number(stats.veg || 0),
          nonVeg: Number(stats.nonVeg || 0)
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/admin/status") {
        sendJson(response, 200, {
          setupRequired: remoteAdminEnabled ? false : await getAdminCount() === 0,
          remoteAdminEnabled
        });
        return;
      }
      if (request.method === "POST" || request.method === "DELETE") checkSameOrigin(request);
      if (request.method === "POST" && url.pathname === "/api/registrations") {
        const body = await readJson(request);
        const result = await createRegistration(body);
        sendJson(response, 201, result);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/admin/setup") {
        if (remoteAdminEnabled) {
          throw new HttpError(403, "Hosted admin credentials must be configured in the hosting dashboard.");
        }
        if (!isLoopback(request.socket.remoteAddress)) {
          throw new HttpError(403, "Create the first admin account on the server computer using http://localhost:3000/admin.");
        }
        if (await getAdminCount() !== 0) {
          throw new HttpError(409, "An admin account already exists. Please log in.");
        }
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new HttpError(400, "Admin account details are required.");
        }
        const username = readString(body.username, "Username", 40);
        if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
          throw new HttpError(400, "Username must be 3–40 letters, numbers, dots, underscores or hyphens.");
        }
        if (typeof body.password !== "string" || !/^\d{4}$/.test(body.password)) {
          throw new HttpError(400, "Admin PIN must be exactly four digits.");
        }
        const salt = crypto.randomBytes(16);
        const passwordHash = await new Promise((resolve, reject) => {
          crypto.scrypt(body.password, salt, 64, { maxmem: 64 * 1024 * 1024 }, (error, derivedKey) => {
            if (error) reject(error);
            else resolve(derivedKey);
          });
        });
        try {
          await databaseRun(
            "INSERT INTO admin_users (username, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?)",
            [username, salt.toString("hex"), passwordHash.toString("hex"), new Date().toISOString()]
          );
        } catch (error) {
          if (error.code === "SQLITE_CONSTRAINT_UNIQUE" || error.code === "23505") {
            if (await getAdminCount() !== 0) throw new HttpError(409, "An admin account already exists. Please log in.");
            throw new HttpError(409, "That username is already in use.");
          }
          if (await getAdminCount() !== 0) throw new HttpError(409, "An admin account already exists. Please log in.");
          throw error;
        }
        createAdminSession(response);
        sendJson(response, 201, { username });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/admin/login") {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new HttpError(400, "Login details are required.");
        }
        const username = readString(body.username, "Username", 40);
        if (remoteAdminEnabled) checkRemoteLoginRateLimit(username);
        if (typeof body.password !== "string" || body.password.length > 200) {
          throw new HttpError(400, "Enter a valid password.");
        }
        const admin = remoteAdminEnabled
          ? username === remoteAdminUsername
            ? {
                username: remoteAdminUsername,
                password_salt: remoteAdminSalt.toString("hex"),
                password_hash: remoteAdminHash.toString("hex")
              }
            : null
          : await databaseGet(
              "SELECT username, password_salt, password_hash FROM admin_users WHERE username = ?",
              [username]
            );
        const salt = admin ? Buffer.from(admin.password_salt, "hex") : Buffer.alloc(16);
        const expectedHash = admin ? Buffer.from(admin.password_hash, "hex") : Buffer.alloc(64);
        const actualHash = await new Promise((resolve, reject) => {
          crypto.scrypt(body.password, salt, 64, { maxmem: 64 * 1024 * 1024 }, (error, derivedKey) => {
            if (error) reject(error);
            else resolve(derivedKey);
          });
        });
        if (!admin || !crypto.timingSafeEqual(actualHash, expectedHash)) {
          throw new HttpError(401, "Username or password is incorrect.");
        }
        if (remoteAdminEnabled) loginAttempts.delete(username.toLocaleLowerCase("en-US"));
        createAdminSession(response);
        sendJson(response, 200, { username: admin.username });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/admin/logout") {
        const token = requireAdmin(request);
        sessions.delete(token);
        const secure = secureCookies ? "; Secure" : "";
        sendJson(response, 200, { loggedOut: true }, {
          "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/admin/summary") {
        requireAdmin(request);
        sendJson(response, 200, await getDashboardSummary());
        return;
      }
      const participantDeleteMatch = url.pathname.match(/^\/api\/admin\/participants\/([1-9]\d*)$/);
      if (request.method === "DELETE" && participantDeleteMatch) {
        requireAdmin(request);
        const participantId = Number(participantDeleteMatch[1]);
        if (!Number.isSafeInteger(participantId)) {
          throw new HttpError(400, "Student ID is invalid.");
        }
        if (!await deleteParticipant(participantId)) {
          throw new HttpError(404, "Student was not found.");
        }
        sendJson(response, 200, { deleted: true });
        return;
      }
      if (url.pathname.startsWith("/api/")) throw new HttpError(404, "API endpoint was not found.");
      throw new HttpError(404, "Page was not found.");
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
      } else {
        console.error("Request failed:", error);
        sendJson(response, 500, { error: "The server could not complete this request." });
      }
    }
  }

  const server = http.createServer((request, response) => {
    void handle(request, response);
  });
  server.on("close", () => {
    if (postgresPool) {
      void postgresPool.end().catch((error) => {
        console.error("Could not close PostgreSQL pool:", error);
      });
    } else {
      sqliteDatabase.close();
    }
  });
  server.database = postgresPool || sqliteDatabase;
  server.databaseReady = databaseReady;
  return server;
}

if (require.main === module) {
  const server = createServer();
  server.databaseReady.then(() => {
    server.listen(PORT, HOST, () => {
      console.log(`MIRROR 2K27 registration server listening on http://localhost:${PORT}`);
      console.log(`Admin dashboard: http://localhost:${PORT}/admin`);
      console.log(process.env.REMOTE_ADMIN_ENABLED === "true"
        ? "Hosted admin credentials are configured through environment variables."
        : "The first admin account must be created from this computer.");
    });
  }, (error) => {
    console.error("Database initialization failed:", error);
    process.exitCode = 1;
  });
}

module.exports = { createServer, validateSubmission, isLoopback };
