"use strict";

(() => {
  // The marked factory is a verbatim offline copy of engine.js's factory.
  // Browsers do not generally allow ES module imports from file://.
  // The Node suite checks the two copies for exact equality.
  // BEGIN OFFLINE ENGINE
function createEngine() {
  const PROFILES = {
    "step-free": { label: "Step-free", help: "Uses only links recorded as step-free." },
    "low-vision": { label: "Low-vision friendly", help: "Uses well-marked links; stairs may be included." },
    quiet: { label: "Quiet route", help: "Uses links recorded as quiet; stairs may be included." }
  };

  const BARRIERS = {
    equipment: "Equipment in the way",
    queue: "Queue blocks passage",
    closure: "Temporary closure"
  };

  function createVenue() {
    const names = {
      drop: "Arrival / Drop-off",
      entrance: "Entrance",
      lobby: "Lobby",
      liftG: "Lift (ground)",
      stairsG: "Stairs (ground)",
      gallery: "Side corridor",
      event: "Event room",
      wc: "Restroom (accessible)",
      exit: "Exit door",
      liftM: "Lift (mezzanine)",
      stairsM: "Stairs (mezzanine)",
      mezz: "Mezzanine",
      desk: "Check-in desk"
    };
    const nodes = Object.entries(names).map(([id, name]) => ({ id, name }));
    const links = [];
    function arc(from, to, distance, overrides = {}) {
      links.push({
        id: `${from}-${to}`, from, to, distance,
        stepFree: true, liftDependent: false, wellMarked: true, quiet: true,
        oneWay: false, door: "confirmed", ...overrides
      });
    }
    function pair(a, b, distance, attributes) {
      arc(a, b, distance, attributes);
      arc(b, a, distance, attributes);
    }
    pair("drop", "entrance", 14);
    pair("entrance", "lobby", 10, { quiet: false });
    pair("entrance", "gallery", 24);
    pair("lobby", "gallery", 13);
    pair("lobby", "liftG", 12);
    pair("lobby", "stairsG", 20, { wellMarked: false });
    pair("liftG", "liftM", 17, { liftDependent: true });
    // The staircase itself lacks markings, not just its lobby approach.
    // It must not become a low-vision bypass via the mezzanine.
    pair("stairsG", "stairsM", 14, { stepFree: false, wellMarked: false });
    pair("liftM", "mezz", 10);
    pair("stairsM", "mezz", 9);
    pair("mezz", "desk", 12);
    pair("lobby", "event", 18, { quiet: false });
    pair("gallery", "event", 24);
    pair("event", "wc", 11);
    pair("gallery", "wc", 19, { wellMarked: false });
    arc("wc", "exit", 8, { oneWay: true });
    return { nodes, links };
  }

  function makeItinerary(checkIn = "mezzanine") {
    return [
      { id: "drop", label: "Arrival / Drop-off" },
      { id: "entrance", label: "Entrance" },
      { id: checkIn === "lobby" ? "lobby" : "desk", label: "Check-in" },
      { id: "event", label: "Event room" },
      { id: "wc", label: "Restroom" },
      { id: "exit", label: "Exit" }
    ];
  }

  function inspectLink(link, settings = {}) {
    const profile = settings.profile ?? "step-free";
    const door = settings.statuses?.[link.id] ?? link.door;
    const barrier = settings.barriers?.[link.id];
    const blockers = [];
    const issues = [];
    if (door === "blocked") blockers.push({ code: "door", link });
    if (barrier) blockers.push({ code: "barrier", link, detail: barrier });
    if (link.liftDependent && settings.liftUnavailable) blockers.push({ code: "lift", link });
    if (profile === "step-free" && !link.stepFree) blockers.push({ code: "steps", link });
    if (profile === "low-vision" && !link.wellMarked) blockers.push({ code: "markings", link });
    if (profile === "quiet" && !link.quiet) blockers.push({ code: "noise", link });
    if (door === "unverified") issues.push({ code: "unverified", link });
    return { blockers, issues };
  }

  function compare(a, b, distanceFirst = false) {
    const order = distanceFirst ? [0, 2, 1] : [0, 1, 2];
    for (const i of order) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  // Primary routes minimize blocked links, then unverified links, then
  // distance. Alternatives minimize distance so a shorter conditional
  // option remains visible instead of being hidden by another long detour.
  // Neither normal search mode may traverse a blocked link.
  function search(adjacency, from, to, {
    diagnostic = false,
    skip,
    distanceFirst = false
  } = {}) {
    if (!adjacency.has(from) || !adjacency.has(to)) return null;
    const best = new Map([[from, [0, 0, 0]]]);
    const previous = new Map();
    const queue = [{ id: from, cost: best.get(from) }];
    while (queue.length) {
      queue.sort((a, b) => compare(a.cost, b.cost, distanceFirst));
      const current = queue.shift();
      if (current.cost !== best.get(current.id)) continue;
      if (current.id === to) {
        const edges = [];
        let cursor = to;
        while (cursor !== from) {
          const edge = previous.get(cursor);
          edges.push(edge);
          cursor = edge.link.from;
        }
        edges.reverse();
        return {
          linkIds: edges.map(({ link }) => link.id),
          nodeIds: [from, ...edges.map(({ link }) => link.to)],
          blockers: edges.flatMap(edge => edge.blockers),
          issues: edges.flatMap(edge => edge.issues),
          cost: current.cost
        };
      }
      for (const edge of adjacency.get(current.id)) {
        if (edge.link.id === skip || (!diagnostic && edge.blockers.length)) continue;
        const cost = [
          current.cost[0] + Number(edge.blockers.length > 0),
          current.cost[1] + Number(edge.issues.length > 0),
          current.cost[2] + edge.link.distance
        ];
        const next = edge.link.to;
        if (!best.has(next) || compare(cost, best.get(next), distanceFirst) < 0) {
          best.set(next, cost);
          previous.set(next, edge);
          queue.push({ id: next, cost });
        }
      }
    }
    return null;
  }

  function routeState(path) {
    return path.issues.length ? "conditional" : "confirmed";
  }

  function evaluateJourney(graph, itinerary, settings = {}) {
    const adjacency = new Map(graph.nodes.map(node => [node.id, []]));
    for (const link of graph.links) {
      if (!adjacency.has(link.from) || !adjacency.has(link.to) ||
          !Number.isFinite(link.distance) || link.distance <= 0) {
        throw new TypeError(`Invalid directed link: ${link.id}`);
      }
      adjacency.get(link.from).push({ link, ...inspectLink(link, settings) });
    }

    let firstFailedLeg = -1;
    const legs = itinerary.slice(1).map((to, index) => {
      const from = itinerary[index];
      const reached = firstFailedLeg === -1;
      const path = search(adjacency, from.id, to.id);
      if (!path) {
        if (reached) firstFailedLeg = index;
        const witness = search(adjacency, from.id, to.id, { diagnostic: true });
        return {
          from, to, reached, state: "blocked", path: null, alternative: null,
          blockers: witness ? witness.blockers : [{ code: "direction" }]
        };
      }

      // Any distinct simple path must omit at least one link of this path.
      // Find the shortest admissible alternative across those exclusions.
      let alternative = null;
      for (const skip of path.linkIds) {
        const candidate = search(adjacency, from.id, to.id, {
          skip,
          distanceFirst: true
        });
        if (candidate && (!alternative || compare(candidate.cost, alternative.cost, true) < 0)) {
          alternative = candidate;
        }
      }
      return {
        from, to, reached, state: routeState(path), path, blockers: [],
        alternative: alternative ? { ...alternative, state: routeState(alternative) } : null
      };
    });

    const state = firstFailedLeg >= 0 ? "blocked" :
      legs.some(leg => leg.state === "conditional") ? "conditional" : "confirmed";
    return { itinerary, legs, firstFailedLeg, state };
  }

  function explainFactors(path, settings = {}) {
    if (!path) return [];
    const factors = [];
    const { blockers, issues } = path;
    for (const blocker of blockers) {
      factors.push({
        type: 'blocker',
        code: blocker.code,
        linkId: blocker.link.id,
        message: `Blocked by ${blocker.code}: ${blocker.link.from} → ${blocker.link.to}`
      });
    }
    for (const issue of issues) {
      factors.push({
        type: 'issue',
        code: issue.code,
        linkId: issue.link.id,
        message: `Unverified: ${issue.code} on ${issue.link.from} → ${issue.link.to}`
      });
    }
    if (!blockers.length && !issues.length) {
      factors.push({
        type: 'clear',
        code: 'confirmed',
        linkId: null,
        message: 'All links confirmed and compatible with profile'
      });
    }
    return factors;
  }

  function explainRoute(path, settings = {}) {
    if (!path) return { state: 'blocked', factors: [], distance: 0 };
    return {
      state: path.issues.length ? 'conditional' : 'confirmed',
      factors: explainFactors(path, settings),
      distance: path.cost[2],
      blockedCount: path.cost[0],
      issueCount: path.cost[1]
    };
  }

  return { PROFILES, BARRIERS, createVenue, makeItinerary, inspectLink, evaluateJourney, explainFactors, explainRoute };
}
  // END OFFLINE ENGINE

  // BEGIN REHEARSAL SCENARIOS
  const EXIT = "wc-exit";
  const REHEARSAL_RESULTS = Object.freeze({
    working: Object.freeze({ outcome: "complete", wording: "Trip complete. Exit verified." }),
    outage: Object.freeze({ outcome: "blocked", wording: "Trip blocked. Check-in is unreachable with the lift out." }),
    lobby: Object.freeze({ outcome: "conditional", wording: "Trip restored. Exit requires staff verification." })
  });

  function resolveRehearsalFixtures(baseline, { graph, engine, profileOptions, checkInOptions, exitOptions }) {
    const profile = "step-free";
    if (!engine.PROFILES[profile] || !profileOptions.includes(profile)) {
      throw new Error("The Step-free profile is not selectable.");
    }

    // The control stores a location value, not the itinerary node ID.
    const originalId = baseline.itinerary[2]?.id;
    const lobbyId = graph.nodes.find(node => node.name === "Lobby")?.id;
    const optionsFor = id => checkInOptions.filter(value => engine.makeItinerary(value)[2]?.id === id);
    const originalOptions = optionsFor(originalId);
    const lobbyOptions = optionsFor(lobbyId);
    if (!originalId || !lobbyId || originalId === lobbyId ||
        originalOptions.length !== 1 || lobbyOptions.length !== 1) {
      throw new Error("The original check-in and Lobby must be distinct selectable stops.");
    }

    // Confirmed and Unverified are two settings on the same outward link.
    const [exitFrom, exitTo] = baseline.itinerary.slice(-2);
    const exitLink = graph.links.find(link =>
      link.id === EXIT && link.from === exitFrom?.id && link.to === exitTo?.id);
    if (!exitLink || !["confirmed", "unverified"].every(value => exitOptions.includes(value))) {
      throw new Error("The outward exit must support both Confirmed and Unverified.");
    }

    return Object.freeze({
      profile, originalId, lobbyId,
      originalCheckIn: originalOptions[0], lobbyCheckIn: lobbyOptions[0],
      exitLinkId: exitLink.id, defaultExitStatus: exitLink.door
    });
  }

  function buildRehearsalScenarios(fixtures) {
    const { profile, originalCheckIn, lobbyCheckIn, exitLinkId, defaultExitStatus } = fixtures;
    const scenario = (liftUnavailable, checkIn, exitStatus) => Object.freeze({
      profile, liftUnavailable, checkIn,
      statuses: Object.freeze(exitStatus === defaultExitStatus ? {} : { [exitLinkId]: exitStatus }),
      barriers: Object.freeze({})
    });
    return Object.freeze({
      working: scenario(false, originalCheckIn, "confirmed"),
      outage: scenario(true, originalCheckIn, "confirmed"),
      lobby: scenario(true, lobbyCheckIn, "unverified")
    });
  }

  function calculateEditableJourney(graph, engine, state) {
    return engine.evaluateJourney(graph, engine.makeItinerary(state.checkIn), state);
  }

  function matchRehearsalResult(id, receipt, fixtures) {
    const { state, legs, firstFailedLeg } = receipt;
    const checkIn = legs[1];
    const exit = legs[legs.length - 1];
    if (!checkIn || !exit?.path?.linkIds.includes(fixtures.exitLinkId)) return null;

    const originalCheckIn = checkIn.to.id === fixtures.originalId;
    if (id === "outage" && state === "blocked" && firstFailedLeg === 1 && originalCheckIn &&
        checkIn.reached && checkIn.state === "blocked" && checkIn.path === null &&
        checkIn.blockers.some(issue => issue.code === "lift" && issue.link.liftDependent) &&
        exit.state === "confirmed") {
      return REHEARSAL_RESULTS.outage;
    }

    if (firstFailedLeg !== -1 || !legs.every(leg => leg.reached)) return null;
    if (id === "working" && state === "confirmed" && originalCheckIn &&
        legs.every(leg => leg.state === "confirmed")) {
      return REHEARSAL_RESULTS.working;
    }

    const exitIssues = exit.path.issues;
    if (id === "lobby" && state === "conditional" && checkIn.to.id === fixtures.lobbyId &&
        exit.state === "conditional" && legs.slice(0, -1).every(leg => leg.state === "confirmed") &&
        exitIssues.length === 1 && exitIssues[0].code === "unverified" &&
        exitIssues[0].link.id === fixtures.exitLinkId) {
      return REHEARSAL_RESULTS.lobby;
    }
    return null;
  }

  function applyRehearsalCard(id, adapter) {
    if (!adapter.scenarios || !Object.hasOwn(adapter.scenarios, id)) return null;
    if (adapter.snapshot === null) adapter.snapshot = structuredClone(adapter.readEditableState());
    adapter.replaceEditableState(structuredClone(adapter.scenarios[id]));
    return matchRehearsalResult(id, adapter.readReceipt(), adapter.fixtures);
  }

  function resetRehearsalCards(adapter) {
    if (adapter.snapshot === null) return false;
    adapter.replaceEditableState(structuredClone(adapter.snapshot));
    adapter.snapshot = null;
    return true;
  }
  // END REHEARSAL SCENARIOS

  const byId = id => document.getElementById(id);
  const ui = {
    profile: byId("profile"),
    lift: byId("lift-unavailable"),
    checkIn: byId("check-in"),
    exit: byId("exit-door"),
    link: byId("link"),
    linkStatus: byId("link-status"),
    barrierType: byId("barrier-type"),
    barrierAdd: byId("add-barrier"),
    barriers: byId("barriers"),
    mapLeg: byId("map-leg"),
    timeline: byId("timeline"),
    receipt: byId("receipt")
  };
  const STATE = {
    confirmed: { label: "Confirmed", icon: "✓" },
    conditional: { label: "Conditional", icon: "!" },
    blocked: { label: "Blocked", icon: "×" }
  };
  const DOOR = { confirmed: "Confirmed", unverified: "Unverified", blocked: "Blocked" };
  const POSITIONS = {
    drop: [55, 161, "Drop-off"],
    entrance: [123, 161, "Entrance"],
    lobby: [208, 161, "Lobby"],
    liftG: [263, 89, "Lift"],
    stairsG: [363, 89, "Stairs"],
    gallery: [215, 245, "Side corridor"],
    event: [335, 161, "Event room"],
    wc: [335, 245, "Accessible WC"],
    exit: [442, 245, "Exit door"],
    liftM: [555, 89, "Lift"],
    stairsM: [650, 89, "Stairs"],
    mezz: [643, 161, "Mezzanine"],
    desk: [746, 161, "Check-in desk"]
  };

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function svg(tag, attributes) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }

  function badge(state) {
    const node = element("span", undefined, `badge badge-${state}`);
    const icon = element("span", STATE[state].icon, "badge-icon");
    icon.setAttribute("aria-hidden", "true");
    node.append(icon, document.createTextNode(STATE[state].label));
    return node;
  }

  function start(engine) {
    const { PROFILES, BARRIERS, createVenue, makeItinerary, inspectLink, evaluateJourney, explainFactors, explainRoute } = engine;
    const graph = createVenue();
    const nodes = new Map(graph.nodes.map(node => [node.id, node]));
    const links = new Map(graph.links.map(link => [link.id, link]));
    const baselines = new Map();
    let statuses;
    let barriers;
    let current;

    const rehearsalRoot = document.querySelector("[data-rehearsal-cards]");
    const rehearsalButtons = [...(rehearsalRoot?.querySelectorAll("[data-rehearsal-card]") ?? [])];
    const rehearsalReset = rehearsalRoot?.querySelector("[data-rehearsal-reset]");
    const rehearsalStatus = rehearsalRoot?.querySelector("[data-rehearsal-status]");
    const rehearsalSummary = element("p", "", "rehearsal-receipt-summary");
    rehearsalSummary.hidden = true;
    byId("receipt-summary").after(rehearsalSummary);

    const rehearsalAdapter = {
      fixtures: null,
      scenarios: null,
      snapshot: null,
      readEditableState,
      replaceEditableState(next) {
        ui.profile.value = next.profile;
        ui.lift.checked = next.liftUnavailable;
        ui.checkIn.value = next.checkIn;
        statuses = Object.assign(Object.create(null), next.statuses);
        barriers = Object.assign(Object.create(null), next.barriers);
        render("", true);
      },
      readReceipt: () => current
    };

    function renderRehearsalCards(selectedId, message, wording, canReset) {
      for (const button of rehearsalButtons) {
        const selected = button.dataset.rehearsalCard === selectedId;
        button.setAttribute("aria-pressed", String(selected));
        button.lastElementChild.hidden = !selected;
      }
      rehearsalSummary.textContent = wording;
      rehearsalSummary.hidden = !wording;
      rehearsalReset.disabled = !canReset;
      rehearsalStatus.textContent = message;
    }

    function setupRehearsalCards() {
      if (!rehearsalRoot || !rehearsalReset || !rehearsalStatus) return;
      const optionValues = select => Array.from(select.options)
        .filter(option => !option.disabled && !(option.parentElement.tagName === "OPTGROUP" && option.parentElement.disabled))
        .map(option => option.value);
      try {
        const fixtures = resolveRehearsalFixtures(baseline("step-free"), {
          graph, engine,
          profileOptions: optionValues(ui.profile),
          checkInOptions: optionValues(ui.checkIn),
          exitOptions: optionValues(ui.exit)
        });
        const scenarios = buildRehearsalScenarios(fixtures);
        for (const button of rehearsalButtons) {
          const id = button.dataset.rehearsalCard;
          const receipt = calculateEditableJourney(graph, engine, scenarios[id]);
          if (!matchRehearsalResult(id, receipt, fixtures)) {
            throw new Error(`“${button.firstElementChild.textContent}” does not produce the expected route.`);
          }
        }
        rehearsalAdapter.fixtures = fixtures;
        rehearsalAdapter.scenarios = scenarios;
      } catch (error) {
        renderRehearsalCards(null, `Rehearsal cards unavailable: ${error.message}`, "", false);
        return;
      }

      for (const button of rehearsalButtons) {
        button.disabled = false;
        button.addEventListener("click", () => {
          const id = button.dataset.rehearsalCard;
          const result = applyRehearsalCard(id, rehearsalAdapter);
          if (!result) {
            renderRehearsalCards(null, "Rehearsal card unavailable: result did not match the scenario", "", true);
            return;
          }
          renderRehearsalCards(id, `${button.firstElementChild.textContent}. ${result.wording}`, result.wording, true);
        });
      }
      rehearsalReset.addEventListener("click", () => {
        if (!resetRehearsalCards(rehearsalAdapter)) return;
        if (document.activeElement === rehearsalReset) rehearsalButtons[0].focus();
        renderRehearsalCards(null, "Rehearsal reset", "", false);
      });
    }

    const name = id => nodes.get(id).name;
    const linkName = link => `${name(link.from)} → ${name(link.to)}`;
    const legName = leg => `${leg.from.label} → ${leg.to.label}`;
    const localState = leg => STATE[leg.state].label;
    const routeText = path => path.nodeIds.map(name).join(" → ");
    const pathKey = path => path?.linkIds.join("|") ?? null;
    const issueKey = list => list.map(issue =>
      `${issue.code}:${issue.link?.id ?? ""}:${issue.detail ?? ""}`).join("|");

    for (const link of graph.links) {
      const option = element("option", linkName(link));
      option.value = link.id;
      ui.link.append(option);
    }

    function settings() {
      return {
        profile: ui.profile.value,
        liftUnavailable: ui.lift.checked,
        statuses,
        barriers
      };
    }

    function readEditableState() {
      return { ...settings(), checkIn: ui.checkIn.value };
    }

    function baseline(profile) {
      if (!baselines.has(profile)) {
        baselines.set(profile, evaluateJourney(graph, makeItinerary(), { profile }));
      }
      return baselines.get(profile);
    }

    function reason(issue) {
      if (issue.code === "direction") return "No directed connection in the venue graph";
      const label = linkName(issue.link);
      const labels = {
        door: "Link marked blocked",
        unverified: "Link is unverified",
        barrier: BARRIERS[issue.detail] ?? "Temporary barrier",
        lift: "Lift unavailable",
        steps: "Steps on a link",
        markings: "Link not recorded as well marked",
        noise: "Link not recorded as quiet"
      };
      return `${labels[issue.code]}: ${label}`;
    }

    function staffAction(issue) {
      if (issue.code === "direction") return "Confirm a legal direction of travel or relocate the stop.";
      const label = linkName(issue.link);
      switch (issue.code) {
        case "unverified": return `Verify passage in person (${label}); if unavailable, plan another route.`;
        case "door": return `Confirm with venue staff whether passage can reopen (${label}), or reroute.`;
        case "barrier": return `Have staff clear or bypass the barrier (${label}), then recheck.`;
        case "lift": return "Confirm lift service with the venue or relocate the affected stop to a reachable floor.";
        case "steps": return `Find a verified step-free connection that avoids ${label}.`;
        case "markings": return `Check signage, lighting and wayfinding on ${label}, or reroute.`;
        case "noise": return `Check sound levels on ${label} at event time, or reroute.`;
        default: return "Review the route with venue staff.";
      }
    }

    function actions(leg) {
      if (!leg.reached) return ["Resolve the first failed leg, then rehearse this leg again in sequence."];
      if (leg.state === "blocked") return [...new Set(leg.blockers.map(staffAction))];
      if (leg.state === "conditional") return [...new Set(leg.path.issues.map(staffAction))];
      return [`Walk the selected route to ${name(leg.to.id)} before guests arrive.`];
    }

    function tripText(result, entered) {
      if (result.state === "blocked") {
        return `First failed leg: ${legName(result.legs[result.firstFailedLeg])}. Later legs were checked separately.`;
      }
      if (result.state === "conditional") {
        const count = result.legs.filter(leg => leg.state === "conditional").length;
        return `Route found ${entered}; ${count} ${count === 1 ? "leg needs" : "legs need"} on-site verification.`;
      }
      return `Route confirmed. All 5 legs use confirmed links compatible with the selected profile. No unverified links or barriers.`;
    }

    function updateEditor() {
      const link = links.get(ui.link.value);
      ui.linkStatus.value = statuses[link.id] ?? link.door;
      ui.exit.value = statuses[EXIT] ?? links.get(EXIT).door;
      byId("link-meta").textContent = [
        link.oneWay ? "One-way; no reverse link" : "Reverse direction edited separately",
        link.stepFree ? "Step-free" : "Steps",
        link.liftDependent ? "Lift-dependent" : null,
        link.wellMarked ? "Well marked" : "Not well marked",
        link.quiet ? "Quiet" : "Not quiet",
        barriers[link.id] ? "Barrier present" : null
      ].filter(Boolean).join(" · ");
      ui.barrierAdd.textContent = barriers[link.id] ? "Replace barrier" : "Add barrier";

      const entries = Object.entries(barriers);
      ui.barriers.replaceChildren();
      if (!entries.length) {
        ui.barriers.append(element("p", "No active temporary barriers.", "barrier-empty"));
        return;
      }
      const list = element("ul", undefined, "barrier-list");
      for (const [id, type] of entries) {
        const row = element("li");
        const label = linkName(links.get(id));
        const remove = element("button", "Remove barrier", "button button-neutral");
        remove.type = "button";
        remove.setAttribute("aria-label", `Remove barrier on ${label}`);
        remove.addEventListener("click", () => {
          delete barriers[id];
          render(`Barrier removed on ${label}.`);
          ui.barrierAdd.focus();
        });
        row.append(element("span", `${BARRIERS[type]} · ${label}`), remove);
        list.append(row);
      }
      ui.barriers.append(list);
    }

    function renderTimeline() {
      byId("start-stop").textContent = "Start at Arrival / Drop-off";
      ui.timeline.replaceChildren();
      for (const [index, leg] of current.legs.entries()) {
        const first = index === current.firstFailedLeg;
        const row = element("li", undefined, first ? "leg leg-first-failure" : "leg");
        row.dataset.index = String(index + 1).padStart(2, "0");
        const heading = element("div", undefined, "leg-heading");
        heading.append(element("span", legName(leg), "leg-name"), badge(leg.state));
        row.append(heading);
        if (first) row.append(element("p", "First failed leg", "interrupt"));
        if (!leg.reached) row.append(element("p", "Not reached in sequence • status below this point is for the isolated leg."));
        if (leg.path) {
          row.append(element("p", routeText(leg.path)));
          for (const issue of leg.path.issues) row.append(element("p", `${reason(issue)}.`));
          const factors = explainFactors(leg.path, settings());
          if (factors.length) {
            const details = element("details", undefined, "factors");
            details.append(element("summary", "Why this route?"));
            const list = element("ul");
            for (const f of factors) {
              const li = element("li", f.message);
              li.dataset.factorType = f.type;
              list.append(li);
            }
            details.append(list);
            row.append(details);
          }
        } else {
          const directionOnly = leg.blockers[0].code === "direction";
          const detail = leg.blockers.map(reason).join("; ");
          row.append(element("p", directionOnly ? `${detail}.` : `On one possible connection: ${detail}.`));
        }
        if (leg.alternative) {
          const alternative = element("details", undefined, "alternative");
          alternative.append(
            element("summary", `Alternative · ${STATE[leg.alternative.state].label}`),
            element("p", routeText(leg.alternative))
          );
          for (const issue of leg.alternative.issues) alternative.append(element("p", `${reason(issue)}.`));
          row.append(alternative);
        }
        ui.timeline.append(row);
      }
    }

    function geometry(link) {
      const [x, y] = POSITIONS[link.from];
      const [tx, ty] = POSITIONS[link.to];
      if (link.liftDependent || (link.from.startsWith("stairs") && link.to.startsWith("stairs"))) {
        const h = link.liftDependent ? 54 : 70;
        return `M${x},${y} V${h} H${tx} V${ty}`;
      }
      return `M${x},${y} L${tx},${ty}`;
    }

    function renderMap() {
      const base = byId("map-links");
      const overlay = byId("map-routes");
      const points = byId("map-nodes");
      base.replaceChildren();
      overlay.replaceChildren();
      points.replaceChildren();

      const conditions = settings();
      const pairs = new Map();
      for (const link of graph.links) {
        const key = [link.from, link.to].sort().join("|");
        if (!pairs.has(key)) pairs.set(key, []);
        pairs.get(key).push(link);
      }
      for (const pair of pairs.values()) {
        const link = pair[0];
        const flags = pair.map(edge => inspectLink(edge, conditions));
        let style = "map-link";
        if (flags.every(flag => flag.blockers.length)) style += " map-link-restricted";
        else if (flags.some(flag => flag.issues.length)) style += " map-link-unverified";
        base.append(svg("path", { d: geometry(link), class: style }));
        if (link.oneWay) {
          const [x, y] = POSITIONS[link.from];
          const [tx, ty] = POSITIONS[link.to];
          const mx = (x + tx) / 2;
          const my = (y + ty) / 2;
          const angle = Math.atan2(ty - y, tx - x) * 180 / Math.PI;
          base.append(svg("path", {
            d: "M-5,-4 L3,0 L-5,4 Z", class: "map-arrow",
            transform: `translate(${mx} ${my - 7}) rotate(${angle})`
          }));
        }
      }

      const all = ui.mapLeg.value === "all";
      const showing = all ? current.legs.filter(leg => leg.reached) : [current.legs[Number(ui.mapLeg.value)]];
      const painted = new Map();
      for (const leg of showing) {
        for (const id of leg.path?.linkIds ?? []) {
          const link = links.get(id);
          const key = [link.from, link.to].sort().join("|");
          const state = leg.state === "conditional" || painted.get(key)?.state === "conditional"
            ? "conditional" : "confirmed";
          painted.set(key, { link, state });
        }
      }
      for (const { link, state } of painted.values()) {
        const d = geometry(link);
        overlay.append(svg("path", {
          d, class: state === "conditional" ? "map-route map-route-conditional" : "map-route"
        }));
        if (state === "confirmed") overlay.append(svg("path", { d, class: "map-flow" }));
      }

      const failure = showing.find(leg => leg.state === "blocked");
      const stops = new Set(current.itinerary.map(stop => stop.id));
      for (const [id, [x, y, label]] of Object.entries(POSITIONS)) {
        const failed = failure?.from.id === id;
        const isStop = stops.has(id);
        const activeCheckIn = id === current.itinerary[2].id;
        points.append(svg("circle", {
          cx: x, cy: y, r: failed ? 7.5 : isStop ? 6 : 4.2,
          class: `map-point${failed ? " map-point-fail" : isStop ? " map-point-stop" : ""}`
        }));
        if (failed) {
          points.append(svg("path", {
            d: `M${x - 3},${y - 3} l6,6 m0,-6 l-6,6`, class: "map-cut"
          }));
        }
        const labelNode = svg("text", { x, y: y + 22, "text-anchor": "middle", class: "map-label" });
        labelNode.textContent = id === "lobby" && activeCheckIn ? "Lobby · Check-in" : label;
        points.append(labelNode);
      }
      let note;
      if (all) {
        note = failure ? `Journey drawn up to the start of the failed leg: ${legName(failure)}.`
          : "Showing all five legs. A dashed route segment belongs to a leg that needs verification.";
      } else {
        const leg = showing[0];
        note = `${legName(leg)} · ${localState(leg)}${leg.reached ? "" : " in isolation (not reached in sequence)"}.`;
      }
      byId("map-note").textContent = note;
      byId("map-desc").textContent = `Ground and mezzanine schematic. ${note} See the itinerary for route details.`;
    }

    function receiptChange(before, after) {
      const details = [];
      if (before.from.id !== after.from.id || before.to.id !== after.to.id) {
        details.push(`Stop moved: ${name(before.from.id)} → ${name(before.to.id)} became ${name(after.from.id)} → ${name(after.to.id)}.`);
      }
      if (pathKey(before.path) !== pathKey(after.path)) {
        if (before.path && after.path) details.push("Selected path changed.");
        else if (before.path) details.push("Previously selected path is no longer available.");
        else if (after.path) details.push("A usable path is now available.");
      }
      if (before.path && after.path && issueKey(before.path.issues) !== issueKey(after.path.issues)) {
        details.push(after.path.issues.length ? "Selected path now includes different verification needs." :
          "Selected path no longer includes unverified links.");
      }
      if (after.reached !== before.reached) {
        details.push(after.reached ? "This leg is back in sequence." : "An earlier failure prevents reaching this leg.");
      }
      if (after.state === "blocked" && issueKey(before.blockers) !== issueKey(after.blockers)) {
        details.push("The engine found different blocking conditions.");
      }
      const alternativeChanged = pathKey(before.alternative) !== pathKey(after.alternative) ||
        before.alternative?.state !== after.alternative?.state ||
        issueKey(before.alternative?.issues ?? []) !== issueKey(after.alternative?.issues ?? []);
      if (alternativeChanged) details.push("Best available alternative changed.");
      return details.length ? details.join(" ") : "No change to this leg.";
    }

    function renderReceipt(before) {
      byId("receipt-summary").textContent = `${STATE[before.state].label} before → ${STATE[current.state].label} now · ${PROFILES[ui.profile.value].label}`;
      ui.receipt.replaceChildren();
      for (const [index, leg] of current.legs.entries()) {
        const prior = before.legs[index];
        const row = element("tr");
        const change = element("th", legName(leg));
        change.scope = "row";
        change.append(element("p", receiptChange(prior, leg), "receipt-note"));

        const effect = element("td");
        const labels = element("div", undefined, "receipt-labels");
        const arrow = element("span", "→");
        arrow.setAttribute("aria-label", "to");
        labels.append(badge(prior.state), arrow, badge(leg.state));
        effect.append(labels);
        if (!leg.reached) effect.append(element("p", "Not reached; after status is for this leg alone."));
        if (index === current.firstFailedLeg) effect.append(element("p", "First failed leg.", "receipt-note"));
        if (leg.state === "blocked") {
          effect.append(element("p", leg.blockers.map(reason).join("; ") + ".", "receipt-note"));
        } else if (leg.state === "conditional") {
          effect.append(element("p", leg.path.issues.map(reason).join("; ") + ".", "receipt-note"));
        } else if (pathKey(prior.path) !== pathKey(leg.path)) {
          effect.append(element("p", routeText(leg.path), "receipt-note"));
        }
        row.append(change, effect, element("td", actions(leg).join(" ")));
        ui.receipt.append(row);
      }
    }

function exportChecklistCSV() {
  const rows = [["Step", "Action", "Status"]];
  const first = current.legs[current.firstFailedLeg];
  if (first) rows.push(["1", `Resolve before opening — ${legName(first)}: ${actions(first).join(" ")}`, "Blocker"]);
  const seen = new Set();
  let step = first ? 2 : 1;
  for (const leg of current.legs) {
    if (!leg.reached || leg.state !== "conditional") continue;
    for (const action of actions(leg)) {
      if (!seen.has(action)) {
        rows.push([String(step++), action, "Verify on-site"]);
        seen.add(action);
      }
    }
  }
  for (const leg of current.legs) {
    if (leg.state === "confirmed" && leg.reached) {
      rows.push([String(step++), `Walk ${legName(leg)}: ${routeText(leg.path)}.`, "Confirmed"]);
    }
  }
  if (first) rows.push([String(step++), "Once the first failure is resolved, rerun the rehearsal and walk the remaining legs in order.", "Follow-up"]);
  if (ui.checkIn.value === "lobby") rows.push([String(step++), "Set up check-in in the Lobby. Update guest directions and brief staff at the Entrance.", "Setup"]);
  rows.push([String(step), "Assign a staff contact for door, lift, queue or wayfinding changes during the event.", "Standby"]);
  const csv = rows.map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `access-rehearsal-checklist-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  byId("live").textContent = "Checklist exported as CSV.";
}

function exportStateJSON() {
  const state = {
    profile: ui.profile.value,
    liftUnavailable: ui.lift.checked,
    checkIn: ui.checkIn.value,
    exitDoor: ui.exit.value,
    statuses,
    barriers,
    timestamp: new Date().toISOString()
  };
  const json = JSON.stringify(state, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `access-rehearsal-state-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  byId("live").textContent = "Rehearsal state exported as JSON.";
}

function importStateJSON() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "application/json";
  input.addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        if (imported.profile) ui.profile.value = imported.profile;
        if (typeof imported.liftUnavailable === "boolean") ui.lift.checked = imported.liftUnavailable;
        if (imported.checkIn) ui.checkIn.value = imported.checkIn;
        if (imported.exitDoor) ui.exit.value = imported.exitDoor;
        if (imported.statuses) statuses = imported.statuses;
        if (imported.barriers) barriers = imported.barriers;
        render("State imported.");
      } catch (err) {
        byId("live").textContent = `Import failed: ${err.message}`;
      }
    };
    reader.readAsText(file);
  });
  input.click();
}

    function mountChecklistToolbar() {
      const plan = byId("checklist");
      const toolbar = element("div", undefined, "checklist-toolbar");
      const csvBtn = element("button", "Export CSV", "button button-neutral");
      csvBtn.type = "button";
      csvBtn.setAttribute("aria-label", "Export checklist as CSV");
      csvBtn.addEventListener("click", exportChecklistCSV);
      const jsonBtn = element("button", "Export JSON", "button button-neutral");
      jsonBtn.type = "button";
      jsonBtn.setAttribute("aria-label", "Export full rehearsal state as JSON");
      jsonBtn.addEventListener("click", exportStateJSON);
      const importBtn = element("button", "Import JSON", "button button-neutral");
      importBtn.type = "button";
      importBtn.setAttribute("aria-label", "Import rehearsal state from JSON file");
      importBtn.addEventListener("click", () => importStateJSON());
      toolbar.append(csvBtn, jsonBtn, importBtn);
      plan.parentNode.insertBefore(toolbar, plan);
    }

    function renderChecklist() {
      const plan = byId("checklist");
      const modified = Object.keys(statuses).length;
      const barrierCount = Object.keys(barriers).length;
      byId("print-context").textContent = [
        "Harbor Hall (fictional)",
        PROFILES[ui.profile.value].label,
        `Check-in: ${ui.checkIn.value === "lobby" ? "Lobby" : "Mezzanine"}`,
        `Lift: ${ui.lift.checked ? "unavailable" : "in service"}`,
        `Exit: ${ui.exit.selectedOptions[0]?.textContent ?? DOOR[statuses[EXIT] ?? links.get(EXIT).door]}`,
        `${modified} link status ${modified === 1 ? "edit" : "edits"}, ${barrierCount} active ${barrierCount === 1 ? "barrier" : "barriers"}`,
        `Trip: ${STATE[current.state].label}`
      ].join(" · ");
      plan.replaceChildren();
      const first = current.legs[current.firstFailedLeg];
      if (first) {
        plan.append(element("li", `Resolve before opening — ${legName(first)}: ${actions(first).join(" ")}`));
      }
      const seen = new Set();
      for (const leg of current.legs) {
        if (!leg.reached || leg.state !== "conditional") continue;
        for (const action of actions(leg)) {
          if (!seen.has(action)) plan.append(element("li", action));
          seen.add(action);
        }
      }
      for (const leg of current.legs) {
        if (leg.state === "confirmed" && leg.reached) {
          plan.append(element("li", `Walk ${legName(leg)}: ${routeText(leg.path)}.`));
        }
      }
      if (first) plan.append(element("li", "Once the first failure is resolved, rerun the rehearsal and walk the remaining legs in order."));
      if (ui.checkIn.value === "lobby") {
        plan.append(element("li", "Set up check-in in the Lobby. Update guest directions and brief staff at the Entrance."));
      }
      plan.append(element("li", "Assign a staff contact for door, lift, queue or wayfinding changes during the event."));
    }

    function render(announcement, fromRehearsalCards = false) {
      if (!fromRehearsalCards && rehearsalAdapter.scenarios) {
        const hadSelection = rehearsalButtons.some(
          button => button.getAttribute("aria-pressed") === "true"
        );
        renderRehearsalCards(
          null,
          hadSelection ? "Rehearsal selection cleared; your edits are kept." : "",
          "",
          rehearsalAdapter.snapshot !== null
        );
      }
      const config = readEditableState();
      current = calculateEditableJourney(graph, engine, config);
      byId("profile-help").textContent = PROFILES[config.profile].help;
      byId("trip-badge").replaceChildren(badge(current.state));
      const summary = tripText(current, "under entered conditions");
      byId("trip-summary").textContent = summary;
      updateEditor();
      renderTimeline();
      renderMap();
      renderReceipt(baseline(config.profile));
      renderChecklist();
      if (announcement) byId("live").textContent = `${announcement} ${STATE[current.state].label}. ${summary}`;
    }

    function setStatus(id, status) {
      if (status === links.get(id).door) delete statuses[id];
      else statuses[id] = status;
      render(`${linkName(links.get(id))}: ${DOOR[status]}.`);
    }

    function reset(announce = false) {
      statuses = Object.create(null);
      barriers = Object.create(null);
      ui.profile.value = "step-free";
      ui.lift.checked = false;
      ui.checkIn.value = "mezzanine";
      ui.link.value = EXIT;
      ui.barrierType.value = "equipment";
      ui.mapLeg.value = "all";
      render(announce ? "Rehearsal reset." : "");
    }

    ui.profile.addEventListener("change", () => render(`Profile: ${PROFILES[ui.profile.value].label}.`));
    ui.lift.addEventListener("change", () => render(ui.lift.checked ? "Lift unavailable." : "Lift in service."));
    ui.checkIn.addEventListener("change", () => render(`Check-in moved to ${ui.checkIn.selectedOptions[0].textContent}.`));
    ui.exit.addEventListener("change", () => setStatus(EXIT, ui.exit.value));
    ui.linkStatus.addEventListener("change", () => setStatus(ui.link.value, ui.linkStatus.value));
    ui.link.addEventListener("change", updateEditor);
    ui.mapLeg.addEventListener("change", renderMap);
    ui.barrierAdd.addEventListener("click", () => {
      const id = ui.link.value;
      const type = ui.barrierType.value;
      barriers[id] = type;
      render(`${BARRIERS[type]} on ${linkName(links.get(id))}.`);
    });
    byId("reset").addEventListener("click", () => {
      rehearsalAdapter.snapshot = null;
      reset(true);
    });
    byId("print").addEventListener("click", () => window.print());
    mountChecklistToolbar();
    setupRehearsalCards();
    reset();

    if (returnModules) {
      try {
        const { roundtrip, returnUI } = returnModules;
        const preset = returnUI.parseReturnPreset(location.search);
        const section = byId("return-rehearsal");
        const notice = byId("return-preset-notice");
        if (preset.kind === "invalid") {
          notice.textContent = "This rehearsal link is not available. Start a new rehearsal.";
          notice.hidden = false;
        } else {
          const fixture = roundtrip.DEMO_ROUND_TRIP;
          const result = roundtrip.evaluateRoundTrip(fixture);
          section.innerHTML = returnUI.renderReturnSection(result, fixture);
          section.hidden = false;
          if (preset.kind === "demo") {
            const heading = section.querySelector("#return-heading");
            if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus(); }
          }
        }
      } catch (error) {
        byId("return-rehearsal").hidden = true;
        console.warn("Return rehearsal could not be loaded", error);
      }
    }
  }

  let returnModules = null;
  // Static hosting uses exported modules. Direct file opening uses the
  // identical engine factory in this classic script.
  if (location.protocol === "file:") {
    start(createEngine());
  } else {
    Promise.all([
      import("./engine.js"),
      Promise.all([import("./roundtrip.js"), import("./return-ui.js")])
        .catch(error => { console.warn("Return rehearsal modules could not be loaded", error); return null; })
    ]).then(([engine, modules]) => {
      if (modules) returnModules = { roundtrip: modules[0], returnUI: modules[1] };
      start(engine);
    }).catch(error => {
      console.error("Access Rehearsal could not start", error);
      const notice = element("p", "The rehearsal could not start. Check that all app files were published together, then reload.", "notice");
      notice.setAttribute("role", "alert");
      byId("rehearsal").prepend(notice);
    });
  }
})();
