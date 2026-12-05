"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DataType, newDb } = require("pg-mem");
const { createServer, isLoopback } = require("../server");

async function withServer(run, serverOptions) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-registration-"));
  const server = createServer(Object.assign({}, serverOptions || {}, { dataDirectory }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
}

async function postJson(baseUrl, route, body, headers) {
  return fetch(baseUrl + route, {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
    body: JSON.stringify(body)
  });
}

function student(name, className, phone, foodChoice) {
  return { name, className, phone, foodChoice };
}

test("admin access recognizes loopback addresses only", () => {
  assert.equal(isLoopback("127.0.0.1"), true);
  assert.equal(isLoopback("::1"), true);
  assert.equal(isLoopback("::ffff:127.0.0.1"), true);
  assert.equal(isLoopback("192.168.1.25"), false);
});

test("registration and admin pages link to each other", async () => {
  await withServer(async (baseUrl) => {
    const registrationPage = await fetch(baseUrl + "/");
    const registrationHtml = await registrationPage.text();
    assert.equal(registrationPage.status, 200);
    assert.match(registrationHtml, /<a class="admin-link" href="\/admin">Admin Login<\/a>/);
    assert.match(registrationHtml, /<div class="college-details">/);
    assert.match(registrationHtml, /<img class="mirror-logo" src="mirror-header-logo\.png\?v=1" alt="MIRROR 2K27 logo">/);

    const adminPage = await fetch(baseUrl + "/admin");
    const adminHtml = await adminPage.text();
    assert.equal(adminPage.status, 200);
    assert.match(adminHtml, /<a class="secondary-button" href="\/">Registration<\/a>/);
    assert.match(adminHtml, /class="brand-details"/);
    assert.match(adminHtml, /<img class="brand-logo" src="mirror-header-logo\.png\?v=1" alt="MIRROR 2K27 logo">/);
    assert.match(adminHtml, /<h2 id="auth-title">Admin login<\/h2>/);

    const logoResponse = await fetch(baseUrl + "/mirror-header-logo.png");
    assert.equal(logoResponse.status, 200);
    assert.match(logoResponse.headers.get("content-type"), /image\/png/);
    assert.ok((await logoResponse.arrayBuffer()).byteLength > 0);
  });
});

test("admin can delete one student across events and recalculate fees", async () => {
  await withServer(async (baseUrl) => {
    const registration = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Delete Test College",
      eventRegistrations: [
        { eventName: "Quiz", teams: [{ members: [
          student("Asha Kumar", "II B.Sc CS", "9876543210", "Veg"),
          student("Mira Raj", "III BCA", "9876543211", "Non-veg")
        ] }] },
        { eventName: "Paper Presentation", teams: [{ members: [
          student("Asha Kumar", "II B.Sc CS", "9876543210", "Veg")
        ] }] }
      ],
      paymentMethod: "GPay",
      upiTransactionLastFour: "4826"
    });
    assert.equal(registration.status, 201);

    const setup = await postJson(baseUrl, "/api/admin/setup", {
      username: "eventadmin",
      password: "1234"
    });
    const cookie = setup.headers.get("set-cookie").split(";")[0];
    const before = await fetch(baseUrl + "/api/admin/summary", {
      headers: { Cookie: cookie }
    });
    const beforeSummary = await before.json();
    const asha = beforeSummary.colleges[0].participants.find((participant) => participant.name === "Asha Kumar");

    const unauthorizedDelete = await fetch(baseUrl + "/api/admin/participants/" + asha.id, {
      method: "DELETE"
    });
    assert.equal(unauthorizedDelete.status, 401);

    const crossOriginDelete = await fetch(baseUrl + "/api/admin/participants/" + asha.id, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: "https://example.com" }
    });
    assert.equal(crossOriginDelete.status, 403);

    const deletion = await fetch(baseUrl + "/api/admin/participants/" + asha.id, {
      method: "DELETE",
      headers: { Cookie: cookie }
    });
    assert.equal(deletion.status, 200);
    assert.deepEqual(await deletion.json(), { deleted: true });

    const stats = await fetch(baseUrl + "/api/stats");
    assert.deepEqual(await stats.json(), { total: 1, veg: 0, nonVeg: 1 });
    const after = await fetch(baseUrl + "/api/admin/summary", {
      headers: { Cookie: cookie }
    });
    const afterSummary = await after.json();
    assert.deepEqual(afterSummary.totals, {
      participants: 1,
      veg: 0,
      nonVeg: 1,
      fees: 150,
      cashFees: 0,
      gpayFees: 150
    });
    assert.equal(afterSummary.colleges[0].participants.length, 1);
    assert.deepEqual(
      afterSummary.colleges[0].participants[0].participations.map((participation) => participation.eventName),
      ["Quiz"]
    );

    const missingDelete = await fetch(baseUrl + "/api/admin/participants/" + asha.id, {
      method: "DELETE",
      headers: { Cookie: cookie }
    });
    assert.equal(missingDelete.status, 404);
  });
});

test("deduplicates students across events and protects the aggregate dashboard", async () => {
  await withServer(async (baseUrl) => {
    const emptyStatsResponse = await fetch(baseUrl + "/api/stats");
    assert.deepEqual(await emptyStatsResponse.json(), { total: 0, veg: 0, nonVeg: 0 });

    const sharedStudent = student("Asha Kumar", "II B.Sc CS", "9876543210", "Veg");
    const response = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Example College",
      eventRegistrations: [
        { eventName: "Quiz", teams: [{ members: [sharedStudent, student("Mira Raj", "III BCA", "9876543211", "Non-veg")] }] },
        { eventName: "Paper Presentation", teams: [{ members: [sharedStudent] }] }
      ],
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal(response.status, 201);
    const registration = await response.json();
    assert.equal(registration.uniqueParticipantsInSubmission, 2);
    assert.equal(registration.newlyAddedParticipants, 2);
    assert.equal(registration.feeDue, 300);
    assert.deepEqual(registration.spotAssignments.map((assignment) => assignment.spotId), ["spot-1", "spot-2"]);
    const statsResponse = await fetch(baseUrl + "/api/stats");
    assert.deepEqual(await statsResponse.json(), { total: 2, veg: 1, nonVeg: 1 });

    const blockedSummary = await fetch(baseUrl + "/api/admin/summary");
    assert.equal(blockedSummary.status, 401);

    const setup = await postJson(baseUrl, "/api/admin/setup", {
      username: "eventadmin",
      password: "1234"
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get("set-cookie").split(";")[0];

    const summaryResponse = await fetch(baseUrl + "/api/admin/summary", {
      headers: { Cookie: cookie }
    });
    assert.equal(summaryResponse.status, 200);
    const summary = await summaryResponse.json();
    assert.deepEqual(summary.totals, {
      participants: 2,
      veg: 1,
      nonVeg: 1,
      fees: 300,
      cashFees: 300,
      gpayFees: 0
    });
    assert.equal(summary.colleges[0].participants.length, 2);
    const asha = summary.colleges[0].participants.find((participant) => participant.name === "Asha Kumar");
    assert.equal(asha.spotId, "spot-1");
    assert.equal(asha.participations.length, 2);

    const anotherCollege = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Another College",
      eventRegistrations: [{
        eventName: "Quiz",
        teams: [{ members: [student("Dev Kumar", "I BCA", "9876543216", "Veg")] }]
      }],
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal((await anotherCollege.json()).spotAssignments[0].spotId, "spot-3");

    const secondSetup = await postJson(baseUrl, "/api/admin/setup", {
      username: "anotheradmin",
      password: "Another-long-test-password"
    });
    assert.equal(secondSetup.status, 409);
  });
});

test("rejects food-choice conflicts and does not charge repeat participants twice", async () => {
  await withServer(async (baseUrl) => {
    const existing = student("Kavin S", "I B.Sc CS", "9876543212", "Veg");
    const conflictingSubmission = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Arts College",
      eventRegistrations: [
        { eventName: "Quiz", teams: [{ members: [existing] }] },
        { eventName: "Paper Presentation", teams: [{ members: [student("Kavin S", "I B.Sc CS", "9876543212", "Non-veg")] }] }
      ],
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal(conflictingSubmission.status, 400);

    const first = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Arts College",
      eventRegistrations: [{ eventName: "Quiz", teams: [{ members: [existing] }] }],
      paymentMethod: "GPay",
      upiTransactionLastFour: "4826"
    });
    assert.equal(first.status, 201);
    const firstResult = await first.json();
    assert.equal(firstResult.feeDue, 150);
    assert.equal(firstResult.spotAssignments[0].spotId, "spot-1");

    const conflict = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Arts College",
      eventRegistrations: [{ eventName: "Solo Dance", teams: [{ members: [student("Kavin S", "I B.Sc CS", "9876543212", "Non-veg")] }] }],
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal(conflict.status, 409);

    const repeat = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Arts College",
      eventRegistrations: [{ eventName: "Solo Dance", teams: [{ members: [existing] }] }],
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal(repeat.status, 201);
    const repeatResult = await repeat.json();
    assert.equal(repeatResult.newlyAddedParticipants, 0);
    assert.equal(repeatResult.feeDue, 0);
    assert.equal(repeatResult.spotAssignments[0].spotId, firstResult.spotAssignments[0].spotId);
  });
});

test("validates event team limits and GPay transaction digits", async () => {
  await withServer(async (baseUrl) => {
    const tooManyMembers = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Technical College",
      eventRegistrations: [{
        eventName: "Solo Dance",
        teams: [{ members: [
          student("One", "I BCA", "9876543213", "Veg"),
          student("Two", "I BCA", "9876543214", "Veg")
        ] }]
      }],
      paymentMethod: "GPay",
      upiTransactionLastFour: "4826"
    });
    assert.equal(tooManyMembers.status, 400);

    const badDigits = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Technical College",
      eventRegistrations: [{ eventName: "Quiz", teams: [{ members: [student("One", "I BCA", "9876543213", "Veg")] }] }],
      paymentMethod: "GPay",
      upiTransactionLastFour: "12x4"
    });
    assert.equal(badDigits.status, 400);

    const repeatedSameEvent = await postJson(baseUrl, "/api/registrations", {
      collegeName: "Technical College",
      eventRegistrations: [{
        eventName: "Quiz",
        teams: [
          { members: [student("One", "I BCA", "9876543213", "Veg")] },
          { members: [student("One", "I BCA", "9876543213", "Veg")] }
        ]
      }],
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal(repeatedSameEvent.status, 400);
  });
});

test("accepts all six events in one registration", async () => {
  await withServer(async (baseUrl) => {
    const sharedStudent = student("Nila Devi", "II B.Sc CS", "9876543215", "Veg");
    const eventNames = [
      "Quiz",
      "Paper Presentation",
      "Web Designing",
      "Solo Dance",
      "Group Dance",
      "Short Film"
    ];
    const response = await postJson(baseUrl, "/api/registrations", {
      collegeName: "All Events College",
      eventRegistrations: eventNames.map((eventName) => ({
        eventName,
        teams: [{ members: [sharedStudent] }]
      })),
      paymentMethod: "Cash",
      upiTransactionLastFour: null
    });
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.equal(result.uniqueParticipantsInSubmission, 1);
    assert.equal(result.feeDue, 150);
  });
});

test("admin setup accepts a four-digit PIN and login protects the dashboard", async () => {
  await withServer(async (baseUrl) => {
    const shortPin = await postJson(baseUrl, "/api/admin/setup", {
      username: "1234",
      password: "123"
    });
    assert.equal(shortPin.status, 400);

    const nonNumericPin = await postJson(baseUrl, "/api/admin/setup", {
      username: "1234",
      password: "12a4"
    });
    assert.equal(nonNumericPin.status, 400);

    const setup = await postJson(baseUrl, "/api/admin/setup", {
      username: "1234",
      password: "1234"
    });
    assert.equal(setup.status, 201);

    const badLogin = await postJson(baseUrl, "/api/admin/login", {
      username: "1234",
      password: "4321"
    });
    assert.equal(badLogin.status, 401);

    const login = await postJson(baseUrl, "/api/admin/login", {
      username: "1234",
      password: "1234"
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get("set-cookie"), /HttpOnly/);
    assert.match(login.headers.get("set-cookie"), /SameSite=Strict/);
  });
});

test("hosted admin uses a strong configured password and throttles login attempts", async () => {
  const adminPassword = "Mirror2K27!StrongPassword";
  await withServer(async (baseUrl) => {
    const statusResponse = await fetch(baseUrl + "/api/admin/status");
    assert.deepEqual(await statusResponse.json(), {
      setupRequired: false,
      remoteAdminEnabled: true
    });

    const adminPage = await fetch(baseUrl + "/admin");
    assert.equal(adminPage.status, 200);

    const setup = await postJson(baseUrl, "/api/admin/setup", {
      username: "1234",
      password: adminPassword
    });
    assert.equal(setup.status, 403);

    const wrongLogin = await postJson(baseUrl, "/api/admin/login", {
      username: "1234",
      password: "incorrect-password"
    });
    assert.equal(wrongLogin.status, 401);

    const login = await postJson(baseUrl, "/api/admin/login", {
      username: "1234",
      password: adminPassword
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get("set-cookie"), /Secure/);
    assert.match(login.headers.get("set-cookie"), /HttpOnly/);

    const cookie = login.headers.get("set-cookie").split(";")[0];
    const summary = await fetch(baseUrl + "/api/admin/summary", {
      headers: { Cookie: cookie }
    });
    assert.equal(summary.status, 200);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const failedLogin = await postJson(baseUrl, "/api/admin/login", {
        username: "1234",
        password: "incorrect-password"
      });
      assert.equal(failedLogin.status, 401);
    }
    const throttledLogin = await postJson(baseUrl, "/api/admin/login", {
      username: "1234",
      password: adminPassword
    });
    assert.equal(throttledLogin.status, 429);
  }, {
    remoteAdmin: { username: "1234", password: adminPassword }
  });
});

test("hosted admin rejects short passwords at startup", () => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-registration-"));
  try {
    assert.throws(
      () => createServer({
        dataDirectory,
        remoteAdmin: { username: "1234", password: "1234" }
      }),
      /between 12 and 200 characters/
    );
  } finally {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test("loads hosted admin credentials and SQLite path from environment", async () => {
  const environmentKeys = ["REMOTE_ADMIN_ENABLED", "ADMIN_USERNAME", "ADMIN_PASSWORD", "DATA_DIR"];
  const previousEnvironment = {};
  environmentKeys.forEach((key) => {
    previousEnvironment[key] = process.env[key];
  });
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-render-registration-"));
  const adminPassword = "Render-Smoke-Test-Password";
  let server;

  try {
    process.env.REMOTE_ADMIN_ENABLED = "true";
    process.env.ADMIN_USERNAME = "renderadmin";
    process.env.ADMIN_PASSWORD = adminPassword;
    process.env.DATA_DIR = dataDirectory;
    server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const login = await postJson(baseUrl, "/api/admin/login", {
      username: "renderadmin",
      password: adminPassword
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get("set-cookie"), /Secure/);
    assert.equal(fs.existsSync(path.join(dataDirectory, "mirror-registration.sqlite")), true);
  } finally {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
    environmentKeys.forEach((key) => {
      if (previousEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnvironment[key];
    });
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test("hosted deployment refuses to start without persistent PostgreSQL configuration", () => {
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousRequireDatabaseUrl = process.env.REQUIRE_DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.env.REQUIRE_DATABASE_URL = "true";
  try {
    assert.throws(
      () => createServer({
        remoteAdmin: { username: "hostedadmin", password: "A-strong-test-password" }
      }),
      /DATABASE_URL is required/
    );
  } finally {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousRequireDatabaseUrl === undefined) delete process.env.REQUIRE_DATABASE_URL;
    else process.env.REQUIRE_DATABASE_URL = previousRequireDatabaseUrl;
  }
});

test("PostgreSQL transactions deduplicate concurrent students and preserve dashboard data", async () => {
  const memoryDb = newDb();
  memoryDb.public.registerOperator({
    operator: "~",
    left: DataType.text,
    right: DataType.text,
    returns: DataType.bool,
    implementation: (value, pattern) => new RegExp(pattern).test(value)
  });
  const { Pool } = memoryDb.adapters.createPg();
  const pool = new Pool();
  await withServer(async (baseUrl) => {
    const submission = {
      collegeName: "Concurrent College",
      eventRegistrations: [{
        eventName: "Quiz",
        teams: [{ members: [student("Asha Kumar", "II B.Sc CS", "9876543210", "Veg")] }]
      }],
      paymentMethod: "GPay",
      upiTransactionLastFour: "4826"
    };
    const responses = await Promise.all([
      postJson(baseUrl, "/api/registrations", submission),
      postJson(baseUrl, "/api/registrations", submission)
    ]);
    assert.deepEqual(responses.map((response) => response.status), [201, 201]);
    const results = await Promise.all(responses.map((response) => response.json()));
    assert.deepEqual(results.map((result) => result.feeDue).sort((first, second) => first - second), [0, 150]);
    assert.equal(results[0].spotAssignments[0].spotId, results[1].spotAssignments[0].spotId);

    const login = await postJson(baseUrl, "/api/admin/login", {
      username: "hostedadmin",
      password: "A-strong-test-password"
    });
    assert.equal(login.status, 200);
    const summaryResponse = await fetch(baseUrl + "/api/admin/summary", {
      headers: { Cookie: login.headers.get("set-cookie").split(";")[0] }
    });
    assert.equal(summaryResponse.status, 200);
    const summary = await summaryResponse.json();
    assert.equal(summary.totals.participants, 1);
    assert.equal(summary.totals.fees, 150);
    assert.equal(summary.totals.gpayFees, 150);
    assert.equal(summary.colleges[0].participants[0].participations.length, 2);

    const participantId = summary.colleges[0].participants[0].id;
    const deletion = await fetch(baseUrl + "/api/admin/participants/" + participantId, {
      method: "DELETE",
      headers: { Cookie: login.headers.get("set-cookie").split(";")[0] }
    });
    assert.equal(deletion.status, 200);
    const deletedSummary = await fetch(baseUrl + "/api/admin/summary", {
      headers: { Cookie: login.headers.get("set-cookie").split(";")[0] }
    });
    const deletedData = await deletedSummary.json();
    assert.equal(deletedData.totals.participants, 0);
    assert.equal(deletedData.totals.fees, 0);
    assert.equal(deletedData.colleges.length, 0);
  }, {
    postgresPool: pool,
    remoteAdmin: { username: "hostedadmin", password: "A-strong-test-password" }
  });
});
