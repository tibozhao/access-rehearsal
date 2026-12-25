// app/roundtrip.js

const LIMITATION =
  "Based on the routes and times entered; this is not a guarantee or live venue status.";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isId(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isTime(value) {
  return Number.isFinite(value) && Number.isInteger(value);
}

function isIsoDate(value) {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    (() => {
      const datePart = value.slice(0, 10);
      const parsed = new Date(`${datePart}T00:00:00.000Z`);
      return Number.isFinite(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === datePart;
    })();
}

function validateAvailability(availability, errors, path = "availability") {
  if (!Array.isArray(availability)) {
    errors.push(`${path} must be an array`);
    return;
  }

  const ids = new Set();
  availability.forEach((resource, index) => {
    const base = `${path}[${index}]`;
    if (!isObject(resource)) {
      errors.push(`${base} must be an object`);
      return;
    }

    if (!isId(resource.resourceId)) {
      errors.push(`${base}.resourceId must be a nonempty string`);
    } else if (ids.has(resource.resourceId)) {
      errors.push(`${base}.resourceId must be unique`);
    } else {
      ids.add(resource.resourceId);
    }

    if (!Array.isArray(resource.intervals)) {
      errors.push(`${base}.intervals must be an array`);
      return;
    }

    let previousEnd = null;
    resource.intervals.forEach((interval, intervalIndex) => {
      const intervalPath = `${base}.intervals[${intervalIndex}]`;
      if (!isObject(interval)) {
        errors.push(`${intervalPath} must be an object`);
        return;
      }

      const validStart = isTime(interval.start);
      const validEnd = isTime(interval.end);
      if (!validStart) errors.push(`${intervalPath}.start must be a finite integer`);
      if (!validEnd) errors.push(`${intervalPath}.end must be a finite integer`);
      if (validStart && validEnd && interval.start >= interval.end) {
        errors.push(`${intervalPath}.end must be after start`);
      }
      if (validStart && previousEnd !== null && interval.start < previousEnd) {
        errors.push(`${intervalPath}.start must not overlap or precede the previous interval`);
      }
      if (validEnd) previousEnd = interval.end;
      if (interval.state !== "open" && interval.state !== "closed") {
        errors.push(`${intervalPath}.state must be open or closed`);
      }
    });
  });
}

function validateLegData(leg, path, errors, legIds, pointIds) {
  if (!isObject(leg)) {
    errors.push(`${path} must be an object`);
    return;
  }

  if (!isId(leg.id)) {
    errors.push(`${path}.id must be a nonempty string`);
  } else if (legIds.has(leg.id)) {
    errors.push(`${path}.id must be unique`);
  } else {
    legIds.add(leg.id);
  }

  for (const field of ["from", "to"]) {
    if (!isId(leg[field])) {
      errors.push(`${path}.${field} must be a nonempty string`);
    } else if (pointIds && !pointIds.has(leg[field])) {
      errors.push(`${path}.${field} must reference a point`);
    }
  }

  if (!isTime(leg.durationMs) || leg.durationMs < 0) {
    errors.push(`${path}.durationMs must be a nonnegative finite integer`);
  }

  if (!Array.isArray(leg.resourceIds)) {
    errors.push(`${path}.resourceIds must be an array`);
  } else {
    const resourceIds = new Set();
    leg.resourceIds.forEach((id, index) => {
      if (!isId(id)) {
        errors.push(`${path}.resourceIds[${index}] must be a nonempty string`);
      } else if (resourceIds.has(id)) {
        errors.push(`${path}.resourceIds[${index}] must be unique within the leg`);
      } else {
        resourceIds.add(id);
      }
    });
  }

  if (!Array.isArray(leg.facts)) {
    errors.push(`${path}.facts must be an array`);
  } else {
    leg.facts.forEach((fact, index) => {
      const factPath = `${path}.facts[${index}]`;
      if (!isObject(fact)) {
        errors.push(`${factPath} must be an object`);
        return;
      }
      if (typeof fact.value !== "string" && typeof fact.value !== "boolean") {
        errors.push(`${factPath}.value must be a string or boolean`);
      }
      if (!["documented", "assumption", "unknown"].includes(fact.label)) {
        errors.push(`${factPath}.label must be documented, assumption or unknown`);
      }
      if (fact.sourceUrl !== undefined && typeof fact.sourceUrl !== "string") {
        errors.push(`${factPath}.sourceUrl must be a string`);
      }
      if (fact.label === "documented" && !isIsoDate(fact.checkedAt)) {
        errors.push(`${factPath}.checkedAt must be an ISO date for a documented fact`);
      } else if (fact.checkedAt !== undefined && !isIsoDate(fact.checkedAt)) {
        errors.push(`${factPath}.checkedAt must be an ISO date`);
      }
    });
  }
}

function validateRoute(legs, path, errors, legIds, pointIds, from, to) {
  if (!Array.isArray(legs)) {
    errors.push(`${path} must be an array`);
    return;
  }

  legs.forEach((leg, index) => {
    const legPath = `${path}[${index}]`;
    validateLegData(leg, legPath, errors, legIds, pointIds);

    if (!isObject(leg)) return;
    if (index === 0 && isId(from) && leg.from !== from) {
      errors.push(`${legPath}.from must be ${from}`);
    }
    if (index > 0 && isObject(legs[index - 1]) &&
        leg.from !== legs[index - 1].to) {
      errors.push(`${legPath}.from must match the previous leg's to`);
    }
    if (index === legs.length - 1 && isId(to) && leg.to !== to) {
      errors.push(`${legPath}.to must be ${to}`);
    }
  });

  if (legs.length === 0 && isId(from) && isId(to) && from !== to) {
    errors.push(`${path} cannot be empty unless its endpoints match`);
  }
}

function routeEnd(legs, startAt, path, errors) {
  if (!Array.isArray(legs) || !isTime(startAt)) return null;
  let time = startAt;
  for (let index = 0; index < legs.length; index += 1) {
    const leg = legs[index];
    if (!isObject(leg) || !isTime(leg.durationMs) || leg.durationMs < 0) {
      return null;
    }
    const next = time + leg.durationMs;
    if (!isTime(next) || next - time !== leg.durationMs) {
      errors.push(`${path}[${index}].durationMs produces an invalid end time`);
      return null;
    }
    time = next;
  }
  return time;
}

export function validateRoundTrip(input) {
  const errors = [];
  if (!isObject(input)) {
    return { ok: false, errors: ["roundTrip must be an object"] };
  }

  if (input.version !== 1) errors.push("version must be 1");

  const pointIds = new Set();
  if (!Array.isArray(input.points) || input.points.length === 0) {
    errors.push("points must be a nonempty array");
  } else {
    input.points.forEach((point, index) => {
      const path = `points[${index}]`;
      if (!isObject(point)) {
        errors.push(`${path} must be an object`);
        return;
      }
      if (!isId(point.id)) {
        errors.push(`${path}.id must be a nonempty string`);
      } else if (pointIds.has(point.id)) {
        errors.push(`${path}.id must be unique`);
      } else {
        pointIds.add(point.id);
      }
      if (!isId(point.name)) errors.push(`${path}.name must be a nonempty string`);
    });
  }

  if (!isTime(input.departureAt)) {
    errors.push("departureAt must be a finite integer");
  }
  if (!isTime(input.returnAt)) {
    errors.push("returnAt must be a finite integer");
  }

  validateAvailability(input.availability, errors);

  const legIds = new Set();
  validateRoute(input.outbound, "outbound", errors, legIds, pointIds);

  const outbound = Array.isArray(input.outbound) ? input.outbound : [];
  const firstLeg = outbound[0];
  const lastLeg = outbound[outbound.length - 1];
  const origin = isObject(firstLeg) && isId(firstLeg.from)
    ? firstLeg.from
    : input.points?.[0]?.id;
  const destination = isObject(lastLeg) && isId(lastLeg.to)
    ? lastLeg.to
    : origin;

  validateRoute(
    input.plannedReturn, "plannedReturn", errors, legIds, pointIds,
    destination, origin
  );

  const outboundEnd = routeEnd(input.outbound, input.departureAt, "outbound", errors);
  if (outboundEnd !== null && isTime(input.returnAt) && input.returnAt < outboundEnd) {
    errors.push("returnAt must be at or after outbound arrival");
  }
  routeEnd(input.plannedReturn, input.returnAt, "plannedReturn", errors);

  const arrivals = new Map();
  if (isId(origin) && isTime(input.departureAt)) {
    arrivals.set(origin, [input.departureAt]);
  }
  let arrival = input.departureAt;
  outbound.forEach(leg => {
    if (!isObject(leg) || !isTime(arrival) ||
        !isTime(leg.durationMs) || leg.durationMs < 0) {
      arrival = null;
      return;
    }
    const next = arrival + leg.durationMs;
    if (!isTime(next) || next - arrival !== leg.durationMs) {
      arrival = null;
      return;
    }
    arrival = next;
    if (isId(leg.to)) {
      if (!arrivals.has(leg.to)) arrivals.set(leg.to, []);
      arrivals.get(leg.to).push(arrival);
    }
  });

  if (!isObject(input.switchPlans)) {
    errors.push("switchPlans must be an object");
  } else {
    Object.keys(input.switchPlans).sort().forEach(pointId => {
      const path = `switchPlans[${JSON.stringify(pointId)}]`;
      const plans = input.switchPlans[pointId];
      if (!arrivals.has(pointId)) {
        errors.push(`${path} must reference an outbound point`);
      }
      if (!Array.isArray(plans)) {
        errors.push(`${path} must be an array of plans`);
        return;
      }
      plans.forEach((plan, index) => {
        const planPath = `${path}[${index}]`;
        validateRoute(plan, planPath, errors, legIds, pointIds, pointId, origin);
        for (const startAt of arrivals.get(pointId) || []) {
          routeEnd(plan, startAt, planPath, errors);
        }
      });
    });
  }

  return { ok: errors.length === 0, errors };
}

function throwIfErrors(errors) {
  if (errors.length) {
    throw new TypeError(`Invalid input: ${errors.join("; ")}`);
  }
}

function combineStatus(a, b) {
  if (a === "blocked" || b === "blocked") return "blocked";
  if (a === "conditional" || b === "conditional") return "conditional";
  return "confirmed";
}

function evaluateLegUnchecked(leg, startAt, availability) {
  const endAt = startAt + leg.durationMs;
  const resources = new Map(availability.map(resource => [resource.resourceId, resource]));
  let status = "confirmed";
  const reasons = [];

  for (const resourceId of leg.resourceIds) {
    const resource = resources.get(resourceId);
    if (!resource) {
      status = combineStatus(status, "conditional");
      reasons.push(`Resource ${resourceId}: availability is missing.`);
      continue;
    }

    if (startAt === endAt) {
      const interval = resource.intervals.find(item =>
        item.start <= startAt && startAt < item.end
      );
      if (!interval) {
        status = combineStatus(status, "conditional");
        reasons.push(`Resource ${resourceId}: state at the start is unknown.`);
      } else if (interval.state === "closed") {
        status = "blocked";
        reasons.push(`Resource ${resourceId}: closed at the start.`);
      }
      continue;
    }

    let coveredUntil = startAt;
    let gap = false;
    let closed = false;
    for (const interval of resource.intervals) {
      if (interval.end <= startAt) continue;
      if (interval.start >= endAt) break;
      if (interval.start > coveredUntil) gap = true;
      if (interval.state === "closed") closed = true;
      coveredUntil = Math.max(coveredUntil, Math.min(interval.end, endAt));
    }
    if (coveredUntil < endAt) gap = true;
    if (closed) {
      status = "blocked";
      reasons.push(`Resource ${resourceId}: closed during traversal.`);
    }
    if (gap) {
      status = combineStatus(status, "conditional");
      reasons.push(`Resource ${resourceId}: availability has a gap.`);
    }
  }

  leg.facts.forEach((fact, index) => {
    if (fact.label === "unknown" || fact.label === "assumption") {
      status = combineStatus(status, "conditional");
      reasons.push(`Fact ${index + 1}: ${fact.label} (${String(fact.value)}).`);
    }
  });

  return { status, endAt, reasons };
}

export function evaluateLeg(leg, startAt, availability) {
  const errors = [];
  validateLegData(leg, "leg", errors, new Set(), null);
  if (!isTime(startAt)) errors.push("startAt must be a finite integer");
  validateAvailability(availability, errors);
  routeEnd([leg], startAt, "legs", errors);
  throwIfErrors(errors);
  return evaluateLegUnchecked(leg, startAt, availability);
}

function evaluateLegsUnchecked(legs, startAt, availability) {
  let status = "confirmed";
  let endAt = startAt;
  const results = legs.map(leg => {
    const result = evaluateLegUnchecked(leg, endAt, availability);
    endAt = result.endAt;
    status = combineStatus(status, result.status);
    return { ...result, legId: leg.id };
  });
  return { status, endAt, legs: results };
}

export function evaluateLegs(legs, startAt, availability) {
  const errors = [];
  validateRoute(legs, "legs", errors, new Set(), null);
  if (!isTime(startAt)) errors.push("startAt must be a finite integer");
  validateAvailability(availability, errors);
  routeEnd(legs, startAt, "legs", errors);
  throwIfErrors(errors);
  return evaluateLegsUnchecked(legs, startAt, availability);
}

function findLastSwitchPointUnchecked(roundTrip) {
  const origin = roundTrip.outbound.length
    ? roundTrip.outbound[0].from
    : roundTrip.points[0].id;
  const candidates = [];
  let arrivalAt = roundTrip.departureAt;
  let prefixStatus = "confirmed";
  let prefixReasons = [];

  function consider(pointId) {
    const plans = Object.prototype.hasOwnProperty.call(roundTrip.switchPlans, pointId)
      ? roundTrip.switchPlans[pointId]
      : null;

    if (!plans || plans.length === 0) {
      candidates.push({
        pointId, arrivalAt, status: "conditional",
        reasons: [...prefixReasons, `Switch plans for ${pointId} are unknown.`]
      });
      return;
    }

    const results = plans.map(plan =>
      evaluateLegsUnchecked(plan, arrivalAt, roundTrip.availability)
    );
    const selected = results.find(result => result.status === "confirmed") ||
      results.find(result => result.status === "conditional");

    if (!selected) {
      candidates.push({
        pointId, arrivalAt, status: "blocked",
        reasons: [
          ...prefixReasons,
          ...results.flatMap(result => result.legs.flatMap(leg => leg.reasons))
        ]
      });
      return;
    }

    candidates.push({
      pointId,
      arrivalAt,
      status: combineStatus(prefixStatus, selected.status),
      reasons: [
        ...prefixReasons,
        ...selected.legs.flatMap(leg => leg.reasons)
      ]
    });
  }

  consider(origin);
  for (const leg of roundTrip.outbound) {
    const result = evaluateLegUnchecked(leg, arrivalAt, roundTrip.availability);
    arrivalAt = result.endAt;
    prefixStatus = combineStatus(prefixStatus, result.status);
    prefixReasons = [...prefixReasons, ...result.reasons];
    if (prefixStatus === "blocked") break;
    consider(leg.to);
  }

  let selectedIndex = -1;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (candidates[index].status === "confirmed") {
      selectedIndex = index;
      break;
    }
  }
  if (selectedIndex === -1) {
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      if (candidates[index].status === "conditional") {
        selectedIndex = index;
        break;
      }
    }
  }

  if (selectedIndex === -1) {
    return {
      pointId: null,
      arrivalAt: null,
      status: "none",
      laterPointUncertain: false,
      reasons: [
        ...candidates.flatMap(candidate => candidate.reasons),
        "No change-of-plan point can be identified from the entered routes.",
        LIMITATION
      ]
    };
  }

  const selected = candidates[selectedIndex];
  const laterPointUncertain = candidates
    .slice(selectedIndex + 1)
    .some(candidate => candidate.status === "conditional");
  const reasons = [...selected.reasons];
  if (laterPointUncertain) {
    reasons.push("A later place may work, but there is not enough information to confirm it.");
  }
  reasons.push(LIMITATION);

  return {
    pointId: selected.pointId,
    arrivalAt: selected.arrivalAt,
    status: selected.status,
    laterPointUncertain,
    reasons
  };
}

export function findLastSwitchPoint(roundTrip) {
  const validation = validateRoundTrip(roundTrip);
  throwIfErrors(validation.errors);
  return findLastSwitchPointUnchecked(roundTrip);
}

export function evaluateRoundTrip(roundTrip) {
  const validation = validateRoundTrip(roundTrip);
  throwIfErrors(validation.errors);

  const outbound = evaluateLegsUnchecked(
    roundTrip.outbound, roundTrip.departureAt, roundTrip.availability
  );
  const plannedReturn = evaluateLegsUnchecked(
    roundTrip.plannedReturn, roundTrip.returnAt, roundTrip.availability
  );
  const lastSwitchPoint = findLastSwitchPointUnchecked(roundTrip);
  return {
    outbound,
    plannedReturn,
    lastSwitchPoint,
    reasons: [
      ...outbound.legs.flatMap(leg => leg.reasons),
      ...plannedReturn.legs.flatMap(leg => leg.reasons),
      ...lastSwitchPoint.reasons
    ]
  };
}

const FIVE_MINUTES = 5 * 60 * 1000;
const demoFact = () => ({
  value: "Fictional demonstration fact; not venue evidence",
  label: "documented",
  checkedAt: "2030-06-01"
});
const demoLeg = (id, from, to, resourceIds = []) => ({
  id, from, to, durationMs: FIVE_MINUTES, resourceIds, facts: [demoFact()]
});

export const DEMO_ROUND_TRIP = {
  version: 1,
  points: [
    { id: "entrance", name: "Entrance" },
    { id: "hall", name: "Hall" },
    { id: "lift-lobby", name: "Lift lobby" },
    { id: "gallery", name: "Gallery" }
  ],
  outbound: [
    demoLeg("out-entrance-hall", "entrance", "hall"),
    demoLeg("out-hall-lobby", "hall", "lift-lobby"),
    demoLeg("out-lobby-gallery", "lift-lobby", "gallery", ["lift"])
  ],
  plannedReturn: [
    demoLeg("return-gallery-lobby", "gallery", "lift-lobby", ["lift"]),
    demoLeg("return-lobby-hall", "lift-lobby", "hall"),
    demoLeg("return-hall-entrance", "hall", "entrance")
  ],
  switchPlans: {
    entrance: [[]],
    hall: [[
      demoLeg("switch-hall-entrance", "hall", "entrance")
    ]],
    "lift-lobby": [[
      demoLeg("switch-lobby-hall", "lift-lobby", "hall"),
      demoLeg("switch-lobby-entrance", "hall", "entrance")
    ]],
    gallery: [[
      demoLeg("switch-gallery-lobby", "gallery", "lift-lobby", ["lift"]),
      demoLeg("switch-gallery-hall", "lift-lobby", "hall"),
      demoLeg("switch-gallery-entrance", "hall", "entrance")
    ]]
  },
  departureAt: Date.parse("2030-06-01T12:00:00Z"),
  returnAt: Date.parse("2030-06-01T14:00:00Z"),
  availability: [{
    resourceId: "lift",
    intervals: [
      {
        start: Date.parse("2030-06-01T12:00:00Z"),
        end: Date.parse("2030-06-01T12:15:00Z"),
        state: "open"
      },
      {
        start: Date.parse("2030-06-01T12:15:00Z"),
        end: Date.parse("2030-06-01T15:00:00Z"),
        state: "closed"
      }
    ]
  }]
};
