import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const engineSource = await readFile(new URL("./engine.js", import.meta.url), "utf8");
// Import the real ES module source without a package.json, including on Node 18
// where a bare .js file otherwise defaults to CommonJS.
const moduleURL = `data:text/javascript;base64,${Buffer.from(engineSource).toString("base64")}`;
const { createVenue, makeItinerary, evaluateJourney, explainFactors, explainRoute } = await import(moduleURL);
const stepFree = { profile: "step-free" };
const stop = id => ({ id, label: id });
const run = (settings, checkIn) =>
  evaluateJourney(createVenue(), makeItinerary(checkIn), { ...stepFree, ...settings });

test("seeded step-free trip reaches all five legs using the lift", () => {
  const result = run();
  assert.equal(result.state, "confirmed");
  assert.equal(result.firstFailedLeg, -1);
  assert.equal(result.legs.length, 5);
  assert.ok(result.legs.every(leg => leg.reached && leg.state === "confirmed"));
  assert.ok(result.legs[1].path.linkIds.includes("liftG-liftM"));
  assert.ok(result.legs[2].path.linkIds.includes("liftM-liftG"));
});

test("lift outage leaves Entrance reachable and flags the first failed leg", () => {
  const result = run({ liftUnavailable: true });
  assert.equal(result.state, "blocked");
  assert.equal(result.legs[0].state, "confirmed");
  assert.equal(result.firstFailedLeg, 1);
  assert.equal(result.legs[1].to.id, "desk");
  assert.equal(result.legs[1].path, null);
  assert.ok(result.legs[1].blockers.some(issue => issue.code === "lift"));
  assert.equal(result.legs[2].reached, false);
  assert.equal(result.legs[3].state, "confirmed");
  assert.equal(result.legs[3].reached, false);
});

test("moving check-in to Lobby restores the full step-free trip during the outage", () => {
  const result = run({ liftUnavailable: true }, "lobby");
  assert.equal(result.state, "confirmed");
  assert.equal(result.firstFailedLeg, -1);
  assert.equal(result.legs[1].to.id, "lobby");
  assert.equal(result.legs[2].from.id, "lobby");
  assert.ok(result.legs.every(leg => leg.reached));
  assert.ok(result.legs.every(leg => !leg.path.linkIds.some(id => id.startsWith("lift"))));
});

test("an unverified outward exit makes only the final leg conditional", () => {
  const result = run({
    liftUnavailable: true,
    statuses: { "wc-exit": "unverified" }
  }, "lobby");
  assert.equal(result.state, "conditional");
  assert.equal(result.firstFailedLeg, -1);
  assert.deepEqual(result.legs.map(leg => leg.state),
    ["confirmed", "confirmed", "confirmed", "confirmed", "conditional"]);
  assert.equal(result.legs[4].path.issues[0].link.id, "wc-exit");
  assert.equal(result.legs[4].alternative, null);
});

test("one-way outward link cannot be traversed in reverse, even diagnostically", () => {
  const venue = createVenue();
  const outward = evaluateJourney(venue, [stop("wc"), stop("exit")], stepFree);
  const reverse = evaluateJourney(venue, [stop("exit"), stop("wc")], stepFree);
  assert.equal(outward.state, "confirmed");
  assert.deepEqual(outward.legs[0].path.linkIds, ["wc-exit"]);
  assert.equal(reverse.state, "blocked");
  assert.equal(reverse.firstFailedLeg, 0);
  assert.deepEqual(reverse.legs[0].blockers, [{ code: "direction" }]);
});

test("confirmed detour beats a shorter unverified link and keeps it as an alternative", () => {
  const result = evaluateJourney(createVenue(), [stop("entrance"), stop("lobby")], {
    ...stepFree, statuses: { "entrance-lobby": "unverified" }
  });
  const [leg] = result.legs;
  assert.equal(leg.state, "confirmed");
  assert.deepEqual(leg.path.linkIds, ["entrance-gallery", "gallery-lobby"]);
  assert.equal(leg.alternative.state, "conditional");
  assert.deepEqual(leg.alternative.linkIds, ["entrance-lobby"]);
});

test("a barrier overrides a confirmed link and does not close the reverse direction", () => {
  const venue = createVenue();
  const settings = { ...stepFree, barriers: { "entrance-lobby": "queue" } };
  const outward = evaluateJourney(venue, [stop("entrance"), stop("lobby")], settings);
  const reverse = evaluateJourney(venue, [stop("lobby"), stop("entrance")], settings);
  assert.deepEqual(outward.legs[0].path.linkIds, ["entrance-gallery", "gallery-lobby"]);
  assert.deepEqual(reverse.legs[0].path.linkIds, ["lobby-entrance"]);
  const closedExit = run({ barriers: { "wc-exit": "equipment" } }, "lobby");
  assert.equal(closedExit.firstFailedLeg, 4);
  assert.equal(closedExit.legs[4].blockers[0].code, "barrier");
});

test("blocking all directed approaches defeats routing instead of inventing a shortcut", () => {
  const result = run({
    statuses: { "entrance-lobby": "blocked", "entrance-gallery": "blocked" }
  }, "lobby");
  assert.equal(result.firstFailedLeg, 1);
  assert.equal(result.legs[1].blockers[0].code, "door");
  assert.equal(result.legs[1].alternative, null);
});

test("quiet and low-vision profiles apply their own independent link constraints", () => {
  const quiet = run({ profile: "quiet", liftUnavailable: true });
  const lowVision = run({ profile: "low-vision", liftUnavailable: true });
  assert.equal(quiet.state, "confirmed");
  assert.ok(quiet.legs[1].path.linkIds.includes("stairsG-stairsM"));
  assert.ok(quiet.legs.flatMap(leg => leg.path.linkIds).every(id =>
    !["entrance-lobby", "lobby-entrance", "lobby-event", "event-lobby"].includes(id)));
  assert.equal(lowVision.firstFailedLeg, 1);
  const stairs = evaluateJourney(createVenue(), [stop("lobby"), stop("stairsG")], { profile: "low-vision" });
  assert.equal(stairs.state, "blocked");
  assert.ok(stairs.legs[0].blockers.some(issue => issue.code === "markings"));
});

test("rehearsal cards reproduce the three receipt outcomes with the real engine", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const logic = app.split("  // BEGIN REHEARSAL SCENARIOS\n")[1]?.split("  // END REHEARSAL SCENARIOS")[0];
  assert.ok(logic, "App contains the marked rehearsal logic");
  const source = `${logic}
    export { resolveRehearsalFixtures, buildRehearsalScenarios, calculateEditableJourney,
      applyRehearsalCard, resetRehearsalCards };`;
  const {
    resolveRehearsalFixtures, buildRehearsalScenarios, calculateEditableJourney,
    applyRehearsalCard, resetRehearsalCards
  } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

  const engine = await import(moduleURL);
  const graph = createVenue();
  const baseline = evaluateJourney(graph, makeItinerary(), stepFree);
  const fixtures = resolveRehearsalFixtures(baseline, {
    graph, engine,
    profileOptions: Object.keys(engine.PROFILES),
    checkInOptions: ["mezzanine", "lobby"],
    exitOptions: ["confirmed", "unverified", "blocked"]
  });
  const original = {
    profile: "quiet", liftUnavailable: false, checkIn: "lobby",
    statuses: { "wc-exit": "blocked" }, barriers: { "entrance-lobby": "queue" }
  };
  let editable = structuredClone(original);
  const adapter = {
    fixtures,
    scenarios: buildRehearsalScenarios(fixtures),
    snapshot: null,
    readEditableState: () => editable,
    replaceEditableState: next => { editable = next; },
    readReceipt: () => calculateEditableJourney(graph, engine, editable)
  };

  assert.deepStrictEqual(applyRehearsalCard("working", adapter), {
    outcome: "complete", wording: "Trip complete. Exit verified."
  });
  assert.deepStrictEqual(applyRehearsalCard("outage", adapter), {
    outcome: "blocked", wording: "Trip blocked. Check-in is unreachable with the lift out."
  });
  assert.deepStrictEqual(applyRehearsalCard("lobby", adapter), {
    outcome: "conditional", wording: "Trip restored. Exit requires staff verification."
  });
  assert.deepStrictEqual(editable.barriers, {});
  assert.equal(resetRehearsalCards(adapter), true);
  assert.deepStrictEqual(editable, original);
  assert.equal(adapter.snapshot, null);
  assert.deepStrictEqual(baseline, evaluateJourney(graph, makeItinerary(), stepFree));
});

test("the classic file:// factory matches the ES module factory exactly", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const offline = app.split("  // BEGIN OFFLINE ENGINE\n")[1]?.split("  // END OFFLINE ENGINE")[0];
  const hosted = engineSource.split("\nconst { PROFILES, BARRIERS")[0];
  assert.ok(offline, "App contains the marked offline factory");
  assert.equal(offline, hosted);
});


// Deterministic What‑If behavior tests


test("evaluateJourney is deterministic (step‑free profile)", () => {
  const resultA = evaluateJourney(createVenue(), makeItinerary(), stepFree);
  const resultB = evaluateJourney(createVenue(), makeItinerary(), stepFree);
  assert.deepStrictEqual(resultA, resultB, "same inputs → same outputs");
});

test("evaluateJourney is deterministic when lift is unavailable", () => {
  const settings = { profile: "step-free", liftUnavailable: true };
  const resultA = evaluateJourney(createVenue(), makeItinerary(), settings);
  const resultB = evaluateJourney(createVenue(), makeItinerary(), settings);
  assert.deepStrictEqual(resultA, resultB, "same inputs with lift outage → same outputs");
});

test("explainFactors returns a stable, well‑formed structure", () => {
  const result = evaluateJourney(createVenue(), makeItinerary(), stepFree);
  const legPath = result.legs[0].path;
  const f1 = explainFactors(legPath, stepFree);
  const f2 = explainFactors(legPath, stepFree);
  assert.deepStrictEqual(f1, f2, "explainFactors is deterministic");
  assert.ok(Array.isArray(f1), "returns an array");
  assert.ok(f1.length > 0, "array is non‑empty");
  for (const f of f1) {
    assert.ok(f.type, "factor has a type");
    assert.ok(f.code, "factor has a code");
    assert.ok(f.message, "factor has a message");
    assert.ok(["blocker", "issue", "clear"].includes(f.type), "type is recognised");
  }
});

test("explainRoute mirrors routeState and distance", () => {
  const result = evaluateJourney(createVenue(), makeItinerary(), stepFree);
  const legPath = result.legs[0].path;
  const info = explainRoute(legPath, stepFree);
  assert.strictEqual(info.state, legPath.issues.length ? "conditional" : "confirmed");
  assert.strictEqual(info.distance, legPath.cost[2]);
});

console.log('Deterministic What‑If tests passed');
