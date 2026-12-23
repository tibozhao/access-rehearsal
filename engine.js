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

const { PROFILES, BARRIERS, createVenue, makeItinerary, inspectLink, evaluateJourney, explainFactors, explainRoute } = createEngine();
export { PROFILES, BARRIERS, createVenue, makeItinerary, inspectLink, evaluateJourney, explainFactors, explainRoute };